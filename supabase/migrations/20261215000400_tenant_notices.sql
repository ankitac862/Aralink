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
