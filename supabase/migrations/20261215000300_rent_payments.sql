-- Pay rent: tenants report rent they paid (e-Transfer or outside the app); the landlord or
-- an active property manager checks their bank and approves it. Only approval creates the
-- paid rent income row in `transactions`, so Accounting totals are unaffected until then.
-- Design: docs/superpowers/specs/2026-12-15-pay-rent-design.md
--
-- Safe to re-run. Changes no existing rows.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Per-property e-Transfer email (where tenants send rent)
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.properties add column if not exists etransfer_email text;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Tenant-reported payments
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.rent_payments (
  id               uuid primary key default gen_random_uuid(),
  tenant_user_id   uuid not null references auth.users(id) on delete cascade,
  tenant_record_id uuid references public.tenants(id) on delete set null,
  property_id      uuid not null references public.properties(id) on delete cascade,
  unit_id          uuid references public.units(id) on delete set null,
  sub_unit_id      uuid references public.sub_units(id) on delete set null,
  lease_id         uuid references public.leases(id) on delete set null,
  amount           numeric(12,2) not null check (amount > 0),
  paid_on          date not null,
  method           text not null check (method in ('etransfer', 'cash', 'cheque', 'other', 'card')),
  note             text,
  status           text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected')),
  review_note      text,
  reviewed_by      uuid references auth.users(id) on delete set null,
  reviewed_at      timestamptz,
  transaction_id   uuid references public.transactions(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists rent_payments_property_status_idx on public.rent_payments (property_id, status);
create index if not exists rent_payments_tenant_user_idx    on public.rent_payments (tenant_user_id, created_at desc);
create index if not exists rent_payments_tenant_record_idx  on public.rent_payments (tenant_record_id);

-- Owner of the property, or an active manager of it.
create or replace function public._can_review_rent_payment(p_property_id uuid)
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

-- Reads only: the submitting tenant, the owner and active managers. All writes go through
-- the two functions below (no INSERT/UPDATE/DELETE policies on purpose).
alter table public.rent_payments enable row level security;

drop policy if exists rent_payments_select on public.rent_payments;
create policy rent_payments_select on public.rent_payments
  for select to authenticated
  using (tenant_user_id = auth.uid() or public._can_review_rent_payment(property_id));

revoke insert, update, delete on public.rent_payments from anon, authenticated;
grant select on public.rent_payments to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Tenant: report a payment
-- ─────────────────────────────────────────────────────────────────────────────
-- The tenancy is resolved here, the same way the tenant home screen does it:
-- tenant record (tenants.user_id = caller, or the caller's email) -> active
-- tenant_property_links row (whose tenant_id is tenants.id). The caller may not own the
-- property. Card payments are reserved for the Stripe integration.
create or replace function public.submit_rent_payment(
  p_amount numeric,
  p_paid_on date,
  p_method text,
  p_note text default null,
  p_property_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_email    text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_today    date := (now() at time zone 'America/Toronto')::date;
  v_amount   numeric(12,2) := round(p_amount, 2);
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_link     record;
  v_lease_id uuid;
  v_id       uuid;
  v_name     text;
  v_method   text;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if v_amount is null or v_amount <= 0 or v_amount > 1000000 then
    raise exception 'invalid amount' using errcode = '22023';
  end if;
  if p_method is null or p_method not in ('etransfer', 'cash', 'cheque', 'other') then
    raise exception 'invalid method' using errcode = '22023';
  end if;
  if p_paid_on is null or p_paid_on > v_today or p_paid_on < v_today - 366 then
    raise exception 'invalid date' using errcode = '22023';
  end if;

  select l.property_id, l.unit_id, l.sub_unit_id,
         t.id as tenant_record_id, t.first_name, t.last_name,
         p.user_id as owner_id,
         coalesce(nullif(btrim(p.name), ''), p.address1, 'your property') as property_label
    into v_link
    from tenant_property_links l
    join tenants t    on t.id = l.tenant_id
    join properties p on p.id = l.property_id
   where l.status = 'active'
     and (t.user_id = v_uid or (v_email <> '' and lower(t.email) = v_email))
     and p.user_id is distinct from v_uid
     and (p_property_id is null or l.property_id = p_property_id)
   order by coalesce(t.user_id = v_uid, false) desc, l.created_at desc
   limit 1;

  if not found then
    raise exception 'no active tenancy' using errcode = 'P0002';
  end if;

  select le.id into v_lease_id
    from leases le
   where le.tenant_id = v_link.tenant_record_id
     and le.property_id = v_link.property_id
     and le.status in ('active', 'signed_pending_move_in')
   order by (le.status = 'active') desc, le.created_at desc
   limit 1;

  -- Double-tap guard: same report within 2 minutes returns the existing row.
  select rp.id into v_id
    from rent_payments rp
   where rp.tenant_user_id = v_uid
     and rp.property_id = v_link.property_id
     and rp.amount = v_amount
     and rp.paid_on = p_paid_on
     and rp.method = p_method
     and rp.status = 'submitted'
     and rp.created_at > now() - interval '2 minutes'
   order by rp.created_at desc
   limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into rent_payments (
    tenant_user_id, tenant_record_id, property_id, unit_id, sub_unit_id, lease_id,
    amount, paid_on, method, note
  ) values (
    v_uid, v_link.tenant_record_id, v_link.property_id, v_link.unit_id, v_link.sub_unit_id, v_lease_id,
    v_amount, p_paid_on, p_method, v_note
  )
  returning id into v_id;

  v_name := nullif(btrim(concat_ws(' ', v_link.first_name, v_link.last_name)), '');
  v_method := case p_method
                when 'etransfer' then 'e-Transfer'
                when 'cash' then 'cash'
                when 'cheque' then 'cheque'
                else 'another method'
              end;

  -- Tell the owner and every active manager.
  insert into notifications (user_id, type, title, message, related_id, data)
  select r.uid,
         'rent_payment',
         'Rent payment to verify',
         format('%s says they paid $%s by %s for %s. Check your bank, then approve it in Accounting.',
                coalesce(v_name, 'Your tenant'),
                to_char(v_amount, 'FM999,999,990.00'),
                v_method,
                v_link.property_label),
         v_id,
         jsonb_build_object('rentPaymentId', v_id, 'propertyId', v_link.property_id)
    from (
      select v_link.owner_id as uid
      union
      select pc.manager_id
        from property_collaborators pc
       where pc.property_id = v_link.property_id and pc.status = 'active'
    ) r
   where r.uid is not null and r.uid <> v_uid;

  return v_id;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Landlord / manager: approve or mark not received
-- ─────────────────────────────────────────────────────────────────────────────
-- Approve inserts the paid rent income row into the OWNER's ledger (transactions.user_id
-- = properties.user_id), tagged with tenant, lease, unit and room. Returns the new
-- transaction id on approve, null on reject.
create or replace function public.review_rent_payment(
  p_payment_id uuid,
  p_approve boolean,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_pay    rent_payments%rowtype;
  v_owner  uuid;
  v_txn    uuid;
  v_method text;
  v_amount text;
  v_date   text;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if p_approve is null then
    raise exception 'invalid decision' using errcode = '22023';
  end if;

  select * into v_pay from rent_payments where id = p_payment_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'P0002';
  end if;
  if not public._can_review_rent_payment(v_pay.property_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_pay.status <> 'submitted' then
    raise exception 'already reviewed' using errcode = '22023';
  end if;

  v_method := case v_pay.method
                when 'etransfer' then 'e-Transfer'
                when 'cash' then 'Cash'
                when 'cheque' then 'Cheque'
                when 'card' then 'Card'
                else 'Other'
              end;
  v_amount := to_char(v_pay.amount, 'FM999,999,990.00');
  v_date   := to_char(v_pay.paid_on, 'Mon FMDD, YYYY');

  if p_approve then
    select p.user_id into v_owner from properties p where p.id = v_pay.property_id;

    insert into transactions (
      user_id, property_id, unit_id, subunit_id, tenant_id, lease_id,
      type, category, amount, date, description, status
    ) values (
      v_owner, v_pay.property_id, v_pay.unit_id, v_pay.sub_unit_id, v_pay.tenant_record_id, v_pay.lease_id,
      'income', 'rent', v_pay.amount, v_pay.paid_on, 'Rent payment · ' || v_method, 'paid'
    )
    returning id into v_txn;

    update rent_payments
       set status = 'approved', transaction_id = v_txn, review_note = v_note,
           reviewed_by = v_uid, reviewed_at = now(), updated_at = now()
     where id = v_pay.id;
  else
    update rent_payments
       set status = 'rejected', review_note = v_note,
           reviewed_by = v_uid, reviewed_at = now(), updated_at = now()
     where id = v_pay.id;
  end if;

  insert into notifications (user_id, type, title, message, related_id, data)
  values (
    v_pay.tenant_user_id,
    'rent_payment',
    case when p_approve then 'Rent payment approved' else 'Rent payment not received' end,
    case when p_approve
      then format('Your $%s payment from %s was confirmed.', v_amount, v_date)
      else format('Your landlord couldn''t confirm your $%s payment from %s.%s',
                  v_amount, v_date, coalesce(' Note: ' || v_note, ''))
    end,
    v_pay.id,
    jsonb_build_object('rentPaymentId', v_pay.id, 'propertyId', v_pay.property_id)
  );

  return v_txn;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Grants
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on function public._can_review_rent_payment(uuid) from public, anon;
grant execute on function public._can_review_rent_payment(uuid) to authenticated;

revoke all on function public.submit_rent_payment(numeric, date, text, text, uuid) from public, anon;
grant execute on function public.submit_rent_payment(numeric, date, text, text, uuid) to authenticated;

revoke all on function public.review_rent_payment(uuid, boolean, text) from public, anon;
grant execute on function public.review_rent_payment(uuid, boolean, text) to authenticated;
