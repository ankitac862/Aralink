# Rent-due banner & landlord notices — design

Date: 2026-12-15 · Status: approved in chat (parts 1–3), approach A

## Goal

1. Tenants see a "needs attention" banner on their home screen when rent is coming
   up, due, overdue, or reported and waiting for approval.
2. Landlords (and active property managers) can publish a **Warning** or
   **Critical** notice to one tenant or to every current tenant of a property.
   It shows as a banner on the tenant's home screen until the tenant hides it.

## Decisions

| Topic | Decision |
|---|---|
| Rent banner timing | From 5 days before the due date until paid; red after the due date; "awaiting approval" once reported; gone once approved/recorded |
| Notice audience | One tenant (from Tenant Detail) or all current tenants of a property (from Property Detail) |
| Notice lifetime | Until the tenant hides it (X) — both severities. Landlord can also Remove it |
| Data model | Dedicated `tenant_notices` + `tenant_notice_dismissals` (not reusing `notifications`) |
| Also notifies | One bell entry (`notifications`, type `tenant_notice`) + device push per recipient |
| Who can post | Property owner or active manager (`property_collaborators.status = 'active'`) |

## Tenant home screen

Placed between the home card and the quick actions, in this order:

1. **Critical notices**: red, `alert-octagon-outline` icon, label "Critical", title,
   message (3 lines, tap to expand), "From {landlord} · {date}", X to hide.
2. **Rent banner**: at most one. It has no X and taps through to `/pay-rent`.
3. **Warning notices**: amber, `alert-outline` icon, label "Warning", same layout.
4. The existing "Lease signature required" banner (unchanged).

Severity is never carried by colour alone: the icon and the text label differ, and each
banner has an accessibility label that includes the severity. Touch targets are ≥ 44pt.

### Rent banner states

| State | When | Look | Text |
|---|---|---|---|
| `none` | No active lease, rent ≤ 0, lease ended, or first due date is > 5 days away | hidden | — |
| `paid` | Confirmed payments ≥ rent | hidden | — |
| `reported` | Confirmed + awaiting approval ≥ rent | neutral | "Payment reported · awaiting approval" |
| `upcoming` | today is 1–5 days before the due date | neutral | "Rent due {Mon D} · ${left}" |
| `due_today` | today = due date | neutral | "Rent due today · ${left}" |
| `overdue` | today > due date | red | "Rent overdue · ${left} left · was due {Mon D}" |

`left` = rent − confirmed − awaiting (never below 0).

### Rent status rules (lib/rentStatus.ts, pure, unit-tested)

Inputs: `{ rent, payDay, startDate, endDate }` plus a list of payments
`{ amount, date, kind: 'confirmed' | 'awaiting' }` and `today` (all `YYYY-MM-DD`).

- **Due dates** are the lease's rent day (`form_data.rentPaymentDay`, default 1; clamped
  to the month length) in each month, starting with the first one on or after the lease
  start date.
- **Current due date D** is the latest due date ≤ today + 5 days. If there's none yet, or
  the lease ended before D, the state is `none`.
- **Payments that count toward D** are those dated in `[D − 14 days, today]`. For the
  lease's first due date, every payment dated before it also counts. This covers paying
  before the lease starts.
- `confirmed` covers approved Pay rent reports and rent the landlord recorded in
  Accounting. `awaiting` covers Pay rent reports with status `submitted`. Rejected
  reports are ignored.
- The banner only tracks the most recent rent. Older arrears are the landlord's to chase,
  for example with a notice.
- Known edge: a payment made 20+ days late can also count toward the next month's rent.
  This is accepted to keep the rule simple.

## Landlord side

### Tenant Detail
- A **"Send notice"** button next to Message opens the compose sheet for that tenant.
- A **Notices** card lists notices posted to this tenant: severity, title, date, then
  "Hidden by tenant · {date}" or "Showing", plus **Remove**. The card is hidden when
  there are none.

### Property Detail
- A **Notices** card, next to the Rent payments card, with a **"Post to all tenants"**
  button. It lists property-wide notices: severity, title, date, "Hidden by N of M",
  and **Remove**.

### Compose sheet
- **Severity:** segmented control, Warning (default) or Critical.
- **"Rent reminder"** quick fill (tenant mode only). Title "Rent overdue"; message "Your
  rent{ of $X} is overdue. Please pay as soon as possible or contact me." The amount is
  included when Tenant Detail knows the tenant's lease rent. Both fields stay editable.
- **Title:** 1–80 characters. **Message:** 1–1000 characters.
- **Send.** Critical asks for confirmation first: "It shows in red at the top of their
  home screen until they hide it."
- **Result:** "Sent to N of M tenants". Tenants without an app account can't receive
  notices. If nobody can be reached, the message says so and nothing is posted.

## Data (migration `20261215000400_tenant_notices.sql`, run by the user)

`tenant_notices`:

| column | notes |
|---|---|
| id, created_at | |
| property_id → properties (cascade) | |
| tenant_record_id → tenants.id (cascade), null | null = every current tenant of the property |
| severity | `warning` \| `critical` |
| title (1–80), body (1–1000) | trimmed |
| created_by → auth user | |
| target_count int | tenant records targeted at publish time (the "M" in "Sent to N of M") |
| recipient_count int | of those, how many had an app account (the "M" in "Hidden by N of M") |
| removed_at | set by Remove; removed notices are never shown to tenants |

`tenant_notice_dismissals`: `(notice_id → tenant_notices cascade, user_id, dismissed_at)`,
primary key `(notice_id, user_id)`.

**Access**
- `_can_manage_property(property_id)` is true for the owner or an active manager.
- `tenant_notices`: select for `_can_manage_property(property_id)`.
- `tenant_notice_dismissals`: select for managers of the notice's property.
- No insert/update/delete grants on either table. All writes go through the functions
  below, which are security definer and granted to `authenticated` only.

**Functions**
- `publish_tenant_notice(p_property_id, p_tenant_record_id, p_severity, p_title, p_body) → jsonb`
  1. Requires `_can_manage_property`.
  2. If a tenant is given, it must have an active `tenant_property_links` row for the
     property. Tenants only see notices for properties where they have an active link,
     so a notice to anyone else could never be shown.
  3. Targets are that tenant, or every tenant record with an active link to the property.
  4. Each target's app account is resolved as: `tenants.user_id`, when it isn't the owner
     or a manager of the property; otherwise `profiles.id` matched on lower(email).
  5. Inserts the notice, then one `notifications` row per recipient (type `tenant_notice`,
     `related_id` = notice id, data `{noticeId, propertyId, severity}`).
  6. Returns `{ notice_id, recipients uuid[], target_count }`. Returns no notice and an
     empty `recipients` if there are no targets.
  7. Double-tap guard: the same author, target, title and body within 1 minute returns
     the existing notice.
- `remove_tenant_notice(p_notice_id)`: requires `_can_manage_property`. Sets `removed_at`.
- `get_my_notices() → table(id, severity, title, body, created_at, property_label, author_name)`
  1. The caller's tenant records are found the same way as in `submit_rent_payment`:
     `tenants.user_id = caller` or the email matches the JWT email, with an active link,
     and the caller doesn't own the property.
  2. Returns notices for those properties where `tenant_record_id` is null or one of the
     caller's records, `removed_at` is null, and the caller hasn't dismissed it.
  3. Ordered critical first, then newest.
- `dismiss_tenant_notice(p_notice_id)`: only for a notice the caller can see. Upserts a
  dismissal.
- `get_my_rent_status() → jsonb`
  1. Same tenancy resolution as above, then the lease: `tenant_id` = tenant record,
     same property, status `active`/`signed_pending_move_in`, with active preferred.
  2. Returns `{ rent, pay_day, start_date, end_date, property_label, payments: [{amount, date, kind}] }`,
     or null when there's no tenancy or lease.
  3. Payments from the last 400 days:
     - the caller's `rent_payments`: approved → `confirmed`, submitted → `awaiting`;
     - `transactions` (income · rent · paid) whose `tenant_id` = tenant record or
       `lease_id` = lease, excluding those created by approving a Pay rent report
       (`rent_payments.transaction_id`) → `confirmed`.

## App

New:
- `lib/rentStatus.ts`: `computeRentStatus(input, today)` → `{ state, dueDate, rent, left, awaiting }`.
- `lib/tenantNotices.ts`:
  - calls: `fetchMyNotices`, `dismissNotice`, `fetchMyRentStatus`, `publishNotice`,
    `removeNotice`, `fetchPostedNotices`;
  - `publishNotice` sends a push to each recipient via `triggerPushNotification` with
    data `{ type: 'tenant_notice', noticeId }`;
  - `isNoticesNotSetUp(error)` uses the same missing-migration codes as Pay rent.
- `components/tenant-notice-banner.tsx`, `components/rent-due-banner.tsx`
- `components/notice-compose-sheet.tsx`, `components/posted-notices.tsx` (list plus
  button plus sheet; used on Tenant Detail and Property Detail)

Edited:
- `app/(tabs)/tenant-dashboard.tsx`: loads notices and rent status on focus and on
  pull-to-refresh, then renders the banners in the order above.
- `app/tenant-detail.tsx`: "Send notice" button and posted-notices card.
- `app/property-detail.tsx`: Notices card.
- `utils/notificationRouting.ts`: tenant `tenant_notice` → tenant home.

**Before the migration is run** every new piece hides itself. Missing-function errors are
swallowed, and existing screens behave exactly as today.

## Testing

- `lib/rentStatus.ts` scenarios (compiled and run with node from the scratchpad; the repo
  has no test runner):
  - upcoming 5 days out, and 6 days out (hidden);
  - due today; overdue; partial payment;
  - reported, then approved;
  - landlord-recorded cash;
  - paid 10 days early; paid before the lease starts (Ghost);
  - lease ended; no lease;
  - rent day 31 in a 30-day month.
- `tsc` and `eslint` on the changed files.
- After the user runs the migration: read-only SQL checks (functions exist, policies,
  grants) and a manual run-through:
  1. Ghost sees no rent banner (paid ahead).
  2. Landlord sends Ghost a Warning, then a Critical.
  3. Ghost sees both, hides the Warning, and the landlord sees "Hidden by tenant".
  4. Landlord posts property-wide, then removes it.
