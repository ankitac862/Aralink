# Known issues and tech debt

Problems we know about in the current code, as of 2026-12-17. Fix them when you're working
nearby. Remove an entry once it's fixed.

## Behaviour
- **Any signed-in user can add an in-app alert for any other user.** Since
  `20261217000300_push_tokens_and_notifications.sql`, signed-out callers can't. Closing it
  fully means creating alerts on the server instead of from the app.
- **Alerts are sent from the sender's phone.** Each notification row and push is created
  by the app after the action. If the app closes or the network drops in between, the
  alert is lost.
- **Tapping a push when the app is closed** is not checked on a real device. The tap now
  waits for sign-in (see [features](features.md#notifications-and-push)), but only if
  `expo-notifications` delivers the launch tap to the listener. If it doesn't, the app
  opens on the dashboard; `getLastNotificationResponseAsync` would cover that.
- **A phone that signs out offline keeps its account's pushes** until someone signs in on
  it. Sign-out gives up removing the phone after 3 seconds.
- **No "move to another room" flow.** To move a tenant you have to end the lease and
  create a new one.
- **Maintenance urgency is hidden but required.** `maintenance_requests.urgency` is
  NOT NULL, so the tenant form always saves `low`. Landlords can't tell urgent requests
  from routine ones.
- **Lease countersign alerts skip managers.** When a tenant signs, the edge function
  `notify-landlord-lease-countersign` tells only the property owner. That's deliberate,
  according to the comment on `notifyLandlordLeaseCountersign` in `lib/supabase.ts`. Other
  tenant and applicant alerts reach managers too; see
  [features](features.md#property-managers).
- **Approving an application doesn't expire its invites.** `invites` has row level security
  on and no policies, so the app's `update invites set status = 'expired'` (in the approval
  clean-up in `lib/supabase.ts`) changes nothing, for landlords and managers alike.
- **Old transactions without a tenant.** Rent rows created before `lease_id` and
  `tenant_id` were saved on transactions can't be matched to a lease. They only reduce
  the dashboard's overdue total (see `lib/rentCollection.ts`).

## Data traps
These cause most of the bugs. They are explained in
[data-model.md](data-model.md#read-this-first-identity-traps):
- `tenants.id` and the login (auth) id are easy to mix up.
- `tenants.user_id` is unreliable.
- Old migrations treat the `tenant_property_links` id columns as text (`::text` casts).
  The live columns are uuid now.
- **Sign-up silently skips the profile on error.** `handle_new_user` (the trigger on
  `auth.users`) logs any error and still creates the account, but with no `profiles` row.
  Property-manager features find accounts through `profiles`, so a missing row shows up as
  "No property manager account with that email" or "not set up as a Property Manager".
  Migration `20261217000000_fix_signup_profile_trigger.sql` fixes the bug that caused
  this (the trigger read `NEW.app_metadata` instead of `raw_app_meta_data`) and backfills
  the missing rows. To check for strays: auth users with no matching `profiles.id`.

## Unused screens
These files are still in `app/`, but no live screen links to them. Expo Router still
registers them as routes. Leave them alone unless you are deleting them on purpose, and
check for deep links first.

| Screen | Notes |
|---|---|
| `explore.tsx`, `modal.tsx` | Expo template leftovers |
| `dashboard.tsx` | Old dashboard; replaced by `(tabs)/landlord-dashboard` and `(tabs)/tenant-dashboard` |
| `settings.tsx` (root) | Replaced by `(tabs)/settings` |
| `maintenance.tsx` → `maintenance-detail.tsx` | Replaced by the `landlord-maintenance-*` and `tenant-maintenance-*` screens |
| `applicants.tsx`, `applicant-detail.tsx` | Replaced by `landlord-applications` and `landlord-application-review` |
| `invoice-detail.tsx` | Mock screen |
| `tenant-view-lease.tsx`, `tenant-lease-review-sign.tsx` | Replaced by `tenant-leases` and `tenant-lease-detail` |
| `finalize-lease-terms.tsx` → `lease-preview.tsx` → `lease-sent.tsx` | Old lease flow; replaced by `lease-wizard/` |
| `debug-properties.tsx` | Debug screen |

## Code health
- **`lib/supabase.ts` is very large:** about 6,000 lines and over 100 exports. New code goes
  in focused files in `lib/` (for example `lib/rentPayments.ts` and
  `lib/tenantNotices.ts`), not in this file.
- **TypeScript:** `npx tsc --noEmit` reports about 257 existing errors. Don't add more.
- **Lint:** there are existing lint errors in `app/property-detail.tsx`
  (`react/no-unescaped-entities`) and many `exhaustive-deps` warnings.
- **Package name:** `package.json` is still named `"my-app"`.
- **`supabase/functions/resolve-tenant copy/`** is an accidental copy of several function
  folders. Delete it once you're sure it was never deployed.
- **Leftover files in the root:**
  - `fix-edge.sh`, `patch_edge_func.js`, `patch_leases.js`, `run_migration.js`,
    `test-query.js`, `update-dashboard.patch`, `ts_errors.txt` are one-off scripts and
    output. Nothing in the app or the build uses them.
  - `web/` is empty.
- **Leftover lease PDF options:** the XFA options in the lease PDF code aren't used (see
  [lease-pdf.md](lease-pdf.md#leftovers)).
- **Base schema:** the base tables aren't in `supabase/migrations/`, so you can't build the
  database from scratch out of this repo.
- **Old SQL scripts:** 41 one-off `*.sql` files from earlier debugging are archived in
  [`archive/sql/`](archive/sql/). They are **not** migrations and may undo the current
  access rules. Don't run them; use `supabase/migrations/` instead.
