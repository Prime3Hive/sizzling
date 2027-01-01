// SMS through Termii. The only place the Termii API key is used.
//
// Called three ways:
//
//   1. By someone signed in to the portal (their session token in
//      Authorization), with { action }:
//        dispatch  { campaign_id }  send what is queued for that message
//        status    { campaign_id }  ask Termii what became of the texts still
//                                   showing as sent (for when no delivery
//                                   report has come in)
//        balance                    the Termii balance, and whether SMS is connected
//        senders                    the sender names on the Termii account
//   2. By the database timer every few minutes (x-cron-secret header): queue
//      the day's reminders, then send whatever is queued or has come due.
//   3. By Termii, with a delivery report (X-Termii-Signature header).
//
// Endpoints, as Termii documents them (developers.termii.com), all under the
// account's own base URL, with the API key in the body (POST) or query (GET):
//   POST /api/sms/send        { api_key, to, from, sms, type: "plain", channel: "generic" | "dnd" }
//                             -> { code: "ok", message_id, message_id_str, balance, … }
//   GET  /api/get-balance     -> { balance, currency, … }
//   GET  /api/sender-id       -> { content: [ { sender_id, status, … } ], … }
//   GET  /api/sms/inbox?message_id=…  -> [ { message_id, status, amount, … } ]
// One request per person, not the 100-number array the send endpoint also
// takes: an array comes back with a single message_id, and each person needs
// their own to be matched to a delivery report. WhatsApp is not sent from
// here at all: those messages are opened in WhatsApp and sent by hand.
//
// Who gets a message and what it says is decided in the database
// (supabase/migrations/20261229200000_sms.sql). This function only takes
// queued rows, hands each to Termii, and writes back what Termii said.
//
// Secrets (supabase secrets set …):
//   TERMII_API_KEY     Termii dashboard > Settings > API token
//   TERMII_BASE_URL    the account's own base URL from the Termii dashboard
//   TERMII_SENDER_ID   optional: the sender name when none is set in the portal
//   TERMII_SECRET_KEY  optional: the secret key delivery reports are signed with
//   SMS_CRON_SECRET    any long random string; the timer sends the same one
//
// Deployed with verify_jwt = false (supabase/config.toml) because Termii and
// the timer do not carry a Supabase token. Every path checks its own caller.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const API_KEY = env("TERMII_API_KEY");
const BASE_URL = env("TERMII_BASE_URL").replace(/\/+$/, "").replace(/^(?!https?:\/\/)/, "https://");
const CONNECTED = !!API_KEY && !!env("TERMII_BASE_URL");

/** Messages handed to Termii at once, and how many are taken from the queue each round. */
const CONCURRENCY = 6;
const BATCH = 36;
/** Stop taking new work after this long; the caller (or the timer) picks up the rest. */
const BUDGET_MS = 45_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Supabase is retiring the legacy `anon` and `service_role` keys. Once the
// project's new keys exist, give them to this function as secrets
// (SB_SECRET_KEY = sb_secret_…, SB_PUBLISHABLE_KEY = sb_publishable_…); names
// starting SUPABASE_ are reserved, hence SB_. Until then the keys the platform
// injects keep working.
const SECRET_KEY = env("SB_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
const PUBLIC_KEY = env("SB_PUBLISHABLE_KEY") || env("SUPABASE_ANON_KEY");

const admin = () =>
  createClient(env("SUPABASE_URL"), SECRET_KEY, { auth: { persistSession: false } });

// ── Termii ───────────────────────────────────────────────────────────────────

interface SendResult { ok: boolean; provider_id?: string; error?: string; fatal?: boolean }

/** Errors that will be the same for every message: stop instead of failing them one by one. */
const FATAL = /insufficient|balance|api key|unauthori[sz]ed|sender id|not active|not set up on this route|forbidden/i;

function plainError(status: number, message: string): string {
  const m = message.trim();
  if (/insufficient|balance/i.test(m)) return "The Termii balance is too low. Top up, then try the failed ones again.";
  if (status === 401 || status === 403 || /api key/i.test(m)) return "Termii refused the API key. Check TERMII_API_KEY.";
  if (/sender id/i.test(m)) return "Termii does not recognise the sender name. Check it in SMS settings.";
  if (/not set up on this route/i.test(m)) return "This route is not switched on for the Termii account. Ask Termii, or change the route in SMS settings.";
  if (status === 429) return "Termii is receiving too many requests. Try the failed ones again shortly.";
  return m ? `Termii: ${m.slice(0, 200)}` : `Termii answered with an error (${status}).`;
}

async function sendOne(to: string, sms: string, from: string, channel: string): Promise<SendResult> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}/api/sms/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: API_KEY, to, from, sms, type: "plain", channel }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      // Not sent again here: Termii may have taken it before the line dropped.
      return { ok: false, error: "No answer from Termii. Check the Termii dashboard before sending this one again." };
    }
    if (res.status === 429 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(text); } catch { /* not JSON: use the text */ }
    const id = String(body.message_id_str ?? body.message_id ?? "");
    if (res.ok && id) return { ok: true, provider_id: id };
    const message = String(body.message ?? body.error ?? (text.length < 300 ? text : ""));
    return { ok: false, error: plainError(res.status, message), fatal: res.status === 401 || res.status === 403 || FATAL.test(message) };
  }
}

type Json = Record<string, unknown> | null;

async function termiiGet(path: string): Promise<{ ok: boolean; status: number; body: Json }> {
  try {
    const res = await fetch(`${BASE_URL}${path}${path.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(API_KEY)}`,
      { signal: AbortSignal.timeout(15_000) });
    const text = await res.text();
    let body: Json = null;
    try { body = JSON.parse(text); } catch { /* leave null */ }
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

// ── Sending what is queued ───────────────────────────────────────────────────

async function dispatch(db: SupabaseClient, campaignId: string | null) {
  const started = Date.now();
  const { data: cfg } = await db.from("sms_settings").select("sender_id, channel").eq("id", 1).maybeSingle();
  const from = (cfg?.sender_id ?? "").trim() || env("TERMII_SENDER_ID");
  const channel = cfg?.channel === "dnd" ? "dnd" : "generic";
  let sent = 0, failed = 0;
  let stopped: string | null = null;

  if (!from) {
    stopped = "No sender name is set. Add one in SMS settings.";
  }

  while (!stopped && Date.now() - started < BUDGET_MS) {
    const { data: rows, error } = await db.rpc("sms_claim", { p_campaign: campaignId, p_limit: BATCH });
    if (error) throw new Error(error.message);
    const queue = (rows ?? []) as { id: string; phone: string; body: string }[];
    if (!queue.length) break;

    const results: { id: string; ok: boolean; provider_id?: string; error?: string }[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (next < queue.length) {
        const m = queue[next++];
        if (stopped) { results.push({ id: m.id, ok: false, error: stopped }); continue; }
        const r = await sendOne(m.phone, m.body, from, channel);
        if (r.fatal && r.error) stopped = r.error;
        results.push({ id: m.id, ok: r.ok, provider_id: r.provider_id, error: r.error });
      }
    }));
    sent += results.filter((r) => r.ok).length;
    failed += results.filter((r) => !r.ok).length;
    const done = await db.rpc("sms_finish", { p_results: results });
    if (done.error) throw new Error(done.error.message);
  }

  // Something every message would hit (no balance, a bad key): fail the rest
  // now with that reason, so nothing is left to go out by surprise later.
  if (stopped) {
    let ids: string[] = campaignId ? [campaignId] : [];
    if (!campaignId) {
      const { data } = await db.from("sms_campaigns").select("id").eq("status", "sending");
      ids = (data ?? []).map((c: { id: string }) => c.id);
    }
    if (ids.length) {
      const { data } = await db.from("sms_messages").update({ status: "failed", error: stopped })
        .in("campaign_id", ids).eq("status", "queued").select("id");
      failed += data?.length ?? 0;
      await db.rpc("sms_finish", { p_results: [] });
    }
  }

  const { data: remaining } = await db.rpc("sms_remaining", { p_campaign: campaignId });
  return { sent, failed, remaining: Number(remaining ?? 0), stopped };
}

// ── Asking Termii what became of a message ───────────────────────────────────

/** Statuses that settle a message. "Message Sent" means only that Termii has passed it on. */
const SETTLED = /deliver|fail|dnd|reject|expire/i;

async function checkDelivery(db: SupabaseClient, campaignId: string) {
  const { data, error } = await db.from("sms_messages").select("id, provider_id")
    .eq("campaign_id", campaignId).eq("status", "sent").not("provider_id", "is", null)
    .order("sent_at").limit(150);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as { id: string; provider_id: string }[];
  let checked = 0, updated = 0, next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, async () => {
    while (next < rows.length) {
      const m = rows[next++];
      const r = await termiiGet(`/api/sms/inbox?message_id=${encodeURIComponent(m.provider_id)}`);
      if (!r.ok) continue;
      checked++;
      const list = (Array.isArray(r.body) ? r.body : [r.body]) as ({ message_id?: unknown; status?: unknown; amount?: unknown } | null)[];
      const hit = list.find((x) => String(x?.message_id ?? "") === m.provider_id) ?? (list.length === 1 ? list[0] : null);
      const status = String(hit?.status ?? "");
      if (!status) continue;
      const cost = Number(hit?.amount);
      await db.rpc("sms_delivery", { p_provider_id: m.provider_id, p_status: status, p_cost: Number.isFinite(cost) && cost > 0 ? cost : null });
      if (SETTLED.test(status)) updated++;
    }
  }));
  return { asked: rows.length, checked, updated };
}

// ── Delivery reports ─────────────────────────────────────────────────────────

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function signedBy(raw: string, signature: string, secret: string): Promise<boolean> {
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const given = signature.trim();
  // Termii's documentation does not say how the signature is written out.
  return given.toLowerCase() === hex(mac) || given === b64(mac);
}

async function deliveryReport(req: Request): Promise<Response> {
  const raw = await req.text();
  const signature = req.headers.get("x-termii-signature") ?? "";
  const good = await signedBy(raw, signature, env("TERMII_SECRET_KEY")) || await signedBy(raw, signature, API_KEY);
  if (!good) return json({ error: "Bad signature" }, 401);
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(raw); } catch { return json({ error: "Bad body" }, 400); }
  const id = String(body.message_id ?? body.message_id_str ?? "");
  if (id && body.status) {
    const cost = Number(body.cost);
    await admin().rpc("sms_delivery", { p_provider_id: id, p_status: String(body.status), p_cost: Number.isFinite(cost) ? cost : null });
  }
  return json({ ok: true });
}

// ── Entry ────────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    if (req.headers.has("x-termii-signature")) return await deliveryReport(req);

    const cron = req.headers.get("x-cron-secret");
    if (cron !== null) {
      const secret = env("SMS_CRON_SECRET");
      if (!secret || cron !== secret) return json({ error: "Not allowed" }, 401);
      if (!CONNECTED) return json({ connected: false });
      const db = admin();
      const queued = await db.rpc("sms_queue_reminders");
      if (queued.error) throw new Error(queued.error.message);
      return json({ reminders: queued.data ?? 0, ...(await dispatch(db, null)) });
    }

    // Someone signed in: ask the database, as them, what they may do.
    const auth = req.headers.get("Authorization") ?? "";
    if (!auth) return json({ error: "Sign in first." }, 401);
    const asUser = createClient(env("SUPABASE_URL"), PUBLIC_KEY,
      { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const access = await asUser.rpc("sms_my_access");
    if (access.error || !access.data?.view) return json({ error: "You don't have access to SMS." }, 403);

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? "");

    if (action === "balance") {
      if (!CONNECTED) return json({ connected: false });
      const r = await termiiGet("/api/get-balance");
      if (!r.ok || typeof r.body?.balance !== "number") {
        return json({ connected: false, error: plainError(r.status, String(r.body?.message ?? "")) });
      }
      return json({ connected: true, balance: r.body!.balance, currency: r.body!.currency ?? "NGN" });
    }

    if (action === "senders") {
      if (!access.data.configure) return json({ error: "You don't have access to SMS settings." }, 403);
      if (!CONNECTED) return json({ connected: false, senders: [] });
      const r = await termiiGet("/api/sender-id");
      const found = r.body?.content ?? r.body?.data;
      const list = (Array.isArray(found) ? found : []) as { sender_id?: unknown; status?: unknown }[];
      return json({
        connected: r.ok,
        senders: list.map((s) => ({ sender_id: String(s.sender_id ?? ""), status: String(s.status ?? "") })).filter((s) => s.sender_id),
        fallback: env("TERMII_SENDER_ID") || null,
      });
    }

    if (action === "dispatch") {
      if (!access.data.send) return json({ error: "You don't have access to send SMS." }, 403);
      if (!CONNECTED) return json({ error: "SMS is not connected to Termii yet. Ask an admin to finish the set-up." }, 400);
      const id = String(body?.campaign_id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Which message?" }, 400);
      return json(await dispatch(admin(), id));
    }

    if (action === "status") {
      if (!CONNECTED) return json({ error: "SMS is not connected to Termii yet." }, 400);
      const id = String(body?.campaign_id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Which message?" }, 400);
      return json(await checkDelivery(admin(), id));
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("sms function:", e);
    return json({ error: "Something went wrong while talking to the SMS service. Nothing was lost: try again." }, 500);
  }
});
