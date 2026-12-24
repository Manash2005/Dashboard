# Deploying Founder OS (v1 pilot)

Three pieces, one database:

| Piece | Host | From |
|---|---|---|
| Database, auth, cron jobs | Supabase project `csdymrkfizbwfjkhcaok` ("Founder OS") | `supabase/migrations` |
| Web app | Vercel | `web/` |
| Sync worker | Railway (cron service) | `api/` |

The Supabase project is **production**. Its test data was wiped on 2026-12-08;
only reference data remains (permissions, built-in employee types and their
permissions, built-in metric definitions). Never run `supabase/seed.sql`,
`supabase/patches/` or `supabase/tests/rls_checks.sql` against it. A separate
test project, on another Supabase account, comes later.

## 1. Supabase (done unless noted)

- Migrations: `npx supabase@latest db push` (migrations only, never the seed).
- Authentication → Sign In / Providers → Email: **Confirm email off**, minimum
  password length 8.
- Authentication → URL Configuration, once the Vercel domain exists:
  - Site URL: `https://<your domain>`
  - Redirect URLs: `https://<your domain>/**`
  Sign-up and password-reset links go there.
- Password-reset emails use Supabase's built-in sender, which only delivers to
  the project's team members and is rate-limited. Before relying on "Forgot
  password?" for pilot users, set up custom SMTP (Authentication → Emails →
  SMTP settings, e.g. Resend or Postmark).
- Vault, once (SQL editor), so Shopify webhooks verify:
  `select vault.create_secret('<Shopify client secret>', 'shopify_client_secret');`
- pg_cron jobs `activity-partitions` and `activity-retention` are installed by
  migration 1400.
- Free plan: a project with no activity for 7 days is paused. With a pilot user
  and the worker running every 5 minutes it stays active; upgrade to Pro before
  relying on it (Pro also adds daily backups).

## 2. Web app on Vercel

1. New project → import the GitHub repository.
2. **Root Directory: `web`**. Framework: Next.js (detected).
   Keep "Include files outside the root directory in the Build Step" **on**
   (the default): the app imports `design/tokens.css` from the repo root.
3. Environment variables (Production):

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | `https://csdymrkfizbwfjkhcaok.supabase.co` |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the **publishable** key (never the secret / service role key) |
   | `APP_URL` | `https://<your domain>` (required: the Shopify routes refuse to run without it in production) |
   | `SHOPIFY_CLIENT_ID` | the Founder OS Shopify app's client id |
   | `SHOPIFY_CLIENT_SECRET` | its client secret |

4. Deploy, then put the domain into Supabase's URL configuration (step 1) and
   the Shopify app (step 4).

The app sends security headers (no framing, nosniff, strict referrer, HSTS) and
`noindex` on every page. `/preview` returns 404 in production.

## 3. Sync worker on Railway

1. New project → Deploy from GitHub repo → this repository.
2. Service settings:
   - **Root Directory: `api`** (builds `api/Dockerfile`).
   - **Config-as-code path: `/api/railway.json`**. Railway reads the config
     file from the repo root unless told otherwise. It sets the cron schedule
     `*/5 * * * *` (UTC) and restart policy "never". If you'd rather not use
     the file, set Cron Schedule to `*/5 * * * *` in the service settings.
3. Variables:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | `https://csdymrkfizbwfjkhcaok.supabase.co` |
   | `SUPABASE_SERVICE_ROLE_KEY` | the secret / service role key (only here, never in Vercel) |
   | `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | same as the web app |

4. Each run syncs what is due, waits for it, logs JSON lines and exits.
   Railway skips a run while the previous one is still running. Check the
   service's Cron Runs tab after the first deploy.

## 4. Shopify app (Partner dashboard)

- App URL: `<APP_URL>/api/connect/shopify/install`
- Allowed redirection URL: `<APP_URL>/connections/shopify/callback`
- Webhooks: `<APP_URL>/api/webhooks/shopify` for `app/uninstalled`,
  `customers/data_request`, `customers/redact`, `shop/redact`.
- Scopes: `read_orders`, `read_all_orders`, `read_customers`, `read_products`,
  `read_inventory`, `read_reports`; request `read_all_orders` and protected customer data
  (level 1) under API access.
- **Distribution: custom distribution to the pilot merchant's store.** A
  development-only app can't be installed on a real store.

## 5. Becoming the admin

1. Sign up at `<APP_URL>/signup` with the admin email.
2. **Stop at "Name your company". Don't create one**: an admin can't belong to
   a company, so the grant below would be refused.
3. In the SQL editor:

   ```sql
   insert into public.platform_admins (user_id, note)
   select id, 'Founder OS team' from auth.users where email = '<admin email>';
   ```

4. Reload: admins go straight to `/admin` (sign-ups, activity, sync health,
   feedback). The admin sees no company's money, descriptions or files.

## 6. Giving the app to a pilot user

Send them `<APP_URL>/signup`. They create an account and name their company,
then connect Shopify from Connections. Orders start syncing within 5 minutes.
Their feedback (the Feedback button in the top bar) appears under Admin →
Feedback.
