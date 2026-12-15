# Deploying Founder OS (v1 pilot)

Three pieces, one database:

| Piece | Host | From |
|---|---|---|
| Database, auth, cron jobs | Supabase project `csdymrkfizbwfjkhcaok` ("Founder OS") | `supabase/migrations` |
| Web app | Vercel | `web/` |
| Sync worker | Railway (cron service, every 5 min) | `api/` |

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

Live: project `founder-os` at **https://founder-os-sooty-sigma.vercel.app**,
deploying `main` on every push. First-time setup:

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

Railway project `founder-os` (workspace "Naina Dugar's Projects"), service
`sync-worker`, environment `production`. It is deployed from the CLI, not from
GitHub, so a push does **not** redeploy it. After changing anything in `api/`:

```bash
cd api
railway up --service sync-worker --ci     # uploads api/ (never .env: see .railwayignore), builds api/Dockerfile
```

Set up once (already done):

- `railway init --name founder-os` and `railway add --service sync-worker`, run in `api/`.
- Cron schedule `*/5 * * * *` (UTC). Railway deprecated config files, and the
  CLI has no cron command, so it was set through the API:

  ```bash
  railway api 'mutation($sid: String!, $eid: String, $input: ServiceInstanceUpdateInput!) { serviceInstanceUpdate(serviceId: $sid, environmentId: $eid, input: $input) }' --raw-var sid=<service id> --raw-var eid=<environment id> --var 'input={"cronSchedule":"*/5 * * * *"}'
  ```

  (`railway status --json` shows both ids.) A cron service has no restart
  policy: each run syncs what is due, waits, logs JSON lines and exits, and
  Railway skips a run while the previous one is still going.
- Variables:

  | Name | Value |
  |---|---|
  | `SUPABASE_URL` | `https://csdymrkfizbwfjkhcaok.supabase.co` |
  | `SUPABASE_SERVICE_ROLE_KEY` | the secret / service role key (only here, never in Vercel). Set it from `api/.env` without it touching the command line: see below |
  | `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | same as the web app, once the Shopify app exists |

  ```powershell
  ((Get-Content api\.env | Where-Object { $_ -like 'SUPABASE_SERVICE_ROLE_KEY=*' }) -replace '^SUPABASE_SERVICE_ROLE_KEY=', '').Trim().Trim('"') | railway variable set SUPABASE_SERVICE_ROLE_KEY --stdin --service sync-worker --project <project id> --environment production
  ```

Plan: the workspace is on Railway's trial ($5 credit). Subscribe to Hobby
($5/month, usage included) before the trial ends or the worker stops. Each run
takes about 3 seconds, so usage stays far below the included amount; a hard
usage limit (workspace settings → Usage) caps any surprise.

Check it: `railway cron list --service sync-worker` (recent runs: EXITED is
good, CRASHED means the run failed) and `railway logs -s sync-worker --since 1h`
(JSON lines, never a secret). Every run logs `run_started` and `run_finished`
(with how many sources it synced), so a run with nothing to do still shows it
reached the database. `railway cron run --service sync-worker --yes` runs it now.

## 4. Shopify app (Partner dashboard)

- App URL: `<APP_URL>/api/connect/shopify/install`
- Allowed redirection URL: `<APP_URL>/connections/shopify/callback`
- Webhooks: `<APP_URL>/api/webhooks/shopify` for `app/uninstalled`,
  `customers/data_request`, `customers/redact`, `shop/redact`.
- Scopes: `read_orders`, `read_all_orders`, `read_customers`, `read_products`,
  `read_inventory`; request `read_all_orders` and protected customer data
  (level 1) under API access.
- **Distribution: custom distribution to the pilot merchant's store.** A
  development-only app can't be installed on a real store.

## 5. Becoming the admin

Done on 2026-12-09 for the owner account. For another admin:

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

## 7. Before the pilot: checklist

Must do:

- [ ] Supabase → Authentication → URL Configuration: Site URL
      `https://founder-os-sooty-sigma.vercel.app`, Redirect URLs
      `https://founder-os-sooty-sigma.vercel.app/**`. (Confirm email is already
      off; set the minimum password length to 8 if not done.)
- [ ] Decide on a custom domain now if you want one: Shopify and Supabase URLs
      must be redone if the domain changes later.
- [ ] Shopify app (section 4): create it, custom distribution to the pilot's
      store, then client id / secret into Vercel (plus `APP_URL`, then
      redeploy), Railway, and Vault (`shopify_client_secret`).
- [ ] Subscribe the Railway workspace to Hobby.
- [ ] End-to-end test on the live site with a test account and a Shopify
      development store: sign up, name a company, connect, see orders within
      5 minutes, send feedback, see it in /admin. Then delete the test company.

Should do:

- [ ] Custom SMTP in Supabase so "Forgot password?" reaches the pilot (the
      built-in sender only emails project team members). Needs a domain.
- [ ] Supabase Pro for daily backups once real data is in (Free has none and
      pauses idle projects).
- [ ] Vercel Hobby is for non-commercial use; move to Pro when this is a
      commercial product.
- [ ] 2FA on GitHub, Vercel, Railway and Supabase.

Tell the pilot: sign up at `/signup`, name the company, Connections → enter
the store name → Connect Shopify → approve read-only access. Orders appear
within 5 minutes, then hourly. Only Shopify is self-serve in v1; other sources
are added by the team. Use the Feedback button in the top bar.
