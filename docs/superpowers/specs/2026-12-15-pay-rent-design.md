# Pay Rent — design

Date: 2026-12-15 · Status: approved in chat ("go ahead"), approach A

## Goal

Tenants can pay rent by Interac e-Transfer (card via Stripe comes later) or record a
payment made outside the app. Nothing counts as income until the landlord (or an active
property manager) confirms it in their bank and approves it; approval creates the paid
rent income transaction in the landlord's Accounting.

## Decisions

| Topic | Decision |
|---|---|
| Where e-Transfer goes | Per property: `properties.etransfer_email`, set by the owner/manager on Property Detail |
| Proof from tenant | None. Amount, date, method, optional note |
| Data model | New `rent_payments` table (tenant claims). Approval writes one `transactions` row |
| Who approves | Property owner or active manager (`property_collaborators.status = 'active'`) |
| Card / Stripe | Shown, disabled, "Coming soon". `method = 'card'` reserved for the Stripe webhook later |
| Entry point | 5th quick-action tile on the tenant home, full width |

## Data

`properties.etransfer_email text null` — new column.

`rent_payments`:

| column | notes |
|---|---|
| id, created_at, updated_at | |
| tenant_user_id | auth user who submitted (RLS owner) |
| tenant_record_id → tenants.id | used as `transactions.tenant_id` on approval |
| property_id, unit_id, sub_unit_id, lease_id | resolved server-side from the active tenancy |
| amount numeric(12,2) > 0, paid_on date, method | method ∈ etransfer, cash, cheque, other, card |
| note | tenant's optional note |
| status | submitted → approved / rejected (final) |
| review_note, reviewed_by, reviewed_at | landlord side |
| transaction_id → transactions.id | set on approval |

RLS: SELECT for the submitting tenant, the property owner and active managers. No direct
INSERT/UPDATE/DELETE — all writes go through two SECURITY DEFINER functions.

## Server functions (migration `20261215000300_rent_payments.sql`, run by the user)

- `submit_rent_payment(p_amount, p_paid_on, p_method, p_note, p_property_id default null)`
  - Resolves the caller's active tenancy the same way the tenant home does:
    tenant record (`tenants.user_id = auth.uid()` or email match) → active
    `tenant_property_links` row. The caller must not own the property.
  - Also resolves the active or signed lease, if any.
  - Validates the amount, the method (`card` not allowed here) and the date (not in the
    future, Toronto time).
  - Ignores an identical submission made within the last 2 minutes (double tap).
  - Inserts the row and notifies the owner and active managers
    (notification type `rent_payment`).
- `review_rent_payment(p_payment_id, p_approve, p_note default null)`
  - Locks the row; it must still be `submitted`. The caller must be the owner or an active
    manager.
  - On approve: inserts the `transactions` row (type income, category rent, status paid,
    date = paid_on, `user_id` = property owner, tenant/lease/unit/room tags), then marks
    the payment approved and links the transaction.
  - On reject: marks it rejected with the note.
  - Notifies the tenant either way.

The app detects a missing migration (PGRST202 / 42P01 / 42703). The tenant screen then
shows "Payments aren't set up yet"; landlord screens simply hide the verify section.

## Screens

- **Tenant home** (`tenant-dashboard.tsx`): a 5th quick-action tile, full width,
  "Pay rent", opening `/pay-rent`.
- **Pay rent** (`app/pay-rent.tsx`, new):
  - **Header:** monthly rent, plus this month's approved and awaiting-approval totals.
  - **Methods:**
    - *e-Transfer:* the property's e-Transfer email with a Copy button, an editable
      amount, and "I've sent it", which submits with today's date.
    - *Card:* disabled, "Coming soon".
    - *Paid another way:* amount, date, method (cash / cheque / other), note, and
      "Submit for approval".
  - **History:** amount, date, method, and status (Awaiting approval / Approved / Not
    received, plus the landlord's note).
  - **No e-Transfer email set:** shows "Ask your landlord for e-Transfer details".
- **Landlord review** (`components/rent-payments-to-verify.tsx`, new, shared):
  - Lists submitted payments with Approve and Not received actions. Not received opens a
    small modal for an optional note.
  - Used at the top of Accounting (all properties) and in a tenant's Ledger card (that
    tenant only). Both screens reload their transactions after an approval.
- **Property Detail:** a "Rent payments" card showing the e-Transfer email, with an Edit
  modal that saves `properties.etransfer_email`.
- **Notifications:** `rent_payment` opens `/accounting` for landlords and managers, and
  `/pay-rent` for tenants.

## Related fixes in the same change

- `20261215000200_tenant_property_managers.sql` (not yet run): the active-tenancy check
  compared `tenant_property_links.tenant_id` to `auth.uid()`, but that column holds
  `tenants.id`. Join through `tenants` instead.
- `tenant-start-chat.tsx`: same mistake. It also finds tenant records by `user_id`, not
  only by email.

## Out of scope

Stripe integration, receipts/attachments, rent due-date tracking and reminders, partial-
payment balances, tenant withdrawing a submission.

## Testing

- Typecheck and lint the touched files.
- Dry-run the migration SQL logic against real data with read-only SELECTs.
- Manual check by the user in Expo Go after running the migration, in this order:
  1. Set the e-Transfer email on Property Detail.
  2. As the tenant, pay rent by e-Transfer.
  3. As the landlord, approve it from Accounting.
  4. Confirm the income appears in Accounting and in the tenant's Ledger.
  5. Repeat with Not received and confirm the tenant sees the note.
