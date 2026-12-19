# Features

How each feature works end to end, and where its code lives. Table and status details are
in [data-model.md](data-model.md).

---

## Sign-in and accounts
- **Email + password, plus Google sign-in.** Screens are in `app/(auth)/`. `store/authStore.ts`
  restores the session on launch and listens for `profiles.user_type` changes, for example
  when an applicant becomes a tenant.
- **Google sign-in:** the user picks a role on `(auth)/social-role-select.tsx`
  (`services/oauth-service.ts`).
- **Email links** (invites, password set or reset) land on `invite-auth.tsx`, which is also
  served as `set-password.tsx`. It exchanges the token and lets the user set a password.
  `profiles.has_set_password` tracks whether that's done, because Supabase magic links only
  work once.

## Properties, units and rooms
- **Screens:** `properties` → `property-detail` → `add-unit` / `add-room`, plus
  `add-property` (with address autocomplete).
- **Data:** `store/propertyStore.ts` → `lib/supabase.ts`.
- **Deleting:** the `archive_and_delete_property` / `_unit` / `_subunit` RPCs copy rows
  into the archive tables first. `check_entity_has_tenant` blocks deleting anything that
  still has a tenant. Units and rooms can be deleted by the property's owner or its
  manager; a property only by its owner.
- **Property Detail also shows:**
  - **Rent payments:** the property's Interac e-Transfer email
    (`components/property-etransfer-card.tsx`).
  - **Notices:** post a notice to every current tenant (`components/posted-notices.tsx`).
  - **Documents:** files for every tenant (`components/documents-card.tsx`).
  - **Property manager / Landlord:** see [Property managers](#property-managers).

## Tenants (landlord side)
- **Screens:** `tenants` → `tenant-detail`.
- **Inviting a tenant:** `add-tenant` → `inviteTenantToProperty`, which uses the
  `invite-tenant` function and the `send-tenant-invitation` email function. The tenant
  opens the link, then `invite.tsx` (accept or decline through the `get-invite`,
  `accept-invite` and `decline-invite` functions) or `(auth)/activate-tenant.tsx`
  (activates through `tenant_invitations`).
- **Tenant Detail shows:**
  - status, place, and rent;
  - **Message** (in-app chat), **Email**, and **Notice** (send a Warning or Critical
    notice);
  - details;
  - the ledger, with rent payments to verify;
  - leases (including End lease early via `components/end-lease-sheet.tsx`);
  - maintenance;
  - an Excel export of the ledger (`utils/excelExport.ts`).
- **Finding a tenant's login account** goes through `resolveTenantUserId` in
  `tenant-detail.tsx`, which works around `tenants.user_id` being unreliable (see
  [data-model.md](data-model.md#read-this-first-identity-traps)).
- **Removing a tenant:** `archive_and_delete_tenant` (owner or manager of a property the
  tenant is at), or a full account delete through the `hard-delete-tenant-account`
  function.

## Applications → lease → move-in
1. **Invite an applicant:** `add-applicant` → the `invite-applicant` function, which
   creates an `applicants` row and sends a Supabase Auth email.
2. **The applicant applies:**
   - `tenant-lease-start` → `tenant-lease-step1`…`step6` (personal info, co-applicants,
     income, references, documents) → `tenant-lease-submitted`.
   - Progress shows on the tenant dashboard and in `tenant-lease-status`.
3. **The landlord reviews:**
   - `landlord-applications` → `landlord-application-review`.
   - `approveApplication(id, 'now' | 'later')`. `convertApplicantToTenant` creates the
     tenant record and the `tenant_property_links` row.
4. **Lease:** the landlord fills in the Ontario Standard Lease in `lease-wizard/` (stored
   in `store/ontarioLeaseStore.ts`). Then:
   - `generate-lease-pdf` creates the PDF → status `generated` (see
     [lease-pdf.md](lease-pdf.md)). The landlord can also upload their own PDF instead
     (`uploaded`).
   - `send-lease` emails it to the tenant → `sent`.
5. **The tenant reviews it** in `tenant-leases` → `tenant-lease-detail`. They download it,
   sign it outside the app and email it back, or **reject** it with a reason (`rejected`).
6. **The landlord uploads the signed copy** (`utils/uploadSignedLease.ts`) →
   `signed_pending_move_in`.
7. **Move-in:** on the move-in date the hourly cron makes the tenancy and lease `active`.
   `activateScheduledTenancyForUser` does the same when the tenant opens the app, and the
   landlord can activate early.
8. **Ending:** End lease early (`end_lease_early` RPC). A past or present date ends the
   lease now; a future date is ended by the hourly `end-due-leases` job. The landlord can
   cancel a scheduled end with `cancel_lease_early_end`.

The landlord sees each lease's stage and next step from `utils/leaseStage.ts`.

## Maintenance
- **Tenant:**
  - `tenant-maintenance-request` (category, description, photos uploaded to
    `maintenance-attachments`) → `tenant-maintenance-confirmation`;
  - then `tenant-maintenance-status` → `tenant-maintenance-detail`, which shows progress
    and lets them leave feedback and a rating.
- **Landlord:**
  - `landlord-maintenance-overview` (queue) → `landlord-maintenance-detail` (status,
    comments, resolution, vendor);
  - `landlord-maintenance-create` creates a request on a tenant's behalf;
  - `vendor-select` and `marketplace` pick vendors (`services/vendorService.ts`).
- **Statuses:** `new` → `under_review` → `in_progress` / `waiting_vendor` → `resolved`
  (or `cancelled`). The urgency field is no longer asked for; the app always saves `low`.
- **Data:** `store/maintenanceStore.ts`, `services/maintenanceService.ts`. Permissions
  are in `lib/maintenancePermissions.ts`.

## Messaging
- **Screens:** `(tabs)/messages` (list) → `chat/[id]`. New chats start from `start-chat`
  (landlord), from Tenant Detail → Message, or from `tenant-start-chat` (tenant). A tenant
  can message their landlord *or* their property manager; managers come from the
  `get_property_managers_for_tenant` RPC.
- **Realtime:** `services/messageService.ts` subscribes to messages and conversations.
  Unread counts are in `store/unreadMessagesStore.ts`. Read receipts go through
  `mark_conversation_read`.
- **Push:** the `send-message-notification` function notifies the other party.

## Notifications and push
- **Notifications tab:** `(tabs)/alerts`. Grouped by day, with mark read, clear all, and
  swipe to delete. A tap deep-links through `utils/notificationRouting.ts`
  (`openNotification`), with separate rules for landlords and tenants.
- **Badges:** `store/unreadNotificationsStore.ts` (realtime on `notifications`).
- **Push setup:** `hooks/usePushNotifications.ts` registers the device and handles taps.
  `lib/sendPushNotification.ts` calls the `send-push-notification` function. Insert the
  `notifications` row first, then send the push.
- **One account per phone:** `lib/pushTokens.ts` saves the phone through the
  `register_push_token` database function, which also removes it from every other
  account. Sign-out (`authStore.signOut`) deletes the phone's row first. Before the
  migration is run, saving falls back to the old direct upsert.
- **Push taps** open the same screen as tapping that alert in the app
  (`openPushNotification` in `utils/notificationRouting.ts`), so they follow the user's
  role. Chat pushes always open the conversation; anything else with nothing to open
  goes to the alerts list. A tap waits until sign-in has finished and the root layout
  has stopped redirecting (`navigationSettled`), for up to 60 seconds. Taps while signed
  out, and on AaraPartner accounts, are ignored.
- **Who can add alerts:** signed-in users only (policy "Signed-in users can create
  notifications"). Edge functions use the service key, and database functions that add
  alerts run as the table owner, so neither is limited by it.
- **`send-push-notification`** only accepts the signed-in app or another edge function
  (service key); anyone else gets 401. It sends one request per device, because Expo
  refuses a request that mixes app builds. It removes tokens Expo reports as dead and
  returns honest `sent` / `failed` counts. The logic is in `push.ts` next to `index.ts`.
- **Broadcasts:** `send-broadcast-push` sends promotional pushes from the admin side,
  protected by `BROADCAST_SECRET`.

## Landlord dashboard
`(tabs)/landlord-dashboard.tsx`:
- **Rent collection ring** (`components/RentChart.tsx`, maths in `lib/rentCollection.ts`):
  - **Due** = the rent on each active lease for the period.
  - Each payment counts only against its own lease. A payment made before a lease starts
    counts toward the lease's first month. Old rent entries with no tenant attached still
    reduce what's overdue.
  - **Paid** = rent income received in the period. **Overdue** = due minus covered.
  - Periods: 1M, 3M, 6M, or a custom range.
- **Income vs expense chart.**
- **Manage tiles** with badges:
  - Accounting: rent payments to verify;
  - Maintenance: requests still `new`;
  - New Applicants: applications to review.
- **Recent activity.**

## Accounting
- **Screens:** `accounting` (summary, charts, revenue by property, transaction list) →
  `add-transaction` / `transaction-detail`.
- **"Rent payments to verify"** appears at the top of Accounting and in each tenant's
  ledger (`components/rent-payments-to-verify.tsx`).

## Pay rent (tenant)
Spec: [`superpowers/specs/2026-12-15-pay-rent-design.md`](superpowers/specs/2026-12-15-pay-rent-design.md).

- **Entry point:** the "Pay rent" tile on the tenant dashboard → `pay-rent.tsx`.
- **e-Transfer:** shows the property's `etransfer_email` with a Copy button. "I've sent
  it" reports the payment.
- **Paid another way:** amount, date, method (cash, cheque, other) and a note → reported.
- **Card (Stripe):** shown, but disabled ("Coming soon").
- **Reporting** calls `submit_rent_payment`, which notifies the landlord and managers.
- **Approving:** the landlord checks their bank, then Approve (`review_rent_payment`),
  which creates the paid rent income transaction. **Only approved payments count as
  income.** "Not received" rejects the report, with an optional note.
- **Client code:** `lib/rentPayments.ts`.

## Rent-due banner and landlord notices
Spec: [`superpowers/specs/2026-12-15-tenant-notices-design.md`](superpowers/specs/2026-12-15-tenant-notices-design.md).

- **Tenant home order:**
  1. Critical notices (red);
  2. the rent banner;
  3. Warning notices (amber);
  4. "Lease signature required".
- **Rent banner** (`components/rent-due-banner.tsx`, rules in `lib/rentStatus.ts`, data
  from `get_my_rent_status`):
  - "Rent due {date}" from 5 days before the due date;
  - "Rent due today" on the day;
  - red "Rent overdue" after it;
  - "Payment reported · awaiting approval" once reported;
  - hidden once paid.
  - Payments up to 14 days before the due date count toward it. Paying before the lease
    starts counts toward the first month.
- **Notices** (`components/tenant-notice-banner.tsx`):
  - Warning or Critical, with a title and message.
  - The tenant hides them with **X** (`dismiss_tenant_notice`).
  - Landlords and managers send them from Tenant Detail → **Notice**, or Property Detail →
    **Notices → Post to all tenants** (`components/notice-compose-sheet.tsx`). Sending
    also adds a bell entry and a push.
  - Landlords see "Hidden by tenant" and can **Remove** a notice
    (`components/posted-notices.tsx`).
- **Client code:** `lib/tenantNotices.ts`.

## Shared documents (My documents)
Spec: [`superpowers/specs/2026-12-15-tenant-documents-design.md`](superpowers/specs/2026-12-15-tenant-documents-design.md).

- **Tenant:** the dashboard tile **My documents** opens `tenant-leases.tsx`. The route
  name was kept so old links still work. The screen shows:
  - their leases, grouped by status as before;
  - **From your landlord:** shared files labelled "For you" or "Everyone at"
    plus the property name. Tapping a file opens it in the in-app browser through a 1-hour
    signed link (`openDocument`).
- **Landlord or manager:** the **Documents** card (`components/documents-card.tsx`) shows
  a list with **Upload file** and a trash icon.
  - On **Tenant Detail**, uploads go to that tenant only. Property-wide files appear as
    "All tenants" and are removed from Property Detail.
  - On **Property Detail**, uploads go to every tenant renting there now, plus anyone who
    moves in later.
- **Uploading:**
  1. Pick any PDF, photo, Word, Excel, TXT or CSV file up to 10 MB.
  2. The app uploads it to the private `tenant-documents` bucket, then calls
     `add_tenant_document`. If that call fails, the app deletes the uploaded file.
  3. `add_tenant_document` adds a `tenant_document` bell entry; the app sends the push.
     Tapping either opens My documents.
- **Removing:** `remove_tenant_document` deletes the record, then the app deletes the
  stored file.
- **Limits:**
  - A tenant who hasn't moved in yet (inactive link) can't be sent a file.
  - Tenants lose access when their tenancy ends.
- **Client code:**
  - `lib/tenantDocuments.ts` (data and storage);
  - `lib/documentFiles.ts` (file-type, name and size helpers).

## Property managers
Specs: [phase 1](superpowers/specs/2026-12-16-property-managers-design.md) and
[phase 2](superpowers/specs/2026-12-16-property-managers-phase2-design.md). Phases 1 and 2
are built, and so is phase 3 (dashboard, applications, notifications).

- **Accounts:** a manager signs up with the **Property Manager** account type and uses
  the landlord dashboard and tabs.
- **One manager per property.** Links live in `property_collaborators` (status `active`).
  Replaced or removed links are copied into `archive_property_collaborators` first.
- **Landlord, on Property Detail:** the **Property manager** card
  (`components/property-people-card.tsx`).
  - With no manager, it shows **Assign manager**; with one, **Change** and **Remove**.
  - Assigning asks for the manager's name and email. The email must belong to a
    Property Manager account and the name must match it (capitals and extra spaces are
    ignored), otherwise nothing is saved and an error is shown.
  - Uses `assign_property_manager` and `remove_property_manager`.
- **Manager, on Property Detail:** a read-only **Landlord** card. The delete-property
  button is hidden; only the owner can delete a property or change its manager.
- **Manager, on Add Property:** the landlord's name and email are required.
  `create_property_for_landlord` adds the property to that landlord's account, with the
  manager linked.
  - If the landlord already has that address and type, the manager is linked to it
    instead, unless it already has a different manager.
- **Manager's Profile:** "Properties I manage" lists each property with its landlord
  (`get_my_managed_properties`).
- **What a manager sees:** `fetchProperties`, `fetchTenants`, `fetchLeases`,
  `fetchTransactions`, `getTransactionAggregates` and the maintenance list also load
  managed properties. For landlords that extra query returns nothing, so their results
  don't change.
- **Manager's dashboard:** the tiles, the rent collection ring and the income vs expense
  chart also count managed properties. `fetchManagerScopePropertyIds` returns the
  properties the manager owns or manages, and `scopeToUser` (`lib/dashboardScope.ts`) adds
  them to each query. For a landlord the scope is null, so their queries don't change.
- **Applications (manager):** a manager can read and update applications and applicants
  on managed properties (migration `20261217000100_property_managers_applications.sql`).
  So they can review, approve or reject, use **Add as tenant**, and upload a signed lease
  from the application screens. They can't delete an application. On applicants they can
  only clear invite leftovers, which approving an application does.
  `fetchLandlordApplications`, `fetchApprovedApplicants` and the New Message applicant list
  include managed properties.
- **Notifications (manager):** a property's managers get the same alert as its landlord
  for a tenant's new maintenance request, a move-in date change request, a rejected lease
  and a new application. `notifyPropertyManagers` (`lib/supabase.ts`) finds them with
  `get_property_manager_ids` (migration
  `20261217000200_property_managers_notifications.sql`), which only answers the
  property's owner, managers, tenants and applicants. Rent payments to verify already
  reached managers. The lease countersign alert stays landlord-only (see
  [known issues](known-issues.md)).
- **Messaging (manager):** a manager's chat with a tenant puts the manager in the
  conversation's landlord slot. A chat the tenant starts from their contact list does the
  same, so both end up in one thread. The New Message screen and Tenant Detail find the
  tenant's login with `resolveTenantLogin` (`lib/tenantLogin.ts`).
- **Grouped by property (managers only).** Tenants, Leases, Maintenance and Accounting
  show a section per property: its label, "Landlord: name" and a count
  (`lib/groupByProperty.ts`, `hooks/use-managed-properties.ts`,
  `components/property-group-header.tsx`). Accounting groups by property instead of by
  date, and shows the date on each row. Landlords keep their usual layouts.
- **Records a manager creates belong to the landlord.** Leases and transactions on a
  managed property are saved with the property owner as `user_id`
  (`resolvePropertyOwnerId`); maintenance requests with the owner as `landlord_id`;
  tenant invites with the owner as `landlord_id`. So they show up on the landlord's
  screens as usual.
- **Lease actions:** on a managed property's lease, a manager can send, edit, replace,
  delete, upload the signed copy and end it early, like the landlord (`lease-detail`,
  `leases`, and the Lease section on `tenant-detail`). The `send-lease` and
  `invite-tenant` functions accept the property's active manager.
- **Also for managers:** co-tenants, lease files, logging maintenance (only for
  properties they manage), and deleting units, rooms and tenants
  (`20261216000100_property_managers_phase2.sql`).
- **Notifications** (bell entry from the database, push from the app):

  | Type | Sent to | Opens |
  |---|---|---|
  | `manager_assigned` | The new manager | That property |
  | `manager_removed` | The removed manager | Properties |
  | `manager_added_property` | The landlord | That property |

- **Client code:** `lib/propertyManagers.ts`.

## Tenant dashboard
`(tabs)/tenant-dashboard.tsx`:
- **Home card:** property, room, and rent.
- **Banners** in the order above.
- **Quick actions:**
  - Maintenance request;
  - Track requests;
  - My documents (leases plus files the landlord shares);
  - Message landlord / manager;
  - **Pay rent** (full-width tile).
- **Co-tenants and invitations.**
- **Applicant mode:** someone with no active tenancy sees their application progress
  instead.

## AaraPartner (referrals)
- **App:** partners use `app/ara-partner/*` (`store/araPartnerStore.ts`) to submit landlord
  referrals and see earnings and payouts.
- **Admin:** handled in the separate web project (`../Aralink_web`).
- **Payouts:** the `generate-monthly-payouts` function runs at month end.
