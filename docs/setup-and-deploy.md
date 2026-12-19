# Setup and deploy

## Run the app locally
1. Install Node (LTS), then run `npm install` in `Aralink/`.
2. Create `.env.local` in `Aralink/`. These are the variable names the code reads; never
   commit the values.

   | Variable | Used for |
   |---|---|
   | `EXPO_PUBLIC_SUPABASE_URL` | Supabase project URL |
   | `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon (publishable) key |
   | `EXPO_PUBLIC_APP_URL` | Base URL used in email links |
   | `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` | Address autocomplete on Add Property |
   | `EXPO_PUBLIC_GOOGLE_CLIENT_ID_IOS` / `_ANDROID` | Google sign-in |
   | `EXPO_PUBLIC_APPLE_CLIENT_ID`, `EXPO_PUBLIC_FACEBOOK_APP_ID` | Other social sign-in (optional) |

3. Run `npm start` (`expo start`) and open the app in **Expo Go** on a simulator or phone.
   - **Reload:** press `r` in the Metro terminal.
   - **Metro cache problems:** restart with `npx expo start -c`.
   - **Changes to `.env.local` or `app.json`:** restart Metro.

There is **no test runner**. To check pure TypeScript logic (for example
`lib/rentCollection.ts` or `lib/rentStatus.ts`), compile it with
`npx tsc <file> --outDir <tmp> --module commonjs --target es2019 --strict --skipLibCheck`
and run the output with `node`.

**Type and lint checks:**
- `npx tsc --noEmit -p .` reports about **257 existing errors**. Compare the count before
  and after your change; don't let it grow.
- `npm run lint` runs ESLint (`expo lint`).

## Database changes
- **The base schema is older than `supabase/migrations/`.** Many core tables (profiles,
  properties, units, tenants, leases, transactions…) were created in the Supabase
  dashboard. The migrations folder only holds changes made since then.
- **To change the schema:**
  1. Add a new file named `supabase/migrations/YYYYMMDDHHMMSS_short_name.sql`.
  2. Run it in the **Supabase SQL editor**. The project owner runs production SQL
     themselves.
  3. Write migrations so they are safe to run twice: `create … if not exists`,
     `create or replace function`, `drop policy if exists` before `create policy`.
- **Keep the app working before the migration runs.** If a new table or RPC is missing,
  the app should hide that feature instead of crashing. Check for these error codes:
  `PGRST202`, `PGRST204`, `PGRST205`, `42P01`, `42703`, `42883`. Examples:
  `isRentPaymentsNotSetUp` and `isNoticesNotSetUp`.
- **Debug migrations:** two files have `debug_` in their name (`…0709…`, `…0713…`), and
  `…0714…` drops what `…0713…` added. They are kept for history only.

## Edge Functions (`supabase/functions/`)
| Function | Called from | Secrets beyond the defaults |
|---|---|---|
| `invite-tenant` | `lib/supabase.ts` (Add Tenant) | `INVITE_TOKEN_PEPPER`, `APP_URL` / `EXPO_PUBLIC_APP_URL`, `INVITE_REDIRECT_APPEND_QUERY` |
| `send-tenant-invitation` | `lib/supabase.ts` | `RESEND_API_KEY`, `FROM_EMAIL` |
| `get-invite`, `accept-invite`, `decline-invite` | `lib/supabase.ts` (`invite.tsx`) | `INVITE_TOKEN_PEPPER` |
| `invite-applicant` | `lib/supabase.ts` (Add Applicant) | `INVITE_TOKEN_PEPPER`, `SET_PASSWORD_REDIRECT_URL` / `INVITE_AUTH_REDIRECT_URL`, `WEB_INVITE_REDIRECT_URL`, `SITE_URL`, `APP_URL` |
| `complete-applicant-invite-password` | not called by this app (`verify_jwt = false`) | `INVITE_TOKEN_PEPPER` |
| `resolve-tenant` | `lib/supabase.ts` | `APP_URL`, `SITE_URL`, `WEB_INVITE_REDIRECT_URL` |
| `hard-delete-tenant-account` | `lib/supabase.ts` | none |
| `generate-lease-pdf` | `services/lease-generation-service.ts` | `PDFCO_API_KEY`, `LEASE_TEMPLATE_URL` (see [lease-pdf.md](lease-pdf.md)) |
| `send-lease` | `services/lease-generation-service.ts`, `store/ontarioLeaseStore.ts` | `RESEND_API_KEY` or `EMAIL_SERVICE_URL` + `EMAIL_API_KEY`, `FROM_EMAIL` |
| `notify-landlord-lease-countersign` | `lib/supabase.ts` | none |
| `send-message-notification` | `services/messageService.ts` | none |
| `send-push-notification` | `lib/sendPushNotification.ts`, `lib/supabase.ts` | none |
| `send-broadcast-push` | admin side only (not this app) | `BROADCAST_SECRET` |
| `generate-monthly-payouts` | pg_cron (`20260513000001_schedule_monthly_payouts.sql`) | none |

- **Default secrets:** every function also uses `SUPABASE_URL` and
  `SUPABASE_SERVICE_ROLE_KEY`, which Supabase injects automatically. `SUPABASE_ANON_KEY`
  is injected too.
- **Setting secrets:** set the others in the Supabase dashboard under *Edge Functions →
  Secrets*.
- **Deploying:** run `supabase functions deploy <name>`.
  - **Deploy from the code that is live now.** Several functions were edited in the
    dashboard, so check that the local `index.ts` matches the deployed version first.
  - **JWT checks:** `supabase/config.toml` sets `verify_jwt` for a few functions. The
    hosted dashboard must match it.
- **`resolve-tenant copy/`** is an accidental duplicate folder. Don't deploy it (see
  [known-issues.md](known-issues.md)).

### Auth redirect URLs
`supabase/config.toml` lists `site_url` and `additional_redirect_urls` (`aralink://**`,
`/invite-auth`). The local file does **not** change the hosted project. Copy any change
into *Authentication → URL Configuration* in the dashboard.

## Builds (EAS)
`eas.json` has three build profiles:

| Profile | Purpose |
|---|---|
| `development` | Dev client; Android APK, iOS simulator |
| `preview` | Internal distribution; Android APK |
| `production` | Android app bundle; build number goes up automatically |

| Script | What it does |
|---|---|
| `npm run build:android:preview` / `build:android:production` | Android build |
| `npm run build:ios:preview` / `build:ios:production` | iOS build |
| `npm run build:web` | Web export (`expo export --platform web`) |

Push notifications need a development or production build. Expo Go only works partly for
push.
