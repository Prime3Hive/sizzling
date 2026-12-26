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
