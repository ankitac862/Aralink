# Data model

Everything lives in one Supabase project. Every `public` table has Row Level Security on.
The column lists below are the important ones, not every column.

## Read this first: identity traps

These have caused most of the "tenant not showing" and "wrong person" bugs:

1. **There are two kinds of tenant id.**
   - `auth.users.id` / `profiles.id` is the person's **login account**.
   - `tenants.id` is the landlord's **tenant record**. One person can have several, for
     example one per property.
2. **These columns hold the tenant *record* id (`tenants.id`):**
   - `tenant_property_links.tenant_id`
   - `leases.tenant_id`
   - `transactions.tenant_id`
   - `rent_payments.tenant_record_id`
   - `tenant_notices.tenant_record_id`
   - `tenant_documents.tenant_record_id`
3. **These columns hold the *login* id:**
   - `maintenance_requests.tenant_id`
   - `conversations.tenant_id`
   - `notifications.user_id`
   - `rent_payments.tenant_user_id`
   - `applications.user_id`
4. **`tenants.user_id` is unreliable.** In many rows it holds the *landlord's* id, the
   person who created the record. To find a tenant's login account, use `tenants.user_id`
   only when it isn't the property owner or a manager. Otherwise match
   `profiles.email = tenants.email`, case-insensitively. Server functions do this; see
   `publish_tenant_notice` and `_my_tenancies`. In the app, use `resolveTenantLogin`
   (`lib/tenantLogin.ts`).
5. **`tenant_property_links` id columns are `uuid` in the live database today.** Old
   migrations (for example `20260708…_uuid_text_casts`) treated them as `text` and cast
   both sides with `::text`. Those casts still work, so leave them in place. Check the
   live column type before assuming either way.
6. **`conversations.landlord_id` means "the other party"**, the landlord *or* the property
   manager. `manager_id` is unused.

## Tables

### People and access
| Table | What | Key columns |
|---|---|---|
| `profiles` | One row per login | `id` (= auth user), `email`, `full_name`, `user_type` (`landlord`, `tenant`, `manager`, `ara_partner`, `admin`), `has_set_password`, `account_status` |
| `property_collaborators` | Managers of a property (one active manager per property; the app enforces it) | `property_id`, `landlord_id` (the owner), `manager_id`, `status` (`active`, `removed`). Unique on (`property_id`, `manager_id`) |
| `push_tokens` | Expo push tokens per device | `user_id`, `token`, `platform` |
| `audit_log` | Change history | `entity_type`, `entity_id`, `action`, `old_values`, `new_values` |

### Properties
| Table | Key columns |
|---|---|
| `properties` | `user_id` (owner), `name`, `address1…`, `property_type` (`single_unit`, `multi_unit`, `commercial`, `parking`), `rent_amount`, `utilities`, `status`, `etransfer_email` (where tenants send rent) |
| `units` | `property_id`, `name`, `bedrooms`, `bathrooms`, `default_rent_price`, `rent_entire_unit`, `is_occupied` |
| `sub_units` (rooms) | `unit_id`, `name`, `rent_price`, `tenant_id`, `tenant_name` |

### Tenants and tenancies
| Table | Key columns |
|---|---|
| `tenants` | Tenant record: `first_name`, `last_name`, `email`, `phone`, `property_id`, `unit_id`, `rent_amount`, `start_date`, `end_date`, `status` (`active`, `inactive`), `user_id` (see trap 4) |
| `tenant_property_links` | **The source of truth for who lives where.** `tenant_id` (= `tenants.id`), `property_id`, `unit_id`, `sub_unit_id`, `status` (`active`, `pending_invite`, `inactive`, `removed`), `link_start_date` (move-in), `link_end_date`, `rent_amount`, `created_via` (`landlord_invite`, `lease_creation`, `application_approval`) |
| `co_tenants` | Other people on a tenancy |
| `tenant_invitations` | Account-activation invites for tenants: `token`, `email`, `status`, `expires_at`, `activated_at` |
| `invites` | Invite links to a property: `token_hash` (hashed with the `INVITE_TOKEN_PEPPER` secret), `tenant_email`, `status` (`pending`, `accepted`, `declined`, `expired`), `expires_at` |

### Applications and leases
| Table | Key columns |
|---|---|
| `applicants` | Landlord's applicant list: `status` (`invited`, `pending`, `applied`, `approved`, `rejected`), `invite_id`, `application_id` |
| `applications` | Submitted application: `user_id` (login), `property_id`, `unit_id`, `sub_unit_id`, `form_data`, `status` (`draft` → `submitted` → `under_review` → `approved` / `rejected` → `lease_ready` → `lease_sent` → `lease_signed` → `move_in_approved` → `completed`), `proposed_move_in_date`, `approved_move_in_date`, `move_in_status` |
| `co_applicants` | Extra applicants on an application |
| `leases` | `user_id` (landlord), `tenant_id` (= `tenants.id`), `property_id`, `unit_id`, `sub_unit_id`, `application_id`, `form_data` (all wizard answers: `baseRent`, `rentPaymentDay`, `paymentFrequency`…), `status` (see below), `effective_date`, `expiry_date`, `document_url`, `signed_pdf_url`, `termination_date` |
| `lease_documents` | File versions of a lease (`is_current`) |
| `lease_archives`, `archive_leases` | Write-once copies kept before a lease or its file is deleted or replaced |

**Lease statuses:**
- `draft` / `generated` / `uploaded`: not sent yet.
- `sent`: with the tenant. They sign outside the app and email it back.
- `signed`: tenant signed.
- `signed_pending_move_in`: the landlord uploaded the fully signed copy.
- `active`: on or after move-in; set by a cron job, see [features](features.md#applications--lease--move-in).
- `terminated`: ended.
- `rejected`: the tenant rejected it.

`utils/leaseStage.ts` turns these into the badge and the "what to do next" text.

### Money
| Table | Key columns |
|---|---|
| `transactions` | Landlord's ledger: `user_id` (owner), `type` (`income`, `expense`), `category` (`rent`, `garage`, `parking`, `utility`, `maintenance`, `other`), `status` (`paid`, `pending`, `overdue`), `amount`, `date`, `property_id`, `unit_id`, `subunit_id`, `tenant_id`, `lease_id` |
| `rent_payments` | Rent a tenant *reports*. `status`: `submitted` → `approved` / `rejected`. `method`: `etransfer`, `cash`, `cheque`, `other`, `card`. Approval creates one `transactions` row (`transaction_id`) |

### Maintenance and vendors
| Table | Key columns |
|---|---|
| `maintenance_requests` | `tenant_id` (login), `landlord_id`, `property_id`, `unit_id`, `sub_unit_id`, `category` (`plumbing`, `electrical`, `hvac`, `appliance`, `general`), `status` (`new`, `under_review`, `in_progress`, `waiting_vendor`, `resolved`, `cancelled`), `urgency` (required; the app always sends `low` because the field was removed from the forms), `attachments`, `assigned_vendor`, `activity`, `tenant_feedback`, `created_by_role` |
| `vendors` | Marketplace vendors (plus a built-in list in `constants/vendors.ts`) |

### Messaging and notifications
| Table | Key columns |
|---|---|
| `conversations` | `property_id`, `tenant_id` (login), `landlord_id` (landlord **or** manager), unread counters, `last_message*` |
| `messages` | `conversation_id`, `sender_id`, `text`, `attachment_url`, `is_read` |
| `notifications` | `user_id`, `type` (free text, e.g. `chat_message`, `maintenance`, `lease`, `rent_payment`, `tenant_notice`), `title`, `message`, `related_id`, `data` (jsonb with ids for deep links), `is_read`. Realtime is enabled |
| `tenant_notices` | Landlord notices: `property_id`, `tenant_record_id` (null = whole property), `severity` (`warning`, `critical`), `title`, `body`, `target_count`, `recipient_count`, `removed_at` |
| `tenant_notice_dismissals` | Which login hid which notice |
| `tenant_documents` | Files shared with tenants: `property_id`, `tenant_record_id` (null = whole property), `file_name`, `storage_path` (in the `tenant-documents` bucket), `mime_type`, `file_size`, `uploaded_by` |

### AaraPartner (referrals)
`ara_partners` (payout details), `referrals` (landlords a partner referred), `commission_rules`
and `payout_records`. The `generate-monthly-payouts` function creates the payout records at
month end.

### Archive tables
`archive_properties`, `archive_units`, `archive_sub_units`, `archive_tenants`,
`archive_property_collaborators` and `archive_leases` are write-once copies made by the
`archive_and_delete_*` functions before something is deleted. They have no update or
delete policies; query them in the SQL editor.

## Access rules (RLS) in practice

- **Owners** can read and write their own rows (`properties.user_id = auth.uid()` and the
  child tables through the property).
- **Managers** get access through `property_collaborators` (status `active`). Helpers:
  `_can_manage_property(property_id)` and `_can_review_rent_payment(property_id)`.
  - Assigning and listing (`20261216000000_property_managers.sql`):
    `assign_property_manager`, `remove_property_manager` (owner only),
    `create_property_for_landlord` (managers; wraps the base-schema
    `create_property_with_link`), `get_property_people`, `get_my_managed_properties`.
  - Phase 2 (`20261216000100_property_managers_phase2.sql`): managers can read and
    change `co_tenants` and `lease_documents` on properties they manage (the lease check
    goes through `_can_manage_lease_property(lease_id)`), and can only log maintenance
    requests for those properties.
  - Managers can't yet read `applications` or `applicants`. See
    [known issues](known-issues.md).
- **Tenants** mostly read through `SECURITY DEFINER` functions that work out their tenancy
  server-side, instead of having direct table access. Examples:
  - `get_my_notices`
  - `get_my_documents`
  - `get_my_rent_status`
  - `get_property_managers_for_tenant`
  - `submit_rent_payment`
- **Writes that need checks** go through RPCs:
  - `submit_rent_payment`, `review_rent_payment`
  - `publish_tenant_notice`, `remove_tenant_notice`, `dismiss_tenant_notice`
  - `add_tenant_document`, `remove_tenant_document`
  - `end_lease_early`, `cancel_lease_early_end`
  - `archive_and_delete_property` (owner only), `archive_and_delete_unit`,
    `archive_and_delete_subunit`, `archive_and_delete_tenant` (owner or manager of the
    property; `p_deleted_by` must be the caller; signed-out callers are refused). The last
    three are checked wrappers around `_archive_and_delete_*_impl`, which app users can't
    call. Don't `create or replace` the public names with an old body: that would remove
    the check again.
  - `check_entity_has_tenant`, `mark_conversation_read`
  - `get_landlord_maintenance_stats`
- **Message read receipts:** recipients can't update messages they didn't send. Use
  `mark_conversation_read`.

## Scheduled jobs (pg_cron)

| Job | What it does |
|---|---|
| Activate due tenancies (`20261214000000`) | Hourly at :05. On or after `link_start_date` (Toronto date): activates the pending tenant record and link, closes the tenant's other active tenancies, and moves the lease from `signed_pending_move_in` to `active`. The landlord's "Activate Lease" button still works for early move-ins |
| End leases early (`end-due-leases`, `20261215000100`) | Hourly at :10: ends leases whose chosen early-end date has arrived |
| Monthly payouts (`20260513000001`) | 11:59 PM UTC on the last day of the month: calls `generate-monthly-payouts` |

## Storage buckets

| Bucket | Public | Used for |
|---|---|---|
| `lease-documents` | yes | Generated and signed lease PDFs |
| `lease-archives` | yes | Archived copies of signed leases |
| `templates` | yes | Blank lease template(s) |
| `application-documents` | no | Files attached to applications |
| `maintenance-attachments` | no | Maintenance photos |
| `tenant-documents` | no | Files landlords share with tenants. Stored at `<property_id>/<random>/<name>`; limit 10 MB. Tenants can read a file only while they rent there; files open through 1-hour signed links |
| `avatars`, `tenant-photos`, `property-images`, `unit-photos` | yes | Images |
