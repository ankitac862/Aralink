# Property managers — design

Status: phase 1 approved 2026-12-16. Phases 2 and 3 get their own specs later.

## Goal
Each property can have its own property manager. Managers work on the properties they
manage much as a landlord does. Landlords' own screens don't change.

## Decisions (from the user)
- **Assigning a manager:**
  - only the landlord does it, from Property Detail; they can change or remove the manager
    later;
  - **each property has at most one manager.**
- **Who can be assigned:** the email must belong to an existing Aaralink **Property Manager**
  account, and the name must match that account. If not, the assignment is refused with a
  message, and nothing is saved.
- **A manager can add a property for a landlord:**
  - the landlord must already have an Aaralink landlord account, with the same name and email
    check;
  - the property is linked **right away**;
  - the landlord gets a bell notification and a push, and can remove the manager.
- **Permissions:** a manager can do everything a landlord does on the properties they manage,
  **except** delete the property or change or remove its manager.
- **Grouped by property** (Tenants, Leases, Maintenance, Accounting): for managers only, in
  phase 2. Landlord screens stay as they are.

## Phases
1. **Assign and link:** this spec.
2. **Manager versions of Tenants, Leases, Maintenance and Accounting,** grouped by property.
   This phase also adds the missing access rules: co-tenants, lease files, and deleting a
   unit, room or tenant.
3. **Dashboard numbers, applications and applicants** for managers.

## What already exists (live database)
- `property_collaborators`: `property_id`, `landlord_id`, `manager_id`, `status` (`active` or
  `removed`), unique on (`property_id`, `manager_id`).
- Managers already have access rules on: `properties` (update), `units` and `sub_units`
  (insert, update, delete), `leases` (select), `maintenance_requests` (select, update) and
  `transactions` (select, insert, update). They also pass the `_can_manage_property` check,
  which notices, documents and rent payments use.
- `create_property_with_link(...)`:
  - creates a property for a registered landlord, together with its "Main Unit";
  - links the manager;
  - if the landlord already has that address and type, it links to the existing property
    instead of creating a second one.
- `archive_property_collaborators`: a write-once archive of removed links.
- No screen calls any of these yet.
- `properties` and `profiles` can be read by any signed-in user. The new functions don't
  expose anything beyond that.

## Data: `supabase/migrations/20261216000000_property_managers.sql`
The migration can be run more than once. It refuses to run if `create_property_with_link`
is missing.

### Helpers
- `_norm_name(text)`: lower case, trimmed, with repeated spaces collapsed.
- `_find_account(email, user_type)`: the `profiles` row whose email matches
  (case-insensitive, falling back to `auth.users.email`) and whose `user_type` matches.
- **Name check:**
  - passes when the account has no name, or when the normalized names are equal;
  - otherwise the function raises `name does not match`.

Both helpers are internal: signed-in users can't call them directly.

### Functions (signed-in users only)
| Function | Who | What |
|---|---|---|
| `assign_property_manager(p_property_id, p_manager_name, p_manager_email)` → jsonb `{manager_id, manager_name, previous_manager_ids, changed}` | Property owner | Finds the manager account. Archives and deletes any other active link, then upserts the link. Sets `properties.property_manager_name`. Notifies the new manager (`manager_assigned`) and the replaced manager (`manager_removed`). Assigning the same manager again changes nothing and sends no notification. |
| `remove_property_manager(p_property_id)` → uuid[] (the removed managers; empty when none) | Property owner | Archives and deletes the active links, clears `property_manager_name`, notifies the manager (`manager_removed`). |
| `create_property_for_landlord(p_landlord_name, p_landlord_email, p_property jsonb)` → jsonb `{property_id, was_existing, landlord_id}` | Profile with `user_type = 'manager'` | Finds the landlord account. Refuses if that address already exists for the landlord with a different active manager. Calls `create_property_with_link`. Notifies the landlord (`manager_added_property`). |
| `get_property_people(p_property_id)` → jsonb `{is_owner, landlord:{id,name,email}, manager:{id,name,email} \| null}` | Owner or active manager | Feeds the Property Detail card. |
| `get_my_managed_properties()` → table (`property_id`, `label`, `area` ("City, Province"), `landlord_id`, `landlord_name`, `landlord_email`, `since`) | Anyone (returns only their own links) | Feeds the manager's Profile list. |

### Errors (shown as friendly text in the app)
| Error | Message the user sees |
|---|---|
| `not allowed` | Only the landlord can change the manager. |
| `manager not found` | No property manager account with that email. Ask them to sign up as a Property Manager first. |
| `landlord not found` | No landlord account with that email. Ask them to sign up as a Landlord first. |
| `name does not match` | That name doesn't match the account for this email. |
| `already managed` | This property already has a different manager. |
| `address required` | Please enter the street address. |

### Notifications
| `type` | Title | Message | `data` |
|---|---|---|---|
| `manager_assigned` | New property to manage | `<label> · from <landlord>` | `{propertyId}` |
| `manager_removed` | Removed as property manager | `<label>` | `{}` |
| `manager_added_property` | Property added by your manager | `<manager> added <label>`, or "linked" if the property already existed | `{propertyId}` |

The app sends the matching device push using the ids each function returns.

## App
- **`lib/propertyManagers.ts`** (new): the five functions plus `friendlyError` and
  `isNotSetUp`. Push is fire-and-forget.
- **`lib/supabase.ts`:** `fetchProperties` and `fetchTenants` also include properties where
  the user is an active manager (from `property_collaborators`, which managers can already
  read). For a landlord that extra query returns nothing, so their results don't change.
- **`components/property-people-card.tsx`** (new), on Property Detail after the Documents
  card:
  - **Owner:** a "Property manager" card.
    - With no manager: "No manager assigned" and **Assign manager**.
    - With a manager: their name and email, plus **Change** and **Remove** (Remove asks for
      confirmation).
    - Assign and Change open a sheet with Name and Email fields, an error line, and an
      **Assign** button.
  - **Manager:** a read-only "Landlord" card with the landlord's name and email and the line
    "You manage this property".
  - Hidden while loading, or if the migration isn't applied.
- **`app/property-detail.tsx`:** renders the card; hides the delete-property button for managers.
- **`app/add-property.tsx`:**
  - For managers, the optional "Landlord Name" field becomes required **Landlord name** and
    **Landlord email** fields.
  - Saving calls `create_property_for_landlord`, which also creates the Main Unit server-side,
    then reloads the store and opens the property.
  - The duplicate-address check runs on the server for managers.
- **`app/profile.tsx`:** managers get a "Properties I manage" list showing
  `<label> — <landlord name>`. Tapping a row opens the property.
- **Routing:**
  - in `utils/notificationRouting.ts` and `hooks/usePushNotifications.ts`,
    `manager_assigned` and `manager_added_property` open Property Detail, and
    `manager_removed` opens Properties;
  - `utils/activityIcon.ts` gets monochrome icons for the three types.

## Not in phase 1
- The Tenants, Leases, Maintenance and Accounting screens, and dashboard numbers, for managers
  (phases 2 and 3).
- Inviting people who have no account yet.
- A manager removing themselves.

## Testing
- **PGlite:** the migration runs twice; then:
  - assign (found, wrong name, not a manager, not the owner, replace, same manager again);
  - remove;
  - create for a landlord (new, existing address, already managed by someone else, caller not
    a manager, landlord not found);
  - `get_property_people` for the owner, the manager and a stranger;
  - `get_my_managed_properties`;
  - notifications and grants.
- **tsc:** stays at the 257 baseline. Lint shows no new problems.
- **Live:** after the user runs the migration, read-only checks in rolled-back transactions.
