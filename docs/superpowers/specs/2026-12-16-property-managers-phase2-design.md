# Property managers, phase 2 — design

Status: approved 2026-12-16. Builds on
[phase 1](2026-12-16-property-managers-design.md), but doesn't need its migration.

## Goal
A property manager can run the day-to-day of the properties they manage: Tenants, Leases,
Maintenance and Accounting, grouped by property. Landlords' screens and data don't change.

## Decisions (from the user)
- **Layout:** grouped by property, for managers only. Each section header shows the
  property, its landlord and a count. Landlords keep today's layout.
- **Ownership of new records:** anything a manager creates on a managed property is saved
  under the landlord's account:
  - leases and transactions: `user_id` is the property owner;
  - maintenance requests: `landlord_id` is the owner;
  - invites: `landlord_id` is the owner.

  That way the landlord's existing screens show them unchanged.
- **Permissions:** managers can do everything a landlord does except delete the property
  or change its manager (unchanged from phase 1).
- **Security fix, for everyone:** the unit, room and tenant delete functions only run for
  the property's owner or manager, and signed-out callers are blocked.

## Data: `supabase/migrations/20261216000100_property_managers_phase2.sql`
The migration can be run more than once and doesn't depend on phase 1.

| Change | Detail |
|---|---|
| `co_tenants` | New select, insert, update and delete policies, allowed when `_can_manage_property(property_id)`. |
| `lease_documents` | New select, update and delete policies for managers: allowed when the lease's property passes `_can_manage_property`. The lookup goes through a new definer helper, `_can_manage_lease_property(lease_id)`, because the existing `_can_manage_lease` can't be called by app users. |
| `maintenance_requests.manager_insert` | Tightened: also requires `_can_manage_property(property_id)`. Today a manager can insert a request for any property. |
| `archive_and_delete_unit`, `archive_and_delete_subunit`, `archive_and_delete_tenant` | Each existing function is renamed to `_archive_and_delete_*_impl`; the body is unchanged. The old name becomes a wrapper that checks `auth.uid() = p_deleted_by` and that the caller can manage the property, then calls the original. The originals can't be called by app users. |

**Wrapper checks:**
- **Unit:** checks `units.property_id`.
- **Room:** goes through `sub_units.unit_id` to `units.property_id`.
- **Tenant:** passes if any active or historical link's property, or `tenants.property_id`,
  can be managed by the caller. The record's creator (`tenants.user_id = auth.uid()`) can
  also delete it, but only when none of its properties exist any more. That way a tenant
  whose own login is in `user_id` can't delete themselves.
- **Missing row:** nothing to delete, so the wrapper returns without error, as the
  original does.

## App
- **`lib/supabase.ts`:**
  - **Reads:** `fetchLeases`, `fetchTransactions` and `getTransactionAggregates` add rows
    whose `property_id` is one the user manages, without duplicates.
  - **Writes:** `createLease` and `createTransaction` set `user_id` to the property owner
    when the caller isn't the owner.
  - For landlords, both changes leave results the same.
- **`services/maintenanceService.ts`:**
  - **Loading:** managers get the rows where they are `landlord_id`, plus rows for their
    managed properties.
  - **Creating:** when a manager creates a request, `landlord_id` is the property owner.
  - **`landlord-maintenance-overview`:** passes the real role.
- **Grouping:**
  - `lib/groupByProperty.ts` (pure): sections ordered by property label, then "Other".
  - `hooks/use-managed-properties.ts`: property label and landlord name per managed
    property, from phase 1's `get_my_managed_properties`. If that function is missing it
    falls back to the property store's address.
  - `components/property-group-header.tsx`: the section header.
- **Screens:**
  - **`tenants`, `leases`, `landlord-maintenance-overview`:** grouped when
    `user.role === 'manager'`. Search and filters still apply first.
  - **`accounting`:** for managers the list is grouped by property, with dates shown on
    each row, instead of by date.
  - **`lease-detail`:** `isOwner` becomes "owner, or manager of the lease's property".
- **Edge functions** (deployed from the live code, with only these changes):
  - **`send-lease`:** accepts the lease's `user_id`, the property owner, or its active
    manager.
  - **`invite-tenant`:**
    - accepts the owner or the active manager;
    - `applicants.landlord_id`, `invites.landlord_id` and the notification's
      `landlordId` use the owner;
    - the step that sets the caller's profile to `user_type: 'landlord'` now only runs
      for the owner, so a manager's account isn't turned into a landlord's.

## Not in phase 2 (phase 3)
- Dashboard numbers.
- Applications and applicants for managers.
- Copying managers on landlord notifications, such as new maintenance requests. Rent
  payments to review already reach managers.

## Testing
- **PGlite:**
  - the migration runs twice;
  - co-tenant and lease-file access for owner, manager and stranger;
  - the tightened maintenance insert;
  - delete wrappers for owner, manager, stranger, signed-out and a mismatched
    `p_deleted_by`;
  - the original functions can't be called directly.
- **`groupByProperty`:** compiled and run with node.
- **Type-check and lint:** tsc stays at 257 errors; lint shows no new problems.
- **Live:**
  - after the migration, read-only checks in rolled-back transactions;
  - after deploying the edge functions, confirm the new versions are live.
