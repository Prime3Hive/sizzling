# Vercel Deployment Guide

## ✅ Project Status: Ready for Deployment

Your Sizzling Spices Expense Tracker is fully configured and ready for Vercel deployment.

## 📋 Pre-Deployment Checklist

### ✅ Configuration Complete
- [x] **vercel.json** - Optimized with SPA routing, security headers, and caching
- [x] **package.json** - Correct build scripts and dependencies
- [x] **vite.config.ts** - Optimized chunking for production
- [x] **Build Test** - Successfully builds locally (30.87s, 2.6MB total)

### 🔄 Required Actions

#### 1. Environment Variables
Configure these in your Vercel project settings:

**Required:**
- `VITE_SUPABASE_URL` - Your Supabase project URL
- `VITE_SUPABASE_PUBLISHABLE_KEY` - Your Supabase anon key
- `VITE_SUPABASE_PROJECT_ID` - Your Supabase project reference
- `VITE_TURNSTILE_SITE_KEY` - Cloudflare Turnstile site key. Optional for now: without it the sign-in forms run with no bot check (see "Sign-in security" below)

**Optional:**
- `VITE_SENTRY_DSN` - Sentry error tracking DSN

#### 2. Repository Setup
- [ ] Push your code to GitHub/GitLab/Bitbucket
- [ ] Ensure `.env.example` is committed (already done)
- [ ] Verify `.gitignore` excludes sensitive files (already configured)

## 🚀 Deployment Steps

### Option A: Vercel CLI (Recommended for development)
```bash
# Install Vercel CLI
npm i -g vercel

# Deploy from project root
vercel --prod
```

### Option B: Vercel Dashboard (Production)
1. Go to [vercel.com/new](https://vercel.com/new)
2. Import your repository
3. Vercel will auto-detect Vite framework
4. Configure environment variables
5. Click **Deploy**

## 📊 Build Optimization

Your build is optimized with:
- **Code Splitting**: Vendor chunks for better caching
- **Asset Optimization**: Gzip compression applied
- **Bundle Size**: 2.6MB total (reasonable for this feature set)
- **Chunk Strategy**: Large export libraries separated

## 🔒 Security Features

Configured in `vercel.json`:
- XSS Protection headers
- Content Type sniffing protection
- Frame options (DENY)
- Referrer policy
- Asset caching (1 year for static assets)
- Permissions policy (camera/microphone/geolocation disabled)

## 🔐 Sign-in security

These are dashboard settings. None of them is in this repo, and the code cannot switch them on for you.

### Bot check (Cloudflare Turnstile)

The sign-in, sign-up, password reset and resend-verification forms each show a Turnstile check and send its token to Supabase Auth as `options.captchaToken`. Supabase verifies the token with Cloudflare before it accepts the request.

**Currently off (26 Dec 2026).** No site key is set, so the forms show no check and send no token. Sign-in is protected by Supabase's own rate limits only. Keep "Enable Captcha protection" OFF in Supabase until the steps below are done: with it on and no widget, nobody can sign in. Setting the key (steps 1 to 3) turns the check back on with no code change.

The site key is read from `VITE_TURNSTILE_SITE_KEY` only. A production build with no key, or with one of Cloudflare's test keys (`1x00000000000000000000AA` and the like), runs without the check. The always-pass test key is used only by `npm run dev`. The old name `VITE_CLOUDFLARE_TURNSTILE_SITE_KEY` is no longer read.

Do these in order:

1. Cloudflare dashboard > Turnstile > Add widget. Mode: Managed. Hostnames: the production domain, plus `localhost` if developers should be able to sign in locally against this Supabase project.
2. Copy the **site key**. Vercel > Project > Settings > Environment Variables: add `VITE_TURNSTILE_SITE_KEY` for Production (and Preview if previews should allow sign-in; add the preview hostname to the widget too). Remove `VITE_CLOUDFLARE_TURNSTILE_SITE_KEY`.
3. Redeploy, and check that the sign-in page shows the Turnstile check with no "For testing only" label.
4. Copy the **secret key**. Supabase dashboard > Authentication > Attack Protection > turn on "Enable Captcha protection", provider "Turnstile (Cloudflare)", paste the secret key, Save. Do this after step 3: once it is on, Supabase rejects any sign-in that arrives without a valid token.
5. Sign out and sign in again on the live site to confirm. A request sent straight to `/auth/v1/token` without a token should now be refused with a captcha error.

After step 4, local development with the test key stops working against this Supabase project, because Supabase checks tokens with the real secret. Put a real site key (one that lists `localhost`) in `.env.local`, or point local development at a separate Supabase project.

### Sign-up: verified email, then approval

Sign-up is open to anyone, and every new account waits for an admin to approve it. Migration `20261226400000_signup_verification.sql` keeps a request out of the approval queue (Inbox and User Management) until the person has clicked the link in their verification email.

1. Supabase dashboard > Authentication > Sign In / Providers > Email: "Confirm email" must be ON. If it is off, every account counts as verified the moment it is created and the migration has no effect.
2. Apply the migration (`supabase db push`, or paste the file into the SQL editor), then run the Verify queries at the bottom of it.
3. Supabase dashboard > Authentication > URL Configuration: the Site URL and Redirect URLs must include the production domain, or the verification link will not come back to the portal.

### Sign-up rate limits

Supabase Auth limits these itself; there is no code for it in this repo. Supabase dashboard > Authentication > Rate Limits. Suggested starting values for a staff portal:

- Sign-ups and sign-ins: 30 per 5 minutes per IP address (the default) or lower
- Token verifications (the emailed links): 30 per 5 minutes per IP address
- Emails sent: the built-in mail service is capped by Supabase at a few per hour. To send more, set up custom SMTP under Authentication > Emails first, then raise the limit to about 30 per hour
- Minimum interval between emails to the same address: 60 seconds (Authentication > Sign In / Providers > Email)

If only staff should ever register, also consider turning "Allow new users to sign up" OFF (Authentication > Sign In / Providers) and inviting people from Authentication > Users instead.

### Disabled logins, passwords and the second sign-in step

Migration `20261226600000_access_controls.sql` (fix document v2: G1, G3, G4). Apply it, then run the Verify queries at the bottom of the file. Until it is applied, Disable login, Reject, the Audit log page and the admin second-step switch show an error; everything else works as before.

1. **Check the disable helper can reach Supabase Auth.** The first Verify query calls `fn_set_auth_block` on a test login and must return `{"sessions_ended": true, "sign_in_updated": true}`. If either is false, a disabled person is still refused all data and their open session closes within a minute, but the sign-in itself is not blocked: ban them by hand in Authentication > Users.
2. **Password length.** Authentication > Sign In / Providers > Email: set "Minimum password length" to 12 and, if the plan offers it, switch on "Prevent use of leaked passwords". The forms in this repo already ask for 12 characters, but only this setting makes Supabase refuse a shorter one sent straight to the API. People who already have a shorter password keep it until they change it in Me > Sign-in security.
3. **Password reset links** come back to `/auth`. Authentication > URL Configuration > Redirect URLs must include `https://<production domain>/auth`.
4. **Second step for admins.** Authentication > Multi-Factor: "TOTP (App Authenticator)" must be enabled (it is by default). Then each admin sets up an authenticator app in Me > Sign-in security, and one of them switches on "Admins must use the second step". From then on the database treats an admin who signed in with a password only as a non-admin.
5. **An admin loses their phone.** Authentication > Users > the user > remove the factor under MFA; they set up a new one at the next sign-in. If no admin can get in at all, run in the SQL editor: `UPDATE public.security_settings SET require_admin_mfa = false WHERE id = 1;`
6. **Staff who left before this migration** keep an open login until someone disables it. The last Verify query lists them.

### The twelve roles and the approval rules (fix document v2, G5 to G14)

Two migrations, applied in this order after `20261226600000_access_controls.sql`:

1. `20261227100000_role_model.sql`: the role tables, the one permission check, conflicts, invitations, the access review.
2. `20261227200000_approval_engine.sql`: who may approve what, limits, stand-ins, and the new approval steps.

Applying them changes almost nothing for the people using the portal. The exceptions, which take effect at once because they close holes that are open today:

- An expense saved as "approved" by someone who may not approve is saved as pending.
- A stock request can no longer be approved by its own requester, and leave cannot be created already approved.
- Purchase orders and goods received notes can be written only by an admin, a manager, or someone with Inventory: Record. Before, any active login could.

Everything else waits for the switch in **Admin > Roles > Switch-over**, which has three positions:

| Position | Who decides access | Approval rules |
|---|---|---|
| Old model (default) | Role, department and personal settings, as today | Not applied |
| Side-by-side run | Still the old settings | Not applied; every case the new rules would refuse is listed on the Switch-over tab |
| New roles | The roles in Admin > Roles | Applied: a refused approval shows the reason |

Order of work:

1. Admin > Roles > People: give each person their roles. Record any conflict the Owner accepts, with a reason and an end date.
2. Limits & stand-ins: confirm the three limits and name each department's head.
3. Switch-over: mark the shared company login, then start the side-by-side run. Leave it for one pay cycle and read the list.
4. Switch to the new roles. The button stays disabled until an Owner, a System Administrator and a Finance Manager exist and no conflict is unresolved. The person switching must hold System Administrator.
5. Invitations: switch off "Anyone can create an account" when ready. Keep "Allow new users to sign up" ON in Supabase: the database itself refuses an address that was not invited.

**If the new roles shut people out**, run in the SQL editor: `SELECT public.set_access_mode('legacy');` Everyone gets their old role back.

What the new roles do not yet do is listed at the top of `20261227100000_role_model.sql` under "Known limits".

### Purchase orders: nothing from the selling list (28 Dec 2026)

Items on the selling list can no longer be put on a purchase order. The order matters:

1. Run block 1 of `sql/M-15-item-type-check.sql`. It lists items that look wrongly marked. Agree the list, then correct them with block 2.
2. Run `supabase/migrations/20261228100000_lpo_not_for_sale.sql`.
3. Deploy the portal.

If step 1 is skipped, a raw material still marked `sellable` disappears from purchase orders. Correct its `item_type` and it comes back. Orders already on file can still be received. Undo with `supabase/rollbacks/20261228100000_lpo_not_for_sale.down.sql`.

### Receiving stock: selling items come from production (28 Dec 2026)

Run `supabase/migrations/20261228400000_receive_from_production.sql` after the three Yaji-day migrations below, and only once the item check above is done. The database then refuses a selling item recorded as bought. On Inventory > Record stock > Received, those items are under **From production**, where a waiting batch is received into stock. An item has to be set up as a finished good on Production > Items before a batch of it can be recorded. Goods on a purchase order already on file can still be received. Undo with `supabase/rollbacks/20261228400000_receive_from_production.down.sql`.

### Yaji inventory (28 Dec 2026)

Yaji has its own page, Stock > Yaji: stock, raw materials, batches, recipes and finance. It uses the production module underneath.

1. Run the migrations in file-name order. If the access migrations of 26 and 27 December are going in, they come first. Then `20261228100000_lpo_not_for_sale.sql` (see above), `20261228200000_yaji_inventory.sql` and `20261228300000_no_permission_is_false.sql`.
2. Deploy the portal.
3. An admin opens Stock > Yaji and presses **Set up the products**. This creates Beef, Garlic, Daddawa and Danwake Yaji in 250 g bottles at ₦8,000, or takes over products that already have those names and sets their price to ₦8,000. The message says what happened to each.
4. Give access: **Yaji · Record** to the person who runs it and **Yaji · Approve** to someone else. Nobody but an admin can approve a batch they recorded. Under the new roles, the add-on role is **Yaji keeper**, and the Operations Manager approves.
5. Add the raw materials, bring their stock in, and write one recipe per product. Someone with Approve writes the recipes.

An invoice for Yaji is refused until bottles have been produced and approved. Undo with `supabase/rollbacks/20261228200000_yaji_inventory.down.sql`.

`20261228300000_no_permission_is_false.sql` is a security fix for the new roles, not only for Yaji. Without it, any signed-in staff member could read the finance reports once the portal is switched to the new roles. Run it before that switch, and again if `20261227100000_role_model.sql` is ever re-run.

### Content-Security-Policy

`vercel.json` sends a Content-Security-Policy header. It names the Supabase project host (`kqnqzyklwfrhtywimsjm.supabase.co`). If `VITE_SUPABASE_URL` ever points at a different project or a custom domain, change the host in `connect-src` and `img-src` in `vercel.json` to match, or every data request will be blocked. The same applies to any new outside service (analytics, maps, a font host): it must be added to the policy.

## 📱 Install and offline

The portal has a web app manifest (`public/manifest.webmanifest`), icons (`public/icons/`, made by `node scripts/make-icons.mjs` from `public/favicon.png`) and a service worker (`public/sw.js`). On a phone, use the browser's "Install app" or "Add to Home Screen".

Offline, the app opens and shows its screens, but anything that needs the database waits for a connection. Saving sales made offline and sending them later is not built yet; it will come with the point-of-sale screen.

The service worker is registered in production builds only. `vercel.json` serves `sw.js` with `Cache-Control: no-cache` so a new version is picked up on the next visit. To force every device to drop its saved files, change `VERSION` in `public/sw.js`.

## 🛠️ Post-Deployment

1. **Test Environment Variables**: Verify Supabase connection
2. **Check Functionality**: Test key features (auth, data operations)
3. **Monitor Performance**: Check Vercel Analytics
4. **Set Up Error Tracking**: Configure Sentry if using

## 📁 Deployment Files

- `vercel.json` - Vercel configuration
- `.env.example` - Environment variable template
- `dist/` - Build output (generated during deployment)

## 🆘 Common Issues

**Environment Variables Not Working:**
- Ensure all variables start with `VITE_` for Vite
- Check Vercel project settings, not local `.env`

**Build Fails:**
- Run `npm run build` locally first
- Check Node.js version (requires >=18)

**Routing Issues:**
- SPA routing is configured in `vercel.json`
- All routes redirect to `index.html`

---

**Ready to deploy!** 🎉 Your project is fully configured for production deployment on Vercel.

## Editing invoices (29 Dec 2026)

Run `supabase/migrations/20261229100000_invoice_edit_rules.sql`. It needs `20261226100000_books_reconcile.sql` to be in place first.

After it:

- An issued invoice that is not fully paid can be edited (Open it > More > Edit). Its ledger entry and its stock are updated in the same step. The new total cannot be less than what has been paid or credited.
- A fully paid invoice is locked. Staff choose More > Ask to edit and give a reason; an admin approves or refuses on the invoice (admins see waiting requests at the top of the Invoices page). One approval allows one edit. An admin can edit directly and must give a reason, which is kept.
- A cancelled invoice stays locked. More > Copy to a new document starts a new quotation with the same customer, lines and charges.
- The invoice number, type and status never change in an edit. An invoice dated in a closed period cannot be edited.

Until the migration is applied, Edit on an issued invoice and Ask to edit show a message naming the migration; quotations and everything else work as before. Undo with `supabase/rollbacks/20261229100000_invoice_edit_rules.down.sql` (this also deletes the edit requests).

## SMS to customers (29 Dec 2026)

Text messages go out through Termii. Three things have to be in place: the database update, the `sms` Edge Function (the only place the Termii API key lives), and a timer that wakes the function for scheduled messages and reminders. Until all three are done the SMS page says "not connected" and nothing is sent; lists, templates and reminders can still be set up.

SMS is also kept out of the menus until it works: the Text customers button, the New sheet entry and `/business/sms` appear only when `VITE_SMS_ENABLED=true` is set in Vercel (see `src/config/features.ts`). Set it as the last step, after a test text has been delivered, and redeploy.

Do these in order.

1. **Database.** Run `supabase/migrations/20261229200000_sms.sql`, then the Verify queries at the bottom of it. Nothing is sent by running it, and reminders start switched off.
2. **Termii.** In the Termii dashboard, note three things:
   - the API key (Settings > API token),
   - the account's base URL (shown on the dashboard; each account has its own),
   - a sender name that Termii has approved (3 to 11 letters or numbers). Request one if there is none; texts from an unapproved name are refused.
3. **Secrets.** Pick a long random string for the timer, then:
   ```bash
   npx supabase secrets set --project-ref kqnqzyklwfrhtywimsjm \
     TERMII_API_KEY="..." TERMII_BASE_URL="https://..." SMS_CRON_SECRET="a-long-random-string"
   ```
   Optional: `TERMII_SENDER_ID` (used when no sender name is set in SMS settings) and `TERMII_SECRET_KEY` (the secret key Termii signs delivery reports with, if it differs from the API key).
4. **Function.**
   ```bash
   npx supabase functions deploy sms --project-ref kqnqzyklwfrhtywimsjm
   ```
   `supabase/config.toml` deploys it with `verify_jwt = false`, because Termii and the timer call it without a Supabase token. The function checks each caller itself: a signed-in person's token, the timer's secret, or Termii's signature.
5. **Timer.** In the SQL editor, once, with the same random string as step 3:
   ```sql
   create extension if not exists pg_cron;
   create extension if not exists pg_net;
   select vault.create_secret('a-long-random-string', 'sms_cron_secret');
   select cron.schedule('sms-every-10-minutes', '*/10 * * * *', $$
     select net.http_post(
       url := 'https://kqnqzyklwfrhtywimsjm.supabase.co/functions/v1/sms',
       headers := jsonb_build_object('Content-Type', 'application/json',
         'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sms_cron_secret')),
       body := '{}'::jsonb,
       timeout_milliseconds := 60000);
   $$);
   ```
   Every ten minutes this sends scheduled messages whose time has come, finishes any long send, and (between the hour chosen on the Reminders tab and 8pm, Lagos time) queues the day's reminders. Stop it with `select cron.unschedule('sms-every-10-minutes');`.
6. **Delivery reports.** In Termii's developer console, set the webhook URL to `https://kqnqzyklwfrhtywimsjm.supabase.co/functions/v1/sms`. Without this, a message shows as Sent until someone opens it and chooses **Check delivery**, which asks Termii about each text directly (`GET /api/sms/inbox?message_id=`). Termii's documentation does not say which key signs these reports; the function accepts a signature made with `TERMII_SECRET_KEY` or with the API key. If reports still do not arrive after a test, check the function's logs for "Bad signature" and set `TERMII_SECRET_KEY` to the secret key shown in the Termii dashboard.
7. **Check.** Open Sales > Customers > Text customers. The page should show the Termii balance. In Settings choose the approved sender name. Send one text to your own phone with "Numbers I type in".

Who can use it: admins, and anyone given "SMS to customers" in User Management (See only, Send, or Send and set up). Under the new roles: Owner, Finance Manager, Accounts Officer and Sales Officer send; Owner and System Administrator set up; Auditor sees.

Worth knowing:

- **Cost.** Termii charges per page, per person. A page is 160 plain characters (153 each once a message runs over). Termii's documentation says "special characters" cut a page to 70 and lists `; ^ { } \ [ ~ ] | € '` and `//` among them, so the page count on screen treats those, and anything outside the phone alphabet (the Naira sign, emoji, curly quotes), as special. That means an apostrophe or a link doubles the cost of a longer message. The message box says which character did it; `{balance}` is written as "NGN 107,500.00" for this reason. What a text really cost is shown on the message once its delivery report is in.
- **WhatsApp, by hand.** "New message" can also prepare a WhatsApp message. Nothing is sent for you and Termii is not involved: the message opens as a list of people, each with a button that opens their WhatsApp chat (`wa.me`) with their own message typed in. Whoever is sending presses Send in WhatsApp; the portal ticks that person off and offers the next. It needs WhatsApp on the phone or WhatsApp Web on the computer being used, and works before any of the Termii set-up above is done. Reminders are SMS only.
- **Routes.** Promotional (the default) does not reach numbers with Do-Not-Disturb on, and MTN holds it between 8pm and 8am. Transactional reaches every number at any hour, but Termii has to switch it on for the account. For payment reminders, ask Termii for the transactional route.
- **Reminders** text an invoice once per rule, only while it still owes (event reminders go regardless), and never a number on the "Do not text" list.
- **A send that stops** (no balance, a refused key or sender name) marks what was left as failed with the reason. Fix the cause, open the message and choose "Try the failed ones again".
- **Content-Security-Policy** needs no change: the browser calls the function on the Supabase host that is already allowed.

How this follows Termii's documentation (developers.termii.com, read 29 Dec 2026):

| Termii documents | The portal does |
|---|---|
| Each account has its own base URL | Read from `TERMII_BASE_URL`; always called over https |
| API key in the body (POST) or query string (GET) | Sent that way, from the Edge Function only |
| `POST /api/sms/send` with `api_key, to, from, sms, type, channel` | Exactly those six; `type` is `plain`, `channel` is `generic` or `dnd` as chosen in SMS settings |
| `to` in international format without a plus | Every number is stored and sent as `2348031234567` |
| `to` may be an array of up to 100, answered with one `message_id` | One request per person instead, so each has an id to match to its delivery report |
| Success: `message_id` / `message_id_str` | Kept against the person's message |
| Failure: an HTTP error code and a message ("Insufficient balance", "Invalid Sender Id", …) | Shown in plain words; ones that would hit every text stop the send |
| Sender name 3 to 11 characters, approved by Termii | Checked on save, and against `GET /api/sender-id` |
| `GET /api/get-balance` | The balance tile |
| Delivery report: `message_id`, `status`, `cost`, signed in `X-Termii-Signature` (HMAC SHA512) | Signature checked, then status and cost recorded. Delivered marks delivered; DND Active, Rejected, Message Failed and Expired mark failed with the reason |
| `GET /api/sms/inbox?message_id=` | "Check delivery" |
| Generic route: no DND numbers, nothing to MTN 8pm to 8am | Warned about before sending; reminders only go out 8am to 8pm |

Not used: Termii's own phonebook, contacts and campaign endpoints (lists and audiences are kept in the portal, so invoices can feed them), and its WhatsApp API (needs approved templates or a linked device; WhatsApp here is by hand).

Not stated in the documentation, so to confirm on the first real send: which key signs delivery reports and how the signature is written out (the function accepts the API key or `TERMII_SECRET_KEY`, hex or base64); the shape of an error body (the function reads `message`, else the HTTP code); and pages for a long message (153 and 67 are assumed, as the networks do).

Undo with `supabase/rollbacks/20261229200000_sms.down.sql` (this deletes lists, templates and the record of what was sent) and unschedule the timer.

## Home page and portal on two addresses (1 Jan 2027)

One build serves both. `sizzlingspicesng.com` (and `www.`) shows the public home
page; `portal.sizzlingspicesng.com` shows sign-in and the portal. Any other
address, such as the current Vercel one or localhost, behaves as the portal, and
the home page can be previewed there at `/home`. The rule is in
`src/config/site.ts`.

Once the domain is bought:

1. Vercel › Project › Domains: add `sizzlingspicesng.com`, `www.sizzlingspicesng.com`
   and `portal.sizzlingspicesng.com` to this project, and set the DNS records
   Vercel shows.
2. Supabase › Authentication › URL Configuration: set Site URL to
   `https://portal.sizzlingspicesng.com` and add
   `https://portal.sizzlingspicesng.com/**` to Redirect URLs. Keep the old
   Vercel address in the list until nobody uses it.
3. Cloudflare Turnstile: add `portal.sizzlingspicesng.com` to the widget's
   allowed hostnames, or sign-in will fail the bot check there.
4. Nothing to change in `vercel.json`: the security headers name no domain.

`/feedback` and `/contact` open on both addresses. Any other path opened on the
home page's address is sent on to the same path on the portal. Links already
given out on the old address (shared invoices, the feedback link) keep working.

The home page's menu, prices and platters come from `src/lib/menuCatalogue.ts`.
It has no photos, founding story or opening hours yet: add them in
`src/pages/Landing.tsx` when they are supplied.

## Launch fixes (2 Jan 2027)

From the developer fix guide of 1 January 2027. The code is in this build; the steps below are the ones that happen outside it.

1. **Database (DEV-01, DEV-02, DEV-04, DEV-20).** Run `supabase/migrations/20270102100000_launch_fixes.sql` in the SQL editor. It changes no data. It fixes Admin › Audit log and Admin › Roles (both failed with "structure of query does not match function result type"), and adds `fn_receivables_summary` and `fn_account_totals`. The build works before it is applied: receivables fall back to the older function and Accounting falls back to downloading the ledger. Then check:

   ```sql
   select count(*) from public.fn_people_access();
   select count(*) from public.fn_audit_feed('all');
   select * from public.fn_receivables_summary();
   select count(*) from public.fn_account_totals(null, current_date);
   ```

   Undo with `supabase/rollbacks/20270102100000_launch_fixes.down.sql`.
2. **New Supabase keys (DEV-03).** Supabase › Settings › API Keys › create the publishable and secret keys. In Vercel set `VITE_SUPABASE_PUBLISHABLE_KEY` to the `sb_publishable_…` key and redeploy. For the `sms` function run `npx supabase secrets set SB_SECRET_KEY="sb_secret_…" SB_PUBLISHABLE_KEY="sb_publishable_…"` and deploy it again. After a clean day, deactivate the legacy keys in the dashboard.
3. **SMS (DEV-05).** Either finish "SMS to customers" above and set `VITE_SMS_ENABLED=true`, or leave it unset and SMS stays hidden.
4. **Hosting (DEV-07).** After the deploy, `curl -I https://<site>/assets/does-not-exist.js` must answer 404 with no `immutable` in `cache-control`.
5. **Search engines (DEV-25).** Every address except `/` and `/contact` is sent with `X-Robots-Tag: noindex`, and `robots.txt` disallows the rest. The link preview image is `/og-image.png`; its absolute address is filled in at build time from `VITE_PORTAL_URL`, or from Vercel's production domain.
6. **Sentry (DEV-24).** Confirm `VITE_SENTRY_DSN` is set for the Production environment in Vercel. Source maps are not uploaded yet: that needs a Sentry auth token.
7. **Receivables (DEV-04).** Every screen now shows one figure. Unpaid rows in `sales` are part of it; reviewing which of those are really settled, and posting the journals that bring account 1100 into line (Accounting › Books check), is finance work that is still to do.

## Launch fixes, second batch (2 Jan 2027)

1. **Database (DEV-19, DEV-21).** After `20270102100000_launch_fixes.sql`, run `supabase/migrations/20270102200000_startup_and_home.sql`. It adds `fn_startup` (role, department, permissions, access and staff profile in one call when the app opens) and `fn_home_summary` (Home's figures in one call). Neither changes data, and the build falls back to the separate requests until they exist. Check with `select public.fn_startup();` and `select public.fn_home_summary();` while signed in. Undo with `supabase/rollbacks/20270102200000_startup_and_home.down.sql`.
2. **Supabase region (DEV-22).** The project runs in AWS `eu-north-1` (Stockholm), read from the database host's address on 2 Jan 2027. Supabase has no African region; Paris (`eu-west-3`) and London (`eu-west-2`) are a little nearer to Lagos, worth perhaps 20 to 40 ms a request. Decision recorded here: **stay**, because moving means a new project, a restore and new keys for a saving smaller than what DEV-19, DEV-20 and DEV-21 remove by making fewer requests. Revisit if a nearer region opens.
3. **Sentry (DEV-24).** On 2 Jan 2027 the production bundle held no Sentry DSN, so production errors are not being reported. In Vercel › Settings › Environment Variables (Production) set `VITE_SENTRY_DSN`. For readable stack traces also set `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT`: the build then uploads source maps under the commit's name and deletes them from the output. Redeploy and throw a test error.
4. **Service worker (DEV-13).** Checked on production in desktop Chrome on 2 Jan 2027: the worker registers and activates, and the sign-in page opens with the network off. Still to check by hand: installing from the browser menu on an Android phone, and Safari.
5. **Missing assets (DEV-07).** `/assets/<missing>.js` now answers 404 as plain text instead of the page's HTML. The 404 still carries `immutable`: `vercel.json` cannot set a header by status code. It does no harm, since a hashed file name that is gone never comes back, and the app reloads itself once when a chunk is missing.
6. **Menu changes (DEV-29).** Finance › Ledger is now **Cash & receivables** (same address). People › Leave opens a new page, `/leave`, listing everyone's requests for whoever decides them; a person's own leave stays under Me.

