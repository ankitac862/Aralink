# Property Managers (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Managers see and work Tenants, Leases, Maintenance and Accounting for their
managed properties, grouped by property. Landlords are unaffected. The unprotected delete
functions get a permission check.

**Architecture:**
- **Reads:** "owned plus managed" (the managed list comes from `property_collaborators`).
- **Writes:** records go under the property owner.
- **Grouping:** a pure grouping helper plus one header component. Each screen branches on
  `user.role === 'manager'`.
- **Server:** one migration (policies, plus delete wrappers that use rename-and-wrap)
  and two edge function patches.

**Tech Stack:** Expo SDK 54 / React Native, Supabase (Postgres RLS, RPC, Edge Functions on
Deno), TypeScript. SQL is tested in PGlite in the scratchpad.

**Spec:** `docs/superpowers/specs/2026-12-16-property-managers-phase2-design.md`

## Global Constraints
- **Database:** the user runs DDL; Claude only runs read-only checks.
- **Edge functions:** deployed from the live source.
- **Landlord results and layouts don't change.** Every new branch is manager-only, or
  returns the same result for a landlord.
- **UI:**
  - monochrome palette;
  - 44pt touch targets;
  - accessibility labels;
  - no components defined inside render.
- **Process:** no commits.
- **Verification:** tsc stays at the 257 baseline; eslint shows no new problems.

---

### Task 1: Migration + PGlite tests
**Files:** `supabase/migrations/20261216000100_property_managers_phase2.sql`, plus
scratchpad `pgtest/stub-pm2.sql` and `test-pm2.mjs`.
- [x] Write the stub (tables, the live `_can_manage_property`, and stand-ins for the three
      originals that record their calls).
- [x] Write the tests and see them fail.
- [x] Write the migration and see the tests pass.

### Task 2: Data layer
**Files:** `lib/supabase.ts`, `services/maintenanceService.ts`.
- **Produces:**
  - `fetchManagedPropertyIds(userId)`, already from phase 1;
  - `resolvePropertyOwnerId(propertyId, fallbackUserId): Promise<string>`.
- [x] Make `fetchLeases`, `fetchTransactions` and `getTransactionAggregates` load owned
      plus managed rows.
- [x] Make `createLease` and `createTransaction` resolve the owner.
- [x] Maintenance: fetch for managers, create with the owner as `landlord_id`.

### Task 3: Grouping building blocks
**Files:** `lib/groupByProperty.ts`, `hooks/use-managed-properties.ts`,
`components/property-group-header.tsx`.
- **Produces:**
  - `groupByProperty<T>(items: T[], getPropertyId: (t: T) => string | null | undefined, labelOf: (id: string) => string): { propertyId: string | null; label: string; items: T[] }[]`
  - `useManagedProperties(enabled: boolean): { byId: Record<string, { label: string; landlordName: string | null }> }`
  - `<PropertyGroupHeader title subtitle? count />`
- [x] Write a node test for `groupByProperty`, then implement it.

### Task 4: Screens
**Files:** `app/tenants.tsx`, `app/leases.tsx`, `app/landlord-maintenance-overview.tsx`,
`app/accounting.tsx`, `app/lease-detail.tsx`.
- [x] Split each list's card into a render function. Managers render groups; landlords
      keep the current flat or date-grouped list.
- [x] Pass the real role to `fetchRequests` in the maintenance overview.
- [x] In `lease-detail`, `canManage = owner || (manager && the property is in the store)`.

### Task 5: Edge functions
- [x] `send-lease`: ownership check accepts the owner or the active manager.
- [x] `invite-tenant`:
  - accepts the owner or the active manager;
  - records use the owner as `landlord_id`;
  - the profile upsert runs for the owner only.
- [x] Deploy both from the live source and update the local copies to match.

### Task 6: Docs and final checks
- [x] Update `features.md`, `data-model.md` and `known-issues.md`.
- [x] Final checks: tsc, eslint, the link checker and PGlite.
