# Property Managers (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- A landlord can assign, change or remove one property manager per property, by name and email.
- A manager can add a property for a registered landlord.
- Managers see the properties they manage: in Properties, in Property Detail, and on their
  Profile as "property — landlord".

**Architecture:**
- **Server:** one migration adds five SECURITY DEFINER functions on top of the existing
  `property_collaborators` table and the live `create_property_with_link`.
- **Client:**
  - one module, `lib/propertyManagers.ts`, wraps the functions;
  - one card component sits on Property Detail;
  - Add Property and Profile get manager-only sections.
- **Loading data:** `fetchProperties` and `fetchTenants` add the properties a manager
  manages. For landlords that extra query returns nothing, so landlord results don't change.

**Tech Stack:** Expo SDK 54 / React Native / expo-router, Supabase (Postgres, RLS, RPC),
TypeScript. There's no test runner: SQL is tested in PGlite in the scratchpad.

**Spec:** `docs/superpowers/specs/2026-12-16-property-managers-design.md`

## Global Constraints

- **Database changes:** ship as a migration file. The user runs DDL; Claude only runs
  read-only SELECTs and rolled-back checks.
- **Without the migration nothing may break.** The new card and Profile list hide themselves
  on PGRST202, PGRST204, PGRST205, 42P01, 42703 or 42883. Add Property shows a friendly error.
- **Landlord screens behave exactly as before.** Every new UI piece is manager-only or
  owner-only.
- **UI:**
  - monochrome (#111315/#FFFFFF text, #1A1B1E/#FFFFFF cards, #26282C/#E5E5E7 borders);
  - MaterialCommunityIcons;
  - 44pt touch targets and accessibility labels;
  - no components defined inside render.
- **Process:** no commits. Tell the user to press `r` in Metro.
- **Verification:**
  - `npx tsc --noEmit -p .` stays at the 257-error baseline;
  - `npx eslint <touched files>` shows no new problems.

---

### Task 1: Migration `supabase/migrations/20261216000000_property_managers.sql`

**Produces (SQL):**
- `_norm_name(text) returns text` (immutable)
- `_find_account(p_email text, p_type text) returns table(id uuid, full_name text, email text)`:
  internal; execute revoked from `authenticated`.
- `assign_property_manager(p_property_id uuid, p_manager_name text, p_manager_email text) returns jsonb`
  → `{manager_id, manager_name, previous_manager_ids, changed}`
- `remove_property_manager(p_property_id uuid) returns uuid[]`
- `create_property_for_landlord(p_landlord_name text, p_landlord_email text, p_property jsonb) returns jsonb`
  → `{property_id, was_existing, landlord_id}`
  - keys in `p_property`: `address1, address2, city, state, zip_code, country,
    property_type, rent_complete_property, description, photos (text[]), parking_included,
    rent_amount, utilities`
- `get_property_people(p_property_id uuid) returns jsonb`
  → `{is_owner, landlord:{id,name,email}, manager:{id,name,email}|null}`
- `get_my_managed_properties() returns table(property_id uuid, label text, area text, landlord_id uuid, landlord_name text, landlord_email text, since timestamptz)`
- **Errors:** `not signed in`, `not allowed`, `manager not found`, `landlord not found`,
  `name does not match`, `already managed`, `address required`, `property not found`.
- **Notification types:** `manager_assigned`, `manager_removed`, `manager_added_property`.

- [x] Extend the PGlite stub (scratchpad `pgtest/stub-pm.sql`):
  - `profiles.user_type`;
  - the full `properties` columns;
  - `units`;
  - `property_collaborators` with its unique key;
  - `archive_property_collaborators`;
  - the verbatim live `create_property_with_link`.
- [x] Write `pgtest/test-pm.mjs` covering every case in the spec's Testing section. Run it
      first to confirm it fails (the functions don't exist yet).
- [x] Write the migration. It refuses to run unless `create_property_with_link` exists, and
      it is safe to run twice.
- [x] Run `node test-pm.mjs <migration>`. Everything passes.

### Task 2: Client module `lib/propertyManagers.ts` + data loading

**Produces (TS):**
```ts
export interface PersonRef { id: string; name: string | null; email: string | null }
export interface PropertyPeople { isOwner: boolean; landlord: PersonRef | null; manager: PersonRef | null }
export interface ManagedProperty { propertyId: string; label: string; area: string | null; landlordId: string; landlordName: string | null; landlordEmail: string | null; since: string }
export function isManagersNotSetUp(error: unknown): boolean
export function fetchPropertyPeople(propertyId: string): Promise<{ people: PropertyPeople | null; notSetUp: boolean }>
export function assignPropertyManager(propertyId: string, name: string, email: string): Promise<{ manager?: PersonRef; error?: string }>
export function removePropertyManager(propertyId: string): Promise<{ error?: string }>
export function createPropertyForLandlord(input: { landlordName: string; landlordEmail: string; property: Record<string, unknown> }): Promise<{ propertyId?: string; wasExisting?: boolean; error?: string }>
export function fetchMyManagedProperties(): Promise<{ properties: ManagedProperty[]; notSetUp: boolean }>
```
- **Pushes** (fire-and-forget, after each call succeeds), all through
  `triggerPushNotification`:
  - the new manager (`manager_assigned`);
  - the replaced or removed manager (`manager_removed`);
  - the landlord (`manager_added_property`).
- **`lib/supabase.ts`:** add `fetchManagedPropertyIds(userId)`, which reads
  `property_collaborators` where `manager_id = userId` and `status = 'active'`.
  - `fetchProperties` merges those properties into its result.
  - `fetchTenants` merges those ids into `propertyIds`.
  - Nothing else changes.

- [x] Write the module and the two data-loading edits.
- [x] Run tsc and eslint on the touched files.

### Task 3: `components/property-people-card.tsx` + Property Detail

- Props: `{ propertyId: string; style?: ViewStyle }`.
- Loads `fetchPropertyPeople` on focus. Renders nothing while loading, when not set up, or
  on error.
- **Owner:** "Property manager" card.
  - Empty state: **Assign manager**.
  - With a manager: name and email, plus **Change** and **Remove** (Remove asks for
    confirmation).
  - The sheet is a `Modal` with Name and Email fields, an inline error and **Assign**
    (shows a spinner while saving).
- **Manager:** "Landlord" card with name and email, plus "You manage this property".
- **`app/property-detail.tsx`:**
  - render the card after `DocumentsCard`;
  - hide the delete-property button when `user?.role === 'manager'`.

- [x] Build the card and wire it in.
- [x] Run tsc and eslint.

### Task 4: Add Property for managers

- **`app/add-property.tsx`:** when `user?.role === 'manager'`:
  - replace the optional "Landlord Name" field with required **Landlord name** and
    **Landlord email** fields (validated: name present, email format);
  - skip the client duplicate check;
  - upload photos as before, then call `createPropertyForLandlord`;
  - on success, `loadFromSupabase(user.id, true)` and open the property. If the property
    already existed, the alert says it was linked rather than added.
  - The landlord path is unchanged.

- [x] Implement it.
- [x] Run tsc and eslint.

### Task 5: Profile list, routing, icons, docs

- **`app/profile.tsx`:** for managers only, a "Properties I manage" section from
  `fetchMyManagedProperties`.
  - Each row is `label` with `landlord name · address`, and tapping it opens
    `/property-detail?id=`.
  - The empty state reads "No properties yet".
- **`utils/notificationRouting.ts`:**
  - `manager_assigned` and `manager_added_property` open `/property-detail?id=` (or
    `/properties` when there's no id);
  - `manager_removed` opens `/properties`.
- **`hooks/usePushNotifications.ts`:** the same three types.
- **`utils/activityIcon.ts`:**
  - `manager_assigned`: `account-tie-outline`
  - `manager_added_property`: `home-plus-outline`
  - `manager_removed`: `account-remove-outline`
- **Docs:**
  - `docs/features.md`: a new "Property managers" section;
  - `docs/data-model.md`: the functions;
  - `docs/known-issues.md`: what phases 2 and 3 still cover.

- [x] Implement it.
- [x] Final checks: tsc at 257, eslint, the link checker, and the PGlite suite again.
