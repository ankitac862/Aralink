# Rent-due banner & landlord notices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- Tenants see a rent-due / overdue / awaiting-approval banner on their home screen.
- Landlords and managers can publish Warning or Critical notices. A notice goes to one
  tenant or to everyone at a property, and shows until the tenant hides it.

**Architecture:**
- **Server:** one migration adds `tenant_notices` and `tenant_notice_dismissals`
  (read-only RLS for owners and managers) plus five SECURITY DEFINER RPCs. Every write and
  every tenant read goes through those RPCs.
- **Client:** the rent banner state is computed by a pure TS function from rows returned by
  `get_my_rent_status()`. Notices are shown and managed by four small components wired
  into three existing screens.

**Tech Stack:** Expo SDK 54 / React Native, expo-router, Supabase (Postgres RLS + RPC),
TypeScript. No test runner in the repo: the pure logic is compiled with `tsc` and run
with `node` in the scratchpad.

**Spec:** `docs/superpowers/specs/2026-12-15-tenant-notices-design.md`

## Global Constraints

**Process (user's standing rules):**
- The user runs production DDL. Ship the migration as a file and only use read-only
  `SELECT` against the database.
- No git commits. The user commits.
- Don't break existing features. Every new UI piece hides itself when the migration hasn't
  been applied. Missing-migration codes: `PGRST202, PGRST204, PGRST205, 42P01, 42703, 42883`.
- When done, tell the user to press `r` in Metro. Don't drive the simulator.

**UI:**
- Minimal colour and monochrome icons (MaterialCommunityIcons).
- Severity is never shown by colour alone: icon and text label too.
- Touch targets ≥ 44pt. Every button has an `accessibilityLabel`.

**Data facts:**
- `tenant_property_links.tenant_id` = `tenants.id`.
- `tenants.user_id` is unreliable: it often holds the landlord's id.
- `leases.tenant_id` and `transactions.tenant_id` = `tenants.id`.
- Rent day = `leases.form_data.rentPaymentDay` (default 1). Rent = `leases.form_data.baseRent`.

**Timing rules (from the spec):**
- The rent banner shows from 5 days before the due date.
- Payments up to 14 days before a due date count toward it.
- Title is 1–80 characters, message 1–1000.

## File structure

| File | Responsibility |
|---|---|
| `supabase/migrations/20261215000400_tenant_notices.sql` (new) | Tables, RLS, RPCs |
| `lib/rentStatus.ts` (new) | Pure: lease + payments + today → banner state |
| `lib/tenantNotices.ts` (new) | RPC/table calls, push fan-out, friendly errors |
| `components/rent-due-banner.tsx` (new) | Tenant rent strip |
| `components/tenant-notice-banner.tsx` (new) | Tenant Warning/Critical banner with X |
| `components/notice-compose-sheet.tsx` (new) | Landlord compose modal |
| `components/posted-notices.tsx` (new) | Landlord posted list + `PropertyNoticesCard` |
| `app/(tabs)/tenant-dashboard.tsx` | Load + render banners |
| `app/tenant-detail.tsx` | "Notice" hero button, sheet, posted list |
| `app/property-detail.tsx` | `PropertyNoticesCard` |
| `utils/notificationRouting.ts` | tenant `tenant_notice` → tenant home |

---

### Task 1: Rent status logic (TDD)

**Files:**
- Create: `lib/rentStatus.ts`
- Test: `/private/tmp/claude-501/s/781660444145/scratchpad/rentstatus/test.js` (outside the repo)

**Interfaces:**
- Produces:
  - `computeRentStatus(input: RentStatusInput | null, today: string): RentDue`
  - types `RentStatusInput`, `RentStatusPayment`, `RentDue`, `RentDueState`

- [ ] **Step 1: Write the test**

<!-- file: SCRATCH/rentstatus/test.js -->
```js
// Usage: node test.js <path to compiled rentStatus.js>
const assert = require('assert');
const { computeRentStatus } = require(process.argv[2]);

const pay = (amount, date, kind = 'confirmed') => ({ amount, date, kind });
const lease = (over = {}) => ({ rent: 1500, payDay: 1, startDate: '2026-01-01', endDate: null, payments: [], ...over });
const ghost = { rent: 1700, payDay: 1, startDate: '2027-01-01', endDate: null, payments: [pay(1700, '2026-12-15')] };

const cases = [
  ['no lease', null, '2026-12-27', { state: 'none' }],
  ['upcoming 5 days out', lease(), '2026-12-27', { state: 'upcoming', dueDate: '2027-01-01', daysUntil: 5, left: 1500 }],
  ['6 days out still tracks previous rent (paid)', lease({ payments: [pay(1500, '2026-12-01')] }), '2026-12-26', { state: 'paid', dueDate: '2026-12-01' }],
  ['due today', lease(), '2027-01-01', { state: 'due_today', daysUntil: 0, left: 1500 }],
  ['overdue', lease(), '2027-01-03', { state: 'overdue', daysUntil: -2, left: 1500 }],
  ['partial payment', lease({ payments: [pay(500, '2027-01-02')] }), '2027-01-03', { state: 'overdue', left: 1000 }],
  ['reported, awaiting approval', lease({ payments: [pay(1500, '2027-01-02', 'awaiting')] }), '2027-01-03', { state: 'reported', awaiting: 1500, left: 0 }],
  ['approved', lease({ payments: [pay(1500, '2027-01-02')] }), '2027-01-03', { state: 'paid', left: 0 }],
  ['landlord-recorded cash 3 days early', lease({ payments: [pay(1500, '2026-12-29')] }), '2026-12-30', { state: 'paid' }],
  ['paid 10 days early', lease({ payments: [pay(1500, '2026-12-22')] }), '2027-01-02', { state: 'paid' }],
  ['paid 20 days early counts toward the previous rent', lease({ payments: [pay(1500, '2026-12-12')] }), '2027-01-02', { state: 'overdue', left: 1500 }],
  ['Ghost: lease starts in >5 days', ghost, '2026-12-15', { state: 'none' }],
  ['Ghost: paid before the lease starts', ghost, '2026-12-28', { state: 'paid', dueDate: '2027-01-01' }],
  ['Ghost: after move-in', ghost, '2027-01-05', { state: 'paid', dueDate: '2027-01-01' }],
  ['lease ended', lease({ endDate: '2026-11-30' }), '2026-12-03', { state: 'none' }],
  ['rent day 31 in a 30-day month', lease({ payDay: 31, startDate: '2026-01-31' }), '2026-11-28', { state: 'upcoming', dueDate: '2026-11-30', daysUntil: 2 }],
  ['mid-month start, first rent >5 days away', lease({ startDate: '2027-01-15' }), '2027-01-20', { state: 'none' }],
  ['mid-month start, first rent next month', lease({ startDate: '2027-01-15' }), '2027-01-28', { state: 'upcoming', dueDate: '2027-02-01' }],
  ['future-dated payment ignored', lease({ payments: [pay(1500, '2027-01-09')] }), '2027-01-03', { state: 'overdue' }],
  ['cents and string amounts', lease({ rent: 1500.5, payments: [pay('1500.50', '2027-01-01')] }), '2027-01-02', { state: 'paid' }],
  ['zero rent', lease({ rent: 0 }), '2027-01-03', { state: 'none' }],
];

let failed = 0;
for (const [name, input, today, expected] of cases) {
  const got = computeRentStatus(input, today);
  try {
    for (const [k, v] of Object.entries(expected)) assert.deepStrictEqual(got[k], v, `${k}: got ${JSON.stringify(got[k])}`);
    console.log('PASS', name);
  } catch (e) {
    failed++;
    console.log('FAIL', name, '-', e.message, JSON.stringify(got));
  }
}
console.log(failed ? `${failed} failed` : `all ${cases.length} passed`);
process.exit(failed ? 1 : 0);
```

- [ ] **Step 2: Run it, expect failure** (module missing)

Run: `S=/private/tmp/claude-501/s/781660444145/scratchpad/rentstatus && node $S/test.js $S/rentStatus.js`
Expected: `Error: Cannot find module`

- [ ] **Step 3: Implement**

<!-- file: lib/rentStatus.ts -->
```ts
/**
 * Rent-due banner state for the tenant home screen. Pure: no I/O, no clock.
 * Rules: docs/superpowers/specs/2026-12-15-tenant-notices-design.md → "Rent status rules".
 *
 * - Due dates are the lease's rent day each month, from the first one on/after the lease start.
 * - The tracked due date is the latest one on or before today + SHOW_DAYS_BEFORE.
 * - Payments dated from EARLY_PAYMENT_DAYS before it up to today count toward it; for the
 *   lease's first rent, anything paid before it counts too (paid before moving in).
 */

export type RentDueState = 'none' | 'paid' | 'reported' | 'upcoming' | 'due_today' | 'overdue';

export interface RentStatusPayment {
  amount: number;
  /** YYYY-MM-DD */
  date: string;
  /** confirmed = approved report or rent the landlord recorded; awaiting = reported, not yet approved */
  kind: 'confirmed' | 'awaiting';
}

export interface RentStatusInput {
  rent: number;
  /** Day of the month rent is due (1–31; clamped to the month's length). */
  payDay: number;
  startDate: string | null;
  endDate: string | null;
  payments: RentStatusPayment[];
}

export interface RentDue {
  state: RentDueState;
  /** The rent date being tracked (YYYY-MM-DD); null when state is 'none'. */
  dueDate: string | null;
  rent: number;
  /** Still unpaid after confirmed and awaiting payments. */
  left: number;
  /** Reported by the tenant, waiting for the landlord. */
  awaiting: number;
  /** Days from today to dueDate (negative once overdue). */
  daysUntil: number;
}

/** The banner appears this many days before the due date. */
export const SHOW_DAYS_BEFORE = 5;
/** Payments up to this many days before a due date count toward it. */
export const EARLY_PAYMENT_DAYS = 14;

const DAY_MS = 86400000;
const pad = (n: number) => String(n).padStart(2, '0');
const toUTC = (ymd: string) => {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUTC = (ms: number) => {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};
const addDays = (ymd: string, n: number) => fromUTC(toUTC(ymd) + n * DAY_MS);
const daysBetween = (from: string, to: string) => Math.round((toUTC(to) - toUTC(from)) / DAY_MS);
/** The rent date in a month; month0 may be out of range (it rolls over the year). */
const dueInMonth = (year: number, month0: number, payDay: number) => {
  const first = new Date(Date.UTC(year, month0, 1));
  const y = first.getUTCFullYear();
  const m0 = first.getUTCMonth();
  const lastDay = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  return `${y}-${pad(m0 + 1)}-${pad(Math.min(payDay, lastDay))}`;
};
const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);

export function computeRentStatus(input: RentStatusInput | null, today: string): RentDue {
  const rent = input && Number.isFinite(Number(input.rent)) ? Number(input.rent) : 0;
  const none: RentDue = { state: 'none', dueDate: null, rent, left: 0, awaiting: 0, daysUntil: 0 };
  if (!input || rent <= 0 || !input.startDate) return none;

  const payDay = Math.min(31, Math.max(1, Math.round(Number(input.payDay)) || 1));
  const start = input.startDate.slice(0, 10);
  const [sy, sm] = start.split('-').map(Number);

  // First rent date on or after the lease start.
  let firstDue = dueInMonth(sy, sm - 1, payDay);
  if (firstDue < start) firstDue = dueInMonth(sy, sm, payDay);

  // Tracked rent date: the latest one on or before today + SHOW_DAYS_BEFORE.
  const horizon = addDays(today, SHOW_DAYS_BEFORE);
  if (firstDue > horizon) return none;
  const [hy, hm] = horizon.split('-').map(Number);
  let due = dueInMonth(hy, hm - 1, payDay);
  if (due > horizon) due = dueInMonth(hy, hm - 2, payDay);
  if (due < firstDue) due = firstDue;

  const end = input.endDate ? input.endDate.slice(0, 10) : null;
  if (end && end < due) return none;

  const from = due === firstDue ? '0000-01-01' : addDays(due, -EARLY_PAYMENT_DAYS);
  let confirmed = 0;
  let awaiting = 0;
  for (const p of input.payments || []) {
    const date = String(p.date || '').slice(0, 10);
    if (!date || date < from || date > today) continue;
    if (p.kind === 'confirmed') confirmed += cents(p.amount);
    else awaiting += cents(p.amount);
  }

  const rentCents = cents(rent);
  const daysUntil = daysBetween(today, due);
  const base = {
    dueDate: due,
    rent,
    left: Math.max(0, rentCents - confirmed - awaiting) / 100,
    awaiting: awaiting / 100,
    daysUntil,
  };

  if (confirmed >= rentCents) return { ...base, state: 'paid', left: 0 };
  if (confirmed + awaiting >= rentCents) return { ...base, state: 'reported' };
  if (daysUntil > 0) return { ...base, state: 'upcoming' };
  if (daysUntil === 0) return { ...base, state: 'due_today' };
  return { ...base, state: 'overdue' };
}
```

- [ ] **Step 4: Compile and run, expect all pass**

Run: `S=/private/tmp/claude-501/s/781660444145/scratchpad/rentstatus && npx tsc lib/rentStatus.ts --outDir $S --module commonjs --target es2019 --strict --skipLibCheck && node $S/test.js $S/rentStatus.js`
Expected: `all 21 passed`

- [ ] **Step 5: Commit**: skipped (the user commits).

---

### Task 2: Migration

**Files:**
- Create: `supabase/migrations/20261215000400_tenant_notices.sql`

**Interfaces:**
- Produces these RPCs, all granted to `authenticated`:
  - `publish_tenant_notice(p_property_id uuid, p_tenant_record_id uuid, p_severity text, p_title text, p_body text) → jsonb {notice_id, recipients, target_count, duplicate?}`
  - `remove_tenant_notice(p_notice_id uuid) → void`
  - `get_my_notices() → table(id, severity, title, body, created_at, property_label, author_name)`
  - `dismiss_tenant_notice(p_notice_id uuid) → void`
  - `get_my_rent_status() → jsonb {rent, pay_day, start_date, end_date, property_label, payments[{amount,date,kind}]} | null`
- Tables readable by owners and managers: `tenant_notices`, `tenant_notice_dismissals`.

- [ ] **Step 1: Write the migration**

<!-- file: supabase/migrations/20261215000400_tenant_notices.sql -->
```sql
-- Rent-due banner + landlord notices.
-- Spec: docs/superpowers/specs/2026-12-15-tenant-notices-design.md
--
-- Landlords / active managers publish Warning or Critical notices to one tenant or to every
-- current tenant of a property; tenants see them on their home screen until they hide them.
-- get_my_rent_status() lets the tenant app show "rent due / overdue", including rent the
-- landlord recorded in Accounting (tenants can't read transactions directly).
--
-- Safe to re-run.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Owner or active manager of a property
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public._can_manage_property(p_property_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from properties p where p.id = p_property_id and p.user_id = auth.uid())
      or exists (
        select 1 from property_collaborators pc
        where pc.property_id = p_property_id and pc.manager_id = auth.uid() and pc.status = 'active'
      );
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Tables
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.tenant_notices (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  tenant_record_id uuid references public.tenants(id) on delete cascade, -- null = whole property
  severity         text not null check (severity in ('warning', 'critical')),
  title            text not null check (char_length(title) between 1 and 80),
  body             text not null check (char_length(body) between 1 and 1000),
  created_by       uuid not null references auth.users(id) on delete cascade,
  target_count     integer not null default 0, -- tenant records targeted
  recipient_count  integer not null default 0, -- of those, with an app account
  created_at       timestamptz not null default now(),
  removed_at       timestamptz
);

create index if not exists tenant_notices_property_idx
  on public.tenant_notices (property_id, created_at desc) where removed_at is null;
create index if not exists tenant_notices_tenant_idx
  on public.tenant_notices (tenant_record_id) where tenant_record_id is not null;

create table if not exists public.tenant_notice_dismissals (
  notice_id    uuid not null references public.tenant_notices(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  dismissed_at timestamptz not null default now(),
  primary key (notice_id, user_id)
);

-- Reads: owner / active managers of the property. Tenants read through get_my_notices().
-- All writes go through the functions below (no INSERT/UPDATE/DELETE policies on purpose).
alter table public.tenant_notices enable row level security;
alter table public.tenant_notice_dismissals enable row level security;

drop policy if exists tenant_notices_select on public.tenant_notices;
create policy tenant_notices_select on public.tenant_notices
  for select to authenticated
  using (public._can_manage_property(property_id));

drop policy if exists tenant_notice_dismissals_select on public.tenant_notice_dismissals;
create policy tenant_notice_dismissals_select on public.tenant_notice_dismissals
  for select to authenticated
  using (exists (
    select 1 from public.tenant_notices n
     where n.id = tenant_notice_dismissals.notice_id
       and public._can_manage_property(n.property_id)
  ));

revoke all on public.tenant_notices, public.tenant_notice_dismissals from anon, authenticated;
grant select on public.tenant_notices, public.tenant_notice_dismissals to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. The caller's current tenancies (same lookup as submit_rent_payment)
-- ─────────────────────────────────────────────────────────────────────────────
-- tenant_property_links.tenant_id is tenants.id. A tenant record is the caller's when
-- tenants.user_id = caller or its email matches the caller's sign-in email. Properties the
-- caller owns are excluded (tenants.user_id often holds the landlord's id).
create or replace function public._my_tenancies()
returns table (tenant_record_id uuid, property_id uuid, property_label text, preferred boolean, linked_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select t.id,
         l.property_id,
         coalesce(nullif(btrim(p.name), ''), p.address1, 'your home'),
         coalesce(t.user_id = auth.uid(), false),
         l.created_at
    from tenant_property_links l
    join tenants t    on t.id = l.tenant_id
    join properties p on p.id = l.property_id
   where auth.uid() is not null
     and l.status = 'active'
     and (
       t.user_id = auth.uid()
       or (coalesce(auth.jwt() ->> 'email', '') <> '' and lower(t.email) = lower(auth.jwt() ->> 'email'))
     )
     and p.user_id is distinct from auth.uid();
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Landlord / manager: publish and remove
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.publish_tenant_notice(
  p_property_id uuid,
  p_tenant_record_id uuid,
  p_severity text,
  p_title text,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid        uuid := auth.uid();
  v_title      text := btrim(coalesce(p_title, ''));
  v_body       text := btrim(coalesce(p_body, ''));
  v_owner      uuid;
  v_targets    uuid[];
  v_recipients uuid[];
  v_id         uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if p_property_id is null or not _can_manage_property(p_property_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_severity is null or p_severity not in ('warning', 'critical') then
    raise exception 'invalid severity' using errcode = '22023';
  end if;
  if char_length(v_title) not between 1 and 80 then
    raise exception 'invalid title' using errcode = '22023';
  end if;
  if char_length(v_body) not between 1 and 1000 then
    raise exception 'invalid message' using errcode = '22023';
  end if;

  select p.user_id into v_owner from properties p where p.id = p_property_id;

  -- Tenant records currently renting here (or just the one asked for).
  select coalesce(array_agg(distinct l.tenant_id), '{}')
    into v_targets
    from tenant_property_links l
   where l.property_id = p_property_id
     and l.status = 'active'
     and (p_tenant_record_id is null or l.tenant_id = p_tenant_record_id);

  if p_tenant_record_id is not null and cardinality(v_targets) = 0 then
    raise exception 'tenant not at property' using errcode = 'P0002';
  end if;

  -- Their app accounts: tenants.user_id unless it's the owner / a manager, else by email.
  select coalesce(array_agg(distinct r.uid), '{}')
    into v_recipients
    from (
      select case
               when t.user_id is not null
                and t.user_id is distinct from v_owner
                and not exists (
                  select 1 from property_collaborators pc
                   where pc.property_id = p_property_id and pc.manager_id = t.user_id
                )
               then t.user_id
               else (
                 select pr.id from profiles pr
                  where t.email is not null and btrim(t.email) <> ''
                    and lower(pr.email) = lower(btrim(t.email))
                    and pr.id is distinct from v_owner
                  limit 1
               )
             end as uid
        from tenants t
       where t.id = any(v_targets)
    ) r
   where r.uid is not null and r.uid <> v_uid;

  if cardinality(v_recipients) = 0 then
    return jsonb_build_object('notice_id', null, 'recipients', '[]'::jsonb, 'target_count', cardinality(v_targets));
  end if;

  -- Double-tap guard: the same notice within a minute returns the existing one.
  select n.id into v_id
    from tenant_notices n
   where n.created_by = v_uid
     and n.property_id = p_property_id
     and n.tenant_record_id is not distinct from p_tenant_record_id
     and n.title = v_title
     and n.body = v_body
     and n.removed_at is null
     and n.created_at > now() - interval '1 minute'
   order by n.created_at desc
   limit 1;
  if v_id is not null then
    return jsonb_build_object('notice_id', v_id, 'recipients', to_jsonb(v_recipients),
                              'target_count', cardinality(v_targets), 'duplicate', true);
  end if;

  insert into tenant_notices (property_id, tenant_record_id, severity, title, body, created_by, target_count, recipient_count)
  values (p_property_id, p_tenant_record_id, p_severity, v_title, v_body, v_uid,
          cardinality(v_targets), cardinality(v_recipients))
  returning id into v_id;

  -- Bell entry for each tenant (the app sends the device push).
  insert into notifications (user_id, type, title, message, related_id, data)
  select r,
         'tenant_notice',
         case when p_severity = 'critical' then 'Critical: ' || v_title else v_title end,
         v_body,
         v_id,
         jsonb_build_object('noticeId', v_id, 'propertyId', p_property_id, 'severity', p_severity)
    from unnest(v_recipients) as r;

  return jsonb_build_object('notice_id', v_id, 'recipients', to_jsonb(v_recipients), 'target_count', cardinality(v_targets));
end;
$$;

create or replace function public.remove_tenant_notice(p_notice_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_property uuid;
begin
  select n.property_id into v_property from tenant_notices n where n.id = p_notice_id;
  if v_property is null or not _can_manage_property(v_property) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update tenant_notices set removed_at = now() where id = p_notice_id and removed_at is null;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Tenant: read and hide notices
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.get_my_notices()
returns table (id uuid, severity text, title text, body text, created_at timestamptz, property_label text, author_name text)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (select * from _my_tenancies())
  select n.id, n.severity, n.title, n.body, n.created_at,
         (select m.property_label from mine m where m.property_id = n.property_id limit 1),
         coalesce(nullif(btrim(pr.full_name), ''), 'Your landlord')
    from tenant_notices n
    left join profiles pr on pr.id = n.created_by
   where n.removed_at is null
     and exists (
       select 1 from mine m
        where m.property_id = n.property_id
          and (n.tenant_record_id is null or n.tenant_record_id = m.tenant_record_id)
     )
     and not exists (
       select 1 from tenant_notice_dismissals d where d.notice_id = n.id and d.user_id = auth.uid()
     )
   order by (n.severity = 'critical') desc, n.created_at desc
   limit 20;
$$;

create or replace function public.dismiss_tenant_notice(p_notice_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  -- Only a notice the caller can currently see; anything else is a no-op.
  if not exists (
    select 1
      from tenant_notices n
     where n.id = p_notice_id
       and n.removed_at is null
       and exists (
         select 1 from _my_tenancies() m
          where m.property_id = n.property_id
            and (n.tenant_record_id is null or n.tenant_record_id = m.tenant_record_id)
       )
  ) then
    return;
  end if;
  insert into tenant_notice_dismissals (notice_id, user_id)
  values (p_notice_id, auth.uid())
  on conflict (notice_id, user_id) do nothing;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Tenant: rent status inputs (the app computes the banner state)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.get_my_rent_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_since    date := (now() at time zone 'America/Toronto')::date - 400;
  v_t        record;
  v_lease    record;
  v_rent     numeric := 0;
  v_pay_day  integer := 1;
  v_payments jsonb;
begin
  if v_uid is null then
    return null;
  end if;

  select * into v_t from _my_tenancies() m order by m.preferred desc, m.linked_at desc limit 1;
  if not found then
    return null;
  end if;

  select le.id, le.effective_date, le.expiry_date, le.form_data
    into v_lease
    from leases le
   where le.tenant_id = v_t.tenant_record_id
     and le.property_id = v_t.property_id
     and le.status in ('active', 'signed_pending_move_in')
   order by (le.status = 'active') desc, le.created_at desc
   limit 1;
  if not found then
    return null;
  end if;

  if coalesce(v_lease.form_data ->> 'baseRent', '') ~ '^\s*\d+(\.\d+)?\s*$' then
    v_rent := (v_lease.form_data ->> 'baseRent')::numeric;
  end if;
  if coalesce(v_lease.form_data ->> 'rentPaymentDay', '') ~ '^\s*\d{1,2}\s*$' then
    v_pay_day := least(greatest((v_lease.form_data ->> 'rentPaymentDay')::integer, 1), 31);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('amount', x.amount, 'date', x.paid_date, 'kind', x.kind)), '[]'::jsonb)
    into v_payments
    from (
      -- Pay rent reports: approved = confirmed, submitted = awaiting.
      select rp.amount, rp.paid_on as paid_date,
             case rp.status when 'approved' then 'confirmed' else 'awaiting' end as kind
        from rent_payments rp
       where (rp.tenant_user_id = v_uid or rp.tenant_record_id = v_t.tenant_record_id)
         and rp.property_id = v_t.property_id
         and rp.status in ('submitted', 'approved')
         and rp.paid_on >= v_since
      union all
      -- Rent the landlord recorded in Accounting (not the rows created by approving a report).
      select tx.amount, tx.date, 'confirmed'
        from transactions tx
       where tx.type = 'income' and tx.category = 'rent' and tx.status = 'paid'
         and (tx.tenant_id = v_t.tenant_record_id or tx.lease_id = v_lease.id)
         and tx.date >= v_since
         and not exists (select 1 from rent_payments rp2 where rp2.transaction_id = tx.id)
    ) x;

  return jsonb_build_object(
    'rent', v_rent,
    'pay_day', v_pay_day,
    'start_date', v_lease.effective_date,
    'end_date', v_lease.expiry_date,
    'property_label', v_t.property_label,
    'payments', v_payments
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Grants
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on function public._my_tenancies() from public, anon, authenticated;

revoke all on function public._can_manage_property(uuid) from public, anon;
grant execute on function public._can_manage_property(uuid) to authenticated;

revoke all on function public.publish_tenant_notice(uuid, uuid, text, text, text) from public, anon;
revoke all on function public.remove_tenant_notice(uuid) from public, anon;
revoke all on function public.get_my_notices() from public, anon;
revoke all on function public.dismiss_tenant_notice(uuid) from public, anon;
revoke all on function public.get_my_rent_status() from public, anon;

grant execute on function public.publish_tenant_notice(uuid, uuid, text, text, text) to authenticated;
grant execute on function public.remove_tenant_notice(uuid) to authenticated;
grant execute on function public.get_my_notices() to authenticated;
grant execute on function public.dismiss_tenant_notice(uuid) to authenticated;
grant execute on function public.get_my_rent_status() to authenticated;
```

- [ ] **Step 2: Static check.** Confirm with read-only SQL that every referenced column
  exists:
  - `notifications(user_id,type,title,message,related_id,data)`
  - `rent_payments.transaction_id`, `transactions.lease_id`
  - `profiles.full_name`
  - `property_collaborators.manager_id`

- [ ] **Step 3: Commit**: skipped. The user runs the migration later (handoff in Task 6).

---

### Task 3: Client API

**Files:**
- Create: `lib/tenantNotices.ts`

**Interfaces:**
- Consumes:
  - `RentStatusInput` (Task 1)
  - RPC names and shapes (Task 2)
  - `triggerPushNotification` from `@/lib/sendPushNotification`
- Produces:
  - types: `NoticeSeverity`, `TenantNotice`, `PostedNotice`, `PublishResult`
  - constants: `NOTICE_SEVERITY_LABELS`, `NOTICE_TITLE_MAX`, `NOTICE_BODY_MAX`
  - `isNoticesNotSetUp(e)`
  - `fetchMyNotices(): Promise<{notices: TenantNotice[]; notSetUp: boolean}>`
  - `dismissNotice(id): Promise<{error?: string}>`
  - `fetchMyRentStatus(): Promise<{status: RentStatusInput | null; notSetUp: boolean}>`
  - `publishNotice({propertyId, tenantRecordId, severity, title, body}): Promise<{result?: PublishResult; error?: string}>`
  - `removeNotice(id): Promise<{error?: string}>`
  - `fetchPostedNotices(propertyId, tenantRecordId | null): Promise<{notices: PostedNotice[]; notSetUp: boolean}>`

- [ ] **Step 1: Implement**

<!-- file: lib/tenantNotices.ts -->
```ts
/**
 * Landlord notices + tenant rent status — client API.
 *
 * Server side: supabase/migrations/20261215000400_tenant_notices.sql. Landlords / active
 * managers publish Warning or Critical notices; tenants read and hide them through RPCs.
 * Every function tolerates the migration not being applied yet and reports
 * `notSetUp: true` (or a friendly error) instead of throwing.
 */
import type { RentStatusInput } from '@/lib/rentStatus';
import { triggerPushNotification } from '@/lib/sendPushNotification';
import { supabase } from '@/lib/supabase';

export type NoticeSeverity = 'warning' | 'critical';

export const NOTICE_SEVERITY_LABELS: Record<NoticeSeverity, string> = {
  warning: 'Warning',
  critical: 'Critical',
};
export const NOTICE_TITLE_MAX = 80;
export const NOTICE_BODY_MAX = 1000;

/** A notice as the tenant sees it. */
export interface TenantNotice {
  id: string;
  severity: NoticeSeverity;
  title: string;
  body: string;
  created_at: string;
  property_label: string | null;
  author_name: string | null;
}

/** A notice as the landlord sees it in the posted list. */
export interface PostedNotice {
  id: string;
  severity: NoticeSeverity;
  title: string;
  body: string;
  created_at: string;
  target_count: number;
  recipient_count: number;
  tenant_record_id: string | null;
  dismissals: { user_id: string; dismissed_at: string }[];
}

export interface PublishResult {
  /** null when nobody could receive it (nothing was posted). */
  noticeId: string | null;
  /** Tenants' app accounts that got it. */
  recipients: string[];
  /** Tenant records targeted (including those without an app account). */
  targetCount: number;
  /** The same notice was just sent (double tap); no second push. */
  duplicate: boolean;
}

const NOT_SET_UP_CODES = new Set(['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883']);

/** True when the tenant-notices migration hasn't been applied (missing table/function). */
export function isNoticesNotSetUp(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return !!code && NOT_SET_UP_CODES.has(code);
}

function friendlyError(error: unknown): string {
  const message = ((error as { message?: string } | null)?.message || '').toLowerCase();
  if (message.includes('not allowed')) return 'You can only send notices for properties you own or manage.';
  if (message.includes('tenant not at property')) return "This tenant isn't currently renting at this property.";
  if (message.includes('invalid title')) return `Add a title (up to ${NOTICE_TITLE_MAX} characters).`;
  if (message.includes('invalid message')) return `Add a message (up to ${NOTICE_BODY_MAX} characters).`;
  if (message.includes('invalid severity')) return 'Choose Warning or Critical.';
  if (isNoticesNotSetUp(error)) return "Notices aren't available yet. Please try again later.";
  return 'Something went wrong. Please try again.';
}

// ── Tenant ───────────────────────────────────────────────────────────────────

export async function fetchMyNotices(): Promise<{ notices: TenantNotice[]; notSetUp: boolean }> {
  const { data, error } = await supabase.rpc('get_my_notices');
  if (error) {
    const notSetUp = isNoticesNotSetUp(error);
    if (!notSetUp) console.error('fetchMyNotices:', error);
    return { notices: [], notSetUp };
  }
  return { notices: (data || []) as TenantNotice[], notSetUp: false };
}

export async function dismissNotice(noticeId: string): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('dismiss_tenant_notice', { p_notice_id: noticeId });
  return error ? { error: friendlyError(error) } : {};
}

interface RentStatusRow {
  rent: number | string | null;
  pay_day: number | string | null;
  start_date: string | null;
  end_date: string | null;
  payments: { amount: number | string; date: string; kind: 'confirmed' | 'awaiting' }[] | null;
}

/** Inputs for computeRentStatus(); null when the tenant has no active lease. */
export async function fetchMyRentStatus(): Promise<{ status: RentStatusInput | null; notSetUp: boolean }> {
  const { data, error } = await supabase.rpc('get_my_rent_status');
  if (error) {
    const notSetUp = isNoticesNotSetUp(error);
    if (!notSetUp) console.error('fetchMyRentStatus:', error);
    return { status: null, notSetUp };
  }
  const row = data as RentStatusRow | null;
  if (!row) return { status: null, notSetUp: false };
  return {
    status: {
      rent: Number(row.rent) || 0,
      payDay: Number(row.pay_day) || 1,
      startDate: row.start_date ? String(row.start_date).slice(0, 10) : null,
      endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
      payments: (row.payments || []).map((p) => ({
        amount: Number(p.amount) || 0,
        date: String(p.date).slice(0, 10),
        kind: p.kind === 'confirmed' ? 'confirmed' : 'awaiting',
      })),
    },
    notSetUp: false,
  };
}

// ── Landlord / manager ───────────────────────────────────────────────────────

export async function publishNotice(input: {
  propertyId: string;
  /** tenants.id, or null for every current tenant of the property. */
  tenantRecordId: string | null;
  severity: NoticeSeverity;
  title: string;
  body: string;
}): Promise<{ result?: PublishResult; error?: string }> {
  const title = input.title.trim();
  const body = input.body.trim();
  const { data, error } = await supabase.rpc('publish_tenant_notice', {
    p_property_id: input.propertyId,
    p_tenant_record_id: input.tenantRecordId,
    p_severity: input.severity,
    p_title: title,
    p_body: body,
  });
  if (error) return { error: friendlyError(error) };

  const raw = (data || {}) as { notice_id?: string | null; recipients?: string[]; target_count?: number; duplicate?: boolean };
  const result: PublishResult = {
    noticeId: raw.notice_id ?? null,
    recipients: raw.recipients || [],
    targetCount: raw.target_count || 0,
    duplicate: !!raw.duplicate,
  };

  // Device push per tenant. Fire-and-forget: the bell entry already exists server-side.
  if (result.noticeId && !result.duplicate) {
    const pushTitle = input.severity === 'critical' ? `Critical: ${title}` : title;
    for (const userId of result.recipients) {
      triggerPushNotification({
        userId,
        title: pushTitle,
        body,
        data: { type: 'tenant_notice', noticeId: result.noticeId },
      });
    }
  }
  return { result };
}

export async function removeNotice(noticeId: string): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('remove_tenant_notice', { p_notice_id: noticeId });
  return error ? { error: friendlyError(error) } : {};
}

/** Notices still showing: one tenant's (tenantRecordId) or the property-wide ones (null). */
export async function fetchPostedNotices(
  propertyId: string,
  tenantRecordId: string | null,
): Promise<{ notices: PostedNotice[]; notSetUp: boolean }> {
  let query = supabase
    .from('tenant_notices')
    .select('id, severity, title, body, created_at, target_count, recipient_count, tenant_record_id, dismissals:tenant_notice_dismissals(user_id, dismissed_at)')
    .eq('property_id', propertyId)
    .is('removed_at', null);
  query = tenantRecordId ? query.eq('tenant_record_id', tenantRecordId) : query.is('tenant_record_id', null);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(20);
  if (error) {
    const notSetUp = isNoticesNotSetUp(error);
    if (!notSetUp) console.error('fetchPostedNotices:', error);
    return { notices: [], notSetUp };
  }
  return {
    notices: ((data || []) as PostedNotice[]).map((n) => ({ ...n, dismissals: n.dismissals || [] })),
    notSetUp: false,
  };
}
```

- [ ] **Step 2: Type-check**

Run: `npx tsc --noEmit -p . 2>&1 | grep -E "lib/(tenantNotices|rentStatus)"`
Expected: no output

---

### Task 4: Tenant banners on the home screen

**Files:**
- Create: `components/rent-due-banner.tsx`, `components/tenant-notice-banner.tsx`
- Modify: `app/(tabs)/tenant-dashboard.tsx` (imports, state near line 175, `loadAll`, new
  loader after `loadPendingLeases`, render block near line 903)

**Interfaces:**
- Consumes: `computeRentStatus`, `RentDue` (Task 1); `fetchMyNotices`,
  `fetchMyRentStatus`, `dismissNotice`, `TenantNotice`, `NOTICE_SEVERITY_LABELS` (Task 3)
- Produces:
  - `<RentDueBanner status={RentDue | null} onPress={() => void} />`
  - `<TenantNoticeBanner notice={TenantNotice} onDismiss={(id: string) => void} />`

- [ ] **Step 1: Rent banner**

<!-- file: components/rent-due-banner.tsx -->
```tsx
/**
 * Tenant home: the "needs attention" strip for rent (coming up, due today, overdue, or
 * reported and awaiting approval). Renders nothing when rent is paid or there's no active
 * lease. Tapping opens Pay rent. It can't be hidden; paying clears it.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import type { RentDue } from '@/lib/rentStatus';

type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

const money = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

const shortDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export function RentDueBanner({ status, onPress }: { status: RentDue | null; onPress: () => void }) {
  const isDark = useColorScheme() === 'dark';
  if (!status || !status.dueDate || status.state === 'none' || status.state === 'paid') return null;

  const overdue = status.state === 'overdue';
  const bg = overdue ? (isDark ? '#3B1215' : '#FEF2F2') : isDark ? '#1A1B1E' : '#FFFFFF';
  const border = overdue ? (isDark ? '#7F1D1D' : '#FECACA') : isDark ? '#26282C' : '#E5E5E7';
  const text = overdue ? (isDark ? '#FECACA' : '#991B1B') : isDark ? '#FFFFFF' : '#111315';
  const sub = overdue ? text : isDark ? '#9BA1A6' : '#5F6468';
  const iconBg = overdue ? (isDark ? 'rgba(248,113,113,0.15)' : 'rgba(220,38,38,0.1)') : isDark ? '#222428' : '#F2F2F4';

  const due = shortDate(status.dueDate);
  let icon: IconName;
  let title: string;
  let detail: string;
  switch (status.state) {
    case 'reported':
      icon = 'progress-clock';
      title = 'Payment reported';
      detail = "Awaiting your landlord's approval";
      break;
    case 'upcoming':
      icon = 'calendar-clock';
      title = `Rent due ${due}`;
      detail = `${money(status.left)} · in ${status.daysUntil} ${status.daysUntil === 1 ? 'day' : 'days'}`;
      break;
    case 'due_today':
      icon = 'calendar-alert';
      title = 'Rent due today';
      detail = `${money(status.left)} · Tap to pay`;
      break;
    default:
      icon = 'alert-circle-outline';
      title = 'Rent overdue';
      detail = `${money(status.left)} left · was due ${due}`;
  }

  return (
    <TouchableOpacity
      style={[styles.banner, { backgroundColor: bg, borderColor: border }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}. Opens Pay rent.`}
    >
      <View style={[styles.icon, { backgroundColor: iconBg }]}>
        <MaterialCommunityIcons name={icon} size={22} color={text} />
      </View>
      <View style={styles.body}>
        <ThemedText style={[styles.title, { color: text }]}>{title}</ThemedText>
        <ThemedText style={[styles.detail, { color: sub }]}>{detail}</ThemedText>
      </View>
      <MaterialCommunityIcons name="chevron-right" size={22} color={sub} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, borderWidth: 1, minHeight: 64 },
  icon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0 },
  title: { fontSize: 15, fontWeight: '700' },
  detail: { fontSize: 13, marginTop: 2 },
});
```

- [ ] **Step 2: Notice banner**

<!-- file: components/tenant-notice-banner.tsx -->
```tsx
/**
 * Tenant home: a Warning / Critical notice from the landlord or property manager.
 * Tap to expand the message; X hides it for this tenant (stored server-side).
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { NOTICE_SEVERITY_LABELS, type TenantNotice } from '@/lib/tenantNotices';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export function TenantNoticeBanner({ notice, onDismiss }: { notice: TenantNotice; onDismiss: (id: string) => void }) {
  const isDark = useColorScheme() === 'dark';
  const [expanded, setExpanded] = useState(false);
  const critical = notice.severity === 'critical';

  const bg = critical ? (isDark ? '#3B1215' : '#FEF2F2') : isDark ? '#3A2A0A' : '#FEF3C7';
  const border = critical ? (isDark ? '#7F1D1D' : '#FECACA') : isDark ? '#8A5A12' : '#FCD34D';
  const text = critical ? (isDark ? '#FECACA' : '#991B1B') : isDark ? '#FDE68A' : '#92400E';
  const iconBg = critical
    ? isDark ? 'rgba(248,113,113,0.15)' : 'rgba(220,38,38,0.1)'
    : isDark ? 'rgba(251,191,36,0.15)' : 'rgba(245,158,11,0.18)';
  const label = NOTICE_SEVERITY_LABELS[notice.severity];
  const meta = `From ${notice.author_name || 'your landlord'} · ${shortDate(notice.created_at)}`;

  return (
    <View style={[styles.banner, { backgroundColor: bg, borderColor: border }]}>
      <TouchableOpacity
        style={styles.main}
        onPress={() => setExpanded((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={`${label} notice: ${notice.title}. ${notice.body}. ${meta}`}
        accessibilityHint={expanded ? 'Collapses the message' : 'Shows the full message'}
      >
        <View style={[styles.icon, { backgroundColor: iconBg }]}>
          <MaterialCommunityIcons name={critical ? 'alert-octagon-outline' : 'alert-outline'} size={22} color={text} />
        </View>
        <View style={styles.body}>
          <ThemedText style={[styles.label, { color: text }]}>{label.toUpperCase()}</ThemedText>
          <ThemedText style={[styles.title, { color: text }]}>{notice.title}</ThemedText>
          <ThemedText style={[styles.message, { color: text }]} numberOfLines={expanded ? undefined : 3}>
            {notice.body}
          </ThemedText>
          <ThemedText style={[styles.meta, { color: text }]}>{meta}</ThemedText>
        </View>
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.close}
        onPress={() => onDismiss(notice.id)}
        accessibilityRole="button"
        accessibilityLabel={`Hide notice: ${notice.title}`}
      >
        <MaterialCommunityIcons name="close" size={20} color={text} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'flex-start', borderRadius: 16, borderWidth: 1, paddingLeft: 14, paddingVertical: 14, paddingRight: 2 },
  main: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  icon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0 },
  label: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  title: { fontSize: 15, fontWeight: '700', marginTop: 2 },
  message: { fontSize: 14, lineHeight: 20, marginTop: 4 },
  meta: { fontSize: 12, marginTop: 6, opacity: 0.85 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -10 },
});
```

- [ ] **Step 3: Wire into `app/(tabs)/tenant-dashboard.tsx`**

Imports, after `import { useUnreadNotificationsStore } ...`:
```tsx
import { RentDueBanner } from '@/components/rent-due-banner';
import { TenantNoticeBanner } from '@/components/tenant-notice-banner';
import { toISODateLocal } from '@/lib/dateUtils';
import { computeRentStatus, type RentDue } from '@/lib/rentStatus';
import { dismissNotice, fetchMyNotices, fetchMyRentStatus, type TenantNotice } from '@/lib/tenantNotices';
```
State, after `const [application, setApplication] = ...`:
```tsx
  const [notices, setNotices] = useState<TenantNotice[]>([]);
  const [rentDue, setRentDue] = useState<RentDue | null>(null);
```
`loadAll`: add `loadAttention()` to the `Promise.allSettled([...])` list.

After `loadPendingLeases`:
```tsx
  // Landlord notices + the rent-due banner. Both stay empty until the migration is run.
  const loadAttention = async () => {
    if (!user?.id) return;
    const [noticeResult, rentResult] = await Promise.all([fetchMyNotices(), fetchMyRentStatus()]);
    setNotices(noticeResult.notices);
    setRentDue(rentResult.status ? computeRentStatus(rentResult.status, toISODateLocal(new Date())) : null);
  };

  const handleDismissNotice = async (noticeId: string) => {
    setNotices((prev) => prev.filter((n) => n.id !== noticeId));
    const { error } = await dismissNotice(noticeId);
    if (error) {
      Alert.alert('Could not hide notice', error);
      loadAttention();
    }
  };
```
Render, replacing `{renderHomeCard()}\n{hasPendingLease && renderLeaseBanner()}` in the tenant
(non-applicant) branch:
```tsx
              {renderHomeCard()}
              {notices
                .filter((n) => n.severity === 'critical')
                .map((n) => <TenantNoticeBanner key={n.id} notice={n} onDismiss={handleDismissNotice} />)}
              <RentDueBanner status={rentDue} onPress={() => router.push('/pay-rent' as any)} />
              {notices
                .filter((n) => n.severity === 'warning')
                .map((n) => <TenantNoticeBanner key={n.id} notice={n} onDismiss={handleDismissNotice} />)}
              {hasPendingLease && renderLeaseBanner()}
```

- [ ] **Step 4: Type-check + lint**

Run:
```
npx tsc --noEmit -p . 2>&1 | grep -E "tenant-dashboard|rent-due-banner|tenant-notice-banner"
npx eslint "app/(tabs)/tenant-dashboard.tsx" components/rent-due-banner.tsx components/tenant-notice-banner.tsx
```
Expected: no tsc output. ESLint shows only warnings that were already there (no new ones in
the new files).

---

### Task 5: Landlord compose + posted notices

**Files:**
- Create: `components/notice-compose-sheet.tsx`, `components/posted-notices.tsx`
- Modify: `app/tenant-detail.tsx`:
  - imports;
  - state next to `openingChat` (line ~152, before the `if (!tenant)` early return);
  - hero actions (line ~791);
  - posted card + sheet before `{/* Details */}`;
  - new style `noticesCard`.
- Modify: `app/property-detail.tsx` (import; render after `PropertyEtransferCard`, line ~897)

**Interfaces:**
- Consumes: `publishNotice`, `fetchPostedNotices`, `removeNotice`, `PostedNotice`,
  `NoticeSeverity`, `NOTICE_*` (Task 3)
- Produces:
  - `<NoticeComposeSheet visible onClose propertyId tenantRecordId? tenantName? rentAmount? onSent? />`
  - `<PostedNotices propertyId tenantRecordId? reloadKey? onCompose? onAvailabilityChange? style? />`
  - `<PropertyNoticesCard propertyId />`

- [ ] **Step 1: Compose sheet**

<!-- file: components/notice-compose-sheet.tsx -->
```tsx
/**
 * Landlord / manager: write a Warning or Critical notice to one tenant (tenantRecordId) or to
 * every current tenant of a property (tenantRecordId null). Publishing also adds a bell entry
 * and sends a push to each tenant with an app account.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import {
  NOTICE_BODY_MAX,
  NOTICE_SEVERITY_LABELS,
  NOTICE_TITLE_MAX,
  publishNotice,
  type NoticeSeverity,
} from '@/lib/tenantNotices';

interface Props {
  visible: boolean;
  onClose: () => void;
  propertyId: string;
  /** tenants.id; omit / null to post to every current tenant of the property. */
  tenantRecordId?: string | null;
  tenantName?: string;
  /** Tenant's monthly rent, used by the "Rent reminder" quick fill. */
  rentAmount?: number | null;
  onSent?: () => void;
}

const SEVERITIES: { key: NoticeSeverity; icon: 'alert-outline' | 'alert-octagon-outline' }[] = [
  { key: 'warning', icon: 'alert-outline' },
  { key: 'critical', icon: 'alert-octagon-outline' },
];

export function NoticeComposeSheet({ visible, onClose, propertyId, tenantRecordId = null, tenantName, rentAmount, onSent }: Props) {
  const isDark = useColorScheme() === 'dark';
  const [severity, setSeverity] = useState<NoticeSeverity>('warning');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);

  // Fresh form every time the sheet opens.
  useEffect(() => {
    if (visible) {
      setSeverity('warning');
      setTitle('');
      setBody('');
      setSending(false);
    }
  }, [visible]);

  const cardBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondary = isDark ? '#9BA1A6' : '#6E7377';
  const primary = isDark ? '#FFFFFF' : '#111315';
  const onPrimary = isDark ? '#0B0B0C' : '#FFFFFF';
  const subtleBg = isDark ? '#222428' : '#F2F2F4';
  const inputBg = isDark ? '#141517' : '#F7F7F8';

  const forOneTenant = !!tenantRecordId;
  const who = tenantName || 'this tenant';

  const fillRentReminder = () => {
    const amount =
      rentAmount && rentAmount > 0 ? ` of $${Number(rentAmount).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '';
    setTitle('Rent overdue');
    setBody(`Your rent${amount} is overdue. Please pay as soon as possible or contact me.`);
  };

  const publish = async (t: string, b: string) => {
    setSending(true);
    const { result, error } = await publishNotice({ propertyId, tenantRecordId, severity, title: t, body: b });
    setSending(false);
    if (error || !result) {
      Alert.alert('Could not send', error || 'Please try again.');
      return;
    }
    if (!result.noticeId) {
      Alert.alert(
        'Nobody to send to',
        forOneTenant
          ? `${tenantName || 'This tenant'} hasn't created an app account yet, so nothing was posted.`
          : result.targetCount === 0
            ? 'Nobody is currently renting at this property, so nothing was posted.'
            : "None of this property's tenants have an app account yet, so nothing was posted.",
      );
      return;
    }
    Alert.alert(
      'Notice sent',
      forOneTenant
        ? `${tenantName || 'Your tenant'} will see it on their home screen.`
        : `Sent to ${result.recipients.length} of ${result.targetCount} ${result.targetCount === 1 ? 'tenant' : 'tenants'}.`,
    );
    onSent?.();
    onClose();
  };

  const send = () => {
    const t = title.trim();
    const b = body.trim();
    if (!t) {
      Alert.alert('Add a title', 'Give the notice a short title.');
      return;
    }
    if (!b) {
      Alert.alert('Add a message', 'Write what your tenants need to know.');
      return;
    }
    if (severity === 'critical') {
      Alert.alert('Send critical notice?', 'It shows in red at the top of their home screen until they hide it.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Send', style: 'destructive', onPress: () => publish(t, b) },
      ]);
      return;
    }
    publish(t, b);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheet, { backgroundColor: cardBg }]}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <View style={styles.headerRow}>
              <View style={styles.flex}>
                <ThemedText style={[styles.heading, { color: textColor }]}>
                  {forOneTenant ? 'Send notice' : 'Post to all tenants'}
                </ThemedText>
                <ThemedText style={[styles.audience, { color: secondary }]}>
                  {forOneTenant ? `To ${who}` : 'Everyone currently renting at this property'}
                </ThemedText>
              </View>
              <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
                <MaterialCommunityIcons name="close" size={22} color={textColor} />
              </TouchableOpacity>
            </View>

            <ThemedText style={[styles.label, { color: secondary }]}>Severity</ThemedText>
            <View style={[styles.segment, { backgroundColor: subtleBg }]} accessibilityRole="radiogroup">
              {SEVERITIES.map(({ key, icon }) => {
                const selected = severity === key;
                return (
                  <TouchableOpacity
                    key={key}
                    style={[styles.segmentItem, selected && { backgroundColor: primary }]}
                    onPress={() => setSeverity(key)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={NOTICE_SEVERITY_LABELS[key]}
                  >
                    <MaterialCommunityIcons name={icon} size={18} color={selected ? onPrimary : textColor} />
                    <ThemedText style={[styles.segmentText, { color: selected ? onPrimary : textColor }]}>
                      {NOTICE_SEVERITY_LABELS[key]}
                    </ThemedText>
                  </TouchableOpacity>
                );
              })}
            </View>
            <ThemedText style={[styles.hint, { color: secondary }]}>
              {severity === 'critical' ? 'Shown in red at the top of the home screen.' : 'Shown in amber on the home screen.'}{' '}
              It stays until the tenant hides it.
            </ThemedText>

            {forOneTenant && (
              <TouchableOpacity
                style={[styles.chip, { borderColor }]}
                onPress={fillRentReminder}
                accessibilityRole="button"
                accessibilityLabel="Fill in a rent reminder"
              >
                <MaterialCommunityIcons name="cash-clock" size={16} color={textColor} />
                <ThemedText style={[styles.chipText, { color: textColor }]}>Rent reminder</ThemedText>
              </TouchableOpacity>
            )}

            <View style={styles.labelRow}>
              <ThemedText style={[styles.label, { color: secondary }]}>Title</ThemedText>
              <ThemedText style={[styles.counter, { color: secondary }]}>
                {title.length}/{NOTICE_TITLE_MAX}
              </ThemedText>
            </View>
            <TextInput
              style={[styles.input, { backgroundColor: inputBg, borderColor, color: textColor }]}
              value={title}
              onChangeText={setTitle}
              maxLength={NOTICE_TITLE_MAX}
              placeholder={forOneTenant ? 'e.g. Rent overdue' : 'e.g. Water shut off Friday'}
              placeholderTextColor={secondary}
              accessibilityLabel="Title"
            />

            <View style={styles.labelRow}>
              <ThemedText style={[styles.label, { color: secondary }]}>Message</ThemedText>
              <ThemedText style={[styles.counter, { color: secondary }]}>
                {body.length}/{NOTICE_BODY_MAX}
              </ThemedText>
            </View>
            <TextInput
              style={[styles.input, styles.textarea, { backgroundColor: inputBg, borderColor, color: textColor }]}
              value={body}
              onChangeText={setBody}
              maxLength={NOTICE_BODY_MAX}
              multiline
              textAlignVertical="top"
              placeholder={forOneTenant ? 'What do they need to know?' : 'e.g. Water will be off from 9am to 12pm for repairs.'}
              placeholderTextColor={secondary}
              accessibilityLabel="Message"
            />

            <TouchableOpacity
              style={[styles.sendBtn, { backgroundColor: primary, opacity: sending ? 0.6 : 1 }]}
              onPress={send}
              disabled={sending}
              accessibilityRole="button"
              accessibilityState={{ busy: sending, disabled: sending }}
            >
              {sending ? (
                <ActivityIndicator color={onPrimary} />
              ) : (
                <ThemedText style={[styles.sendText, { color: onPrimary }]}>
                  {forOneTenant ? 'Send notice' : 'Post notice'}
                </ThemedText>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '92%' },
  content: { padding: 20, paddingBottom: 36, gap: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 8 },
  heading: { fontSize: 20, fontWeight: '700' },
  audience: { fontSize: 14, marginTop: 2 },
  closeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -8, marginRight: -10 },
  label: { fontSize: 13, fontWeight: '600', marginTop: 8 },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  counter: { fontSize: 12 },
  segment: { flexDirection: 'row', borderRadius: 12, padding: 4, gap: 4 },
  segmentItem: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 9 },
  segmentText: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 13, lineHeight: 18 },
  chip: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, minHeight: 44, marginTop: 4 },
  chipText: { fontSize: 14, fontWeight: '600' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 48, fontSize: 16 },
  textarea: { minHeight: 120, paddingTop: 12, paddingBottom: 12 },
  sendBtn: { minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  sendText: { fontSize: 16, fontWeight: '700' },
});
```

- [ ] **Step 2: Posted notices + property card**

<!-- file: components/posted-notices.tsx -->
```tsx
/**
 * Landlord / manager: notices that are still showing, with who hid them and a Remove action.
 * - Tenant Detail: <PostedNotices propertyId tenantRecordId reloadKey /> (hidden when empty)
 * - Property Detail: <PropertyNoticesCard propertyId /> (always shown, with "Post to all tenants")
 * Both hide themselves until the tenant-notices migration has been applied.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';

import { NoticeComposeSheet } from '@/components/notice-compose-sheet';
import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { fetchPostedNotices, NOTICE_SEVERITY_LABELS, removeNotice, type PostedNotice } from '@/lib/tenantNotices';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

interface PostedNoticesProps {
  propertyId: string;
  /** tenants.id for one tenant's notices; null / omitted for property-wide notices. */
  tenantRecordId?: string | null;
  /** Bump to reload (e.g. after sending). */
  reloadKey?: number;
  /** Property mode: shows "Post to all tenants" and keeps the card visible when empty. */
  onCompose?: () => void;
  /** Tells the parent whether notices are available (migration applied). */
  onAvailabilityChange?: (available: boolean) => void;
  style?: StyleProp<ViewStyle>;
}

export function PostedNotices({
  propertyId,
  tenantRecordId = null,
  reloadKey = 0,
  onCompose,
  onAvailabilityChange,
  style,
}: PostedNoticesProps) {
  const isDark = useColorScheme() === 'dark';
  const [notices, setNotices] = useState<PostedNotice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notSetUp, setNotSetUp] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Keep the latest callback without making it a reload trigger.
  const availabilityRef = useRef(onAvailabilityChange);
  useEffect(() => {
    availabilityRef.current = onAvailabilityChange;
  });

  const load = useCallback(async () => {
    const result = await fetchPostedNotices(propertyId, tenantRecordId);
    setNotices(result.notices);
    setNotSetUp(result.notSetUp);
    setLoaded(true);
    availabilityRef.current?.(!result.notSetUp);
  }, [propertyId, tenantRecordId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  // Reload right after a send (the parent bumps reloadKey) without waiting for a focus change.
  useEffect(() => {
    if (reloadKey > 0) load();
  }, [reloadKey, load]);

  const cardBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondary = isDark ? '#9BA1A6' : '#6E7377';

  const confirmRemove = (n: PostedNotice) => {
    Alert.alert('Remove this notice?', "It disappears from tenants' home screens. Their bell entry stays.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          setBusyId(n.id);
          const { error } = await removeNotice(n.id);
          setBusyId(null);
          if (error) {
            Alert.alert('Could not remove', error);
            return;
          }
          setNotices((prev) => prev.filter((x) => x.id !== n.id));
        },
      },
    ]);
  };

  if (!loaded || notSetUp) return null;
  if (!onCompose && notices.length === 0) return null;

  const statusText = (n: PostedNotice) => {
    if (n.tenant_record_id) {
      const hidden = n.dismissals[0];
      return hidden ? `Hidden by tenant · ${shortDate(hidden.dismissed_at)}` : 'Showing';
    }
    return `Hidden by ${n.dismissals.length} of ${n.recipient_count}`;
  };

  return (
    <View style={[styles.card, { backgroundColor: cardBg, borderColor }, style]}>
      <ThemedText style={[styles.title, { color: textColor }]}>{onCompose ? 'Notices' : "Notices you've posted"}</ThemedText>

      {!!onCompose && (
        <>
          <ThemedText style={[styles.subtitle, { color: secondary }]}>
            Warnings and critical messages appear on every current tenant&apos;s home screen until they hide them.
          </ThemedText>
          <TouchableOpacity
            style={[styles.composeBtn, { borderColor }]}
            onPress={onCompose}
            accessibilityRole="button"
            accessibilityLabel="Post a notice to all tenants"
          >
            <MaterialCommunityIcons name="bullhorn-outline" size={18} color={textColor} />
            <ThemedText style={[styles.composeText, { color: textColor }]}>Post to all tenants</ThemedText>
          </TouchableOpacity>
        </>
      )}

      {notices.map((n, i) => {
        const critical = n.severity === 'critical';
        return (
          <View
            key={n.id}
            style={[styles.row, (i > 0 || !!onCompose) && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor }]}
          >
            <MaterialCommunityIcons name={critical ? 'alert-octagon-outline' : 'alert-outline'} size={20} color={textColor} />
            <View style={styles.rowBody}>
              <ThemedText style={[styles.rowTitle, { color: textColor }]} numberOfLines={1}>
                {n.title}
              </ThemedText>
              <ThemedText style={[styles.rowMeta, { color: secondary }]} numberOfLines={1}>
                {NOTICE_SEVERITY_LABELS[n.severity]} · {shortDate(n.created_at)} · {statusText(n)}
              </ThemedText>
            </View>
            <TouchableOpacity
              style={styles.removeBtn}
              onPress={() => confirmRemove(n)}
              disabled={busyId === n.id}
              accessibilityRole="button"
              accessibilityLabel={`Remove notice: ${n.title}`}
            >
              {busyId === n.id ? (
                <ActivityIndicator size="small" color={secondary} />
              ) : (
                <ThemedText style={[styles.removeText, { color: secondary }]}>Remove</ThemedText>
              )}
            </TouchableOpacity>
          </View>
        );
      })}

      {!!onCompose && notices.length === 0 && (
        <ThemedText style={[styles.empty, { color: secondary }]}>No notices showing right now.</ThemedText>
      )}
    </View>
  );
}

/** Property Detail: post to every current tenant + the list of property-wide notices. */
export function PropertyNoticesCard({ propertyId }: { propertyId: string }) {
  const [composeOpen, setComposeOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  return (
    <>
      <PostedNotices propertyId={propertyId} reloadKey={reloadKey} onCompose={() => setComposeOpen(true)} />
      <NoticeComposeSheet
        visible={composeOpen}
        onClose={() => setComposeOpen(false)}
        propertyId={propertyId}
        onSent={() => setReloadKey((k) => k + 1)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginVertical: 8, gap: 10 },
  title: { fontSize: 16, fontWeight: '700' },
  subtitle: { fontSize: 13, lineHeight: 18 },
  composeBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, borderRadius: 10, borderWidth: 1 },
  composeText: { fontSize: 15, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 10 },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, fontWeight: '600' },
  rowMeta: { fontSize: 12, marginTop: 2 },
  removeBtn: { minWidth: 72, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  removeText: { fontSize: 14, fontWeight: '600' },
  empty: { fontSize: 13 },
});
```

- [ ] **Step 3: Wire into `app/tenant-detail.tsx`**

Imports, next to `import { RentPaymentsToVerify } ...`:
```tsx
import { NoticeComposeSheet } from '@/components/notice-compose-sheet';
import { PostedNotices } from '@/components/posted-notices';
```
State, after `const [openingChat, setOpeningChat] = useState(false);`:
```tsx
  // Landlord notices: the hero "Notice" button only appears once the feature is set up.
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticesKey, setNoticesKey] = useState(0);
  const [noticesAvailable, setNoticesAvailable] = useState(false);
```
Hero actions, after the Email button (inside `styles.heroActions`):
```tsx
            {noticesAvailable && (
              <TouchableOpacity
                style={[styles.heroActionBtn, { borderColor }]}
                onPress={() => setNoticeOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={`Send a notice to ${tenant.name}`}
              >
                <MaterialCommunityIcons name="bell-alert-outline" size={18} color={textColor} />
                <ThemedText style={[styles.heroActionText, { color: textColor }]}>Notice</ThemedText>
              </TouchableOpacity>
            )}
```
Before `{/* Details */}`:
```tsx
        {/* Notices posted to this tenant (+ the compose sheet behind the hero "Notice" button) */}
        {!!id && !!tenantData?.propertyId && (
          <>
            <PostedNotices
              propertyId={tenantData.propertyId}
              tenantRecordId={id}
              reloadKey={noticesKey}
              onAvailabilityChange={setNoticesAvailable}
              style={styles.noticesCard}
            />
            <NoticeComposeSheet
              visible={noticeOpen}
              onClose={() => setNoticeOpen(false)}
              propertyId={tenantData.propertyId}
              tenantRecordId={id}
              tenantName={tenant.name}
              rentAmount={tenant.rentAmount != null ? Number(tenant.rentAmount) : null}
              onSent={() => setNoticesKey((k) => k + 1)}
            />
          </>
        )}
```
Style, after `heroActionText`:
```tsx
  noticesCard: {
    borderRadius: 12,
    marginTop: 0,
    marginBottom: 16,
  },
```

- [ ] **Step 4: Wire into `app/property-detail.tsx`**

Import, after `import { PropertyEtransferCard } ...`:
```tsx
import { PropertyNoticesCard } from '@/components/posted-notices';
```
Render, after `{!!property.id && <PropertyEtransferCard propertyId={property.id} />}`:
```tsx
        {!!property.id && <PropertyNoticesCard propertyId={property.id} />}
```

- [ ] **Step 5: Type-check + lint**

Run:
```
npx tsc --noEmit -p . 2>&1 | grep -E "tenant-detail|property-detail|notice-compose-sheet|posted-notices"
npx eslint app/tenant-detail.tsx app/property-detail.tsx components/notice-compose-sheet.tsx components/posted-notices.tsx
```
Expected: no tsc output for the new files and no new errors (the earlier warnings/errors
listed in the session's notes stay unchanged).

---

### Task 6: Notification routing, full verification, handoff

**Files:**
- Modify: `utils/notificationRouting.ts` (tenant branch, after the `rent_payment` block)

- [ ] **Step 1: Route tenant notices home**

After
```ts
  if (type === 'rent_payment') {
    go('/pay-rent');
    return true;
  }
```
add:
```ts
  // Landlord notice: it's shown as a banner on the tenant home screen.
  if (type === 'tenant_notice') {
    go('/(tabs)/tenant-dashboard');
    return true;
  }
```

- [ ] **Step 2: Full check**
  - Re-run the Task 1 test.
  - Run `npx tsc --noEmit -p .` and compare its error count with the count before this
    work. Only previously existing errors may remain.
  - Run `npx eslint` on every touched file.

- [ ] **Step 3: Handoff to the user**
  - Run order: run `20261215000400_tenant_notices.sql` in the Supabase SQL editor, then
    reload Metro (`r`).
  - After they confirm, run read-only checks:
    - the five functions and two tables exist;
    - RLS is enabled;
    - grants are correct (`authenticated` can execute; `anon` cannot);
    - `_my_tenancies` cannot be executed by `authenticated`.
  - Manual script:
    1. Ghost sees no rent banner (paid ahead).
    2. The landlord opens Ghost → Notice → Warning "Test", then Critical.
    3. Ghost sees the Critical at the top and the Warning below it. Ghost hides the Warning.
    4. The landlord's tenant page shows "Hidden by tenant".
    5. Property page → Post to all tenants → "Sent to 1 of 1", then Remove it. It
       disappears for Ghost.
