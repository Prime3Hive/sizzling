import { useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";

// The home page's two forms. They write to the same tables as /contact
// (contact_messages, subscribers), so both arrive in Admin › Messages. The
// database cleans, caps and rate-limits what is sent; the checks here only
// give an honest visitor a plain sentence.

const EMAIL_RE = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/;

const fieldClass =
  "w-full rounded-xl border border-input bg-card px-3.5 py-3 text-base text-foreground placeholder:text-muted-foreground/80 " +
  "focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-1 focus-visible:outline-ring";

const errorText = (raw: unknown, fallback: string): string => {
  const err = raw as { code?: string; status?: number; message?: string } | null;
  if (err?.code === "PT429" || err?.status === 429) {
    return err.message || "Too many attempts. Please wait a few minutes and try again.";
  }
  console.error("[home]", err);
  return fallback;
};

export function NewsletterForm() {
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = email.trim().toLowerCase();
    if (!EMAIL_RE.test(value) || value.length > 254) {
      toast({ title: "Please enter a valid email address", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.from("subscribers").insert({ email: value, source: "home" });
      // 23505: already on the list, which is the outcome they wanted.
      if (error && error.code !== "23505") throw error;
      setDone(true);
      setEmail("");
    } catch (err) {
      toast({ title: "Could not subscribe", description: errorText(err, "Please try again in a moment."), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <p className="flex items-center gap-2 text-base font-semibold text-success" role="status">
        <CheckCircle2 className="h-5 w-5" aria-hidden /> You're on the list. Thank you.
      </p>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="flex w-full flex-wrap gap-2.5">
      <label htmlFor="home-newsletter" className="sr-only">Email address</label>
      <input id="home-newsletter" type="email" autoComplete="email" maxLength={254} value={email}
        onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={`${fieldClass} min-w-0 flex-[1_1_220px]`} />
      <button type="submit" disabled={busy}
        className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-foreground px-5 text-base font-bold text-background transition-opacity hover:opacity-90 disabled:opacity-70">
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Subscribe
      </button>
    </form>
  );
}

const BLANK = { name: "", email: "", message: "" };

export function MessageForm() {
  const { toast } = useToast();
  const [form, setForm] = useState(BLANK);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const set = (k: keyof typeof BLANK, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = form.name.trim(), email = form.email.trim(), message = form.message.trim();
    const problem = !name ? "Please tell us your name."
      : !EMAIL_RE.test(email) || email.length > 254 ? "Please enter a valid email address."
      : !message ? "Please write a message."
      : null;
    if (problem) {
      toast({ title: problem, variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.from("contact_messages").insert({ name, email, message, source: "home" });
      if (error) throw error;
      setSent(true);
      setForm(BLANK);
    } catch (err) {
      toast({
        title: "Could not send your message",
        description: errorText(err, "Please try again, or reach us on WhatsApp."),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-3xl border bg-background p-8" role="status">
        <CheckCircle2 className="h-8 w-8 text-success" aria-hidden />
        <h3 className="font-display text-2xl font-bold">Message sent.</h3>
        <p className="text-muted-foreground">Thank you. We have it and will get back to you.</p>
        <button type="button" onClick={() => setSent(false)}
          className="min-h-11 rounded-xl border px-4 text-[15px] font-semibold text-primary transition-colors hover:border-primary">
          Send another
        </button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 rounded-3xl border bg-background p-6 sm:p-8">
      <h3 className="font-display text-2xl font-bold">Send us a message</h3>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="home-name" className="text-sm font-semibold">Name</label>
          <input id="home-name" type="text" autoComplete="name" maxLength={120} value={form.name}
            onChange={(e) => set("name", e.target.value)} className={fieldClass} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="home-email" className="text-sm font-semibold">Email</label>
          <input id="home-email" type="email" autoComplete="email" maxLength={254} value={form.email}
            onChange={(e) => set("email", e.target.value)} className={fieldClass} />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="home-message" className="text-sm font-semibold">Message</label>
        <textarea id="home-message" rows={5} maxLength={5000} value={form.message}
          onChange={(e) => set("message", e.target.value)}
          placeholder="What would you like to order, and for when?" className={`${fieldClass} resize-y`} />
      </div>
      <button type="submit" disabled={busy}
        className="inline-flex min-h-12 items-center gap-2 self-start rounded-xl bg-primary px-6 text-base font-bold text-primary-foreground transition-[filter] hover:brightness-110 disabled:opacity-70">
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Send message
      </button>
    </form>
  );
}
