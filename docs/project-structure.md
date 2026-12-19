# Project structure

```
app/            Screens. expo-router: every file is a route
  (auth)/       Login, register, OTP, verify email, forgot password, social role select, activate tenant
  (tabs)/       The four tabs: dashboard (landlord or tenant), messages, alerts, settings
  ara-partner/  AaraPartner area (own stack)
  lease-wizard/ Ontario lease wizard (index, step1–step6, step6a, step6b)
  chat/[id].tsx A conversation
  *.tsx         Everything else (stack screens and modals)
components/     Shared UI (banners, sheets, charts, date picker, maintenance/, messaging/, notifications/, ui/)
lib/            Data and domain logic (Supabase client + API, pure helpers)
services/       Feature services (messages, vendors, lease generation, OAuth, location)
store/          Zustand stores (auth, properties, tenants, leases, maintenance, unread counts, AaraPartner)
hooks/          use-auth, use-user-role, usePushNotifications, colour-scheme hooks
utils/          Small helpers (notification routing, lease stage, activity icons, Excel export, signed-lease upload)
constants/      Theme colours, country codes, built-in vendor list
supabase/
  migrations/   SQL migrations (see "Database changes" in setup-and-deploy.md)
  functions/    Deno Edge Functions
docs/           This documentation
```

## Screens by area

| Area | Screens |
|---|---|
| Auth | `(auth)/*`, `invite.tsx`, `invite-auth.tsx` (also served as `set-password.tsx`), `oauth-redirect.tsx` |
| Dashboards | `(tabs)/landlord-dashboard.tsx`, `(tabs)/tenant-dashboard.tsx` |
| Properties | `properties`, `property-detail`, `add-property`, `add-unit`, `add-room` |
| Tenants (landlord) | `tenants`, `tenant-detail`, `add-tenant` |
| Applicants / applications | `add-applicant`, `landlord-applications`, `landlord-application-review` |
| Leases (landlord) | `lease-wizard/*`, `leases`, `lease-detail` |
| Leases (tenant) | `tenant-lease-start`, `tenant-lease-step1`–`step6`, `tenant-lease-submitted`, `tenant-lease-status`, `tenant-leases` (shown as "My documents"), `tenant-lease-detail` |
| Maintenance | `landlord-maintenance-overview`, `landlord-maintenance-create`, `landlord-maintenance-detail`, `vendor-select`, `marketplace`, `tenant-maintenance-request`, `tenant-maintenance-confirmation`, `tenant-maintenance-status`, `tenant-maintenance-detail` |
| Money | `accounting`, `add-transaction`, `transaction-detail`, `pay-rent` (tenant) |
| Messaging | `(tabs)/messages`, `chat/[id]`, `start-chat` (landlord), `tenant-start-chat` (tenant) |
| Notifications | `(tabs)/alerts` (current), `notifications` (older screen still opened by the dashboard bells; see [Known issues](known-issues.md)) |
| Account | `(tabs)/settings`, `profile` |
| AaraPartner | `ara-partner/dashboard`, `referrals`, `submit-referral`, `payouts`, `profile` |

Screens that nothing links to any more are listed in [Known issues](known-issues.md#unused-screens).

## How data flows

```
Screen ──► Zustand store (optional cache) ──► lib/supabase.ts or lib/<feature>.ts ──► Supabase
```

- **`lib/supabase.ts`** holds the Supabase client and most of the data API: about 6,000
  lines and roughly 100 exported functions, grouped loosely by domain.
- **Newer features keep their API in their own small module:**
  - `lib/rentPayments.ts`: Pay rent
  - `lib/tenantNotices.ts`: notices and rent status
  - `lib/rentCollection.ts`: dashboard rent maths
  - `lib/rentStatus.ts`: tenant rent banner
  - `lib/maintenancePermissions.ts`
- **Stores** cache lists (properties, tenants, maintenance, unread counts). Screens refresh
  on focus (`useFocusEffect`) and when the app returns to the foreground (`AppState`).
- **Writes that cross ownership lines** go through Postgres functions (`supabase.rpc(...)`)
  that check permissions server-side. Examples: a tenant reporting a payment, a landlord
  publishing a notice, ending a lease, archiving and deleting.
- **Realtime:** chat messages, notifications (badge counts), and profile role changes.

## UI conventions

- **Palette:** monochrome, defined inline per screen with an `isDark` switch. Most
  common pairs (`dark : light`):
  - text: `#FFFFFF : #111315`
  - secondary text: `#9BA1A6 : #6E7377`
  - card: `#1A1B1E : #FFFFFF`
  - border: `#26282C : #E5E5E7`
  - background: `#0B0B0C : #F2F2F4`
  - The same values are in `constants/theme.ts`.
- **Colour only for meaning:** red for overdue or critical, amber for warnings, green for
  paid. Severity is never shown by colour alone; there's always an icon and text label too.
- **Icons:** `MaterialCommunityIcons`, monochrome. No emoji as icons.
- **Accessibility:** touch targets ≥ 44pt, and an `accessibilityLabel` on every icon-only
  button.
- **Screen code:**
  - Prefer render functions (`renderX()`) over components declared inside a component.
  - Call all hooks before any early `return`.
- **Dates:** parse `YYYY-MM-DD` as a *local* date (`lib/dateUtils.ts`). Never use
  `new Date('2026-12-01')`, which is read as UTC and can show the wrong day.
- **Before a migration has run:** screens for a new feature detect the "not set up yet"
  error codes (`PGRST202`, `PGRST204`, `PGRST205`, `42P01`, `42703`, `42883`) and hide
  themselves instead of crashing.

## Tooling

- `npm run lint` (Expo ESLint config).
- `npx tsc --noEmit -p .` type-checks the project. There are about 257 existing type
  errors in older files; make sure a change doesn't add new ones.
- There's no automated test runner. Pure logic (for example `lib/rentStatus.ts`) is
  tested by compiling it with `tsc` and running a small Node script; see
  `docs/superpowers/plans/`.
- Loose scripts in the root (`run_migration.js`, `patch_*.js`, `fix-edge.sh`,
  `test-query.js`, `*.patch`, `ts_errors.txt`) are one-off leftovers. The app doesn't use
  them.
