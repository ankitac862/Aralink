-- ============================================================================
-- Property managers, phase 1: the landlord assigns, changes or removes a property
-- manager per property, by name + email. A manager can add a property for a registered
-- landlord. Read helpers feed Property Detail and the manager's Profile.
-- Spec: docs/superpowers/specs/2026-12-16-property-managers-design.md
--
-- Builds on what's already live: property_collaborators, archive_property_collaborators,
-- create_property_with_link (base schema). No table or policy changes. Safe to run more
-- than once.
-- ============================================================================

do $$
begin
  if to_regprocedure('public.create_property_with_link(uuid,text,uuid,uuid,text,text,text,text,text,text,text,text,text,text,boolean,text,text[],boolean,numeric,jsonb)') is null then
    raise exception 'public.create_property_with_link is missing: this migration builds on it';
  end if;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Internal helpers (not callable by app users)
-- ─────────────────────────────────────────────────────────────────────────────
-- "  Max   MANAGER " → "max manager"
create or replace function public._norm_name(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g'));
$$;

-- The account of the given type (manager / landlord) with this email, if any. Uses the
-- profile email, falling back to the login email. full_name is null when it's blank.
create or replace function public._find_account(p_email text, p_type text)
returns table (id uuid, full_name text, email text)
language sql
stable
security definer
set search_path = public
as $$
  select pr.id,
         nullif(btrim(pr.full_name), ''),
         coalesce(nullif(btrim(pr.email), ''), u.email::text)
    from profiles pr
    left join auth.users u on u.id = pr.id
   where pr.user_type = p_type
     and btrim(coalesce(p_email, '')) <> ''
     and (lower(btrim(pr.email)) = lower(btrim(p_email)) or lower(u.email::text) = lower(btrim(p_email)))
   order by pr.id
   limit 1;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Landlord: assign / change the manager of one property
-- ─────────────────────────────────────────────────────────────────────────────
-- One manager per property: any other active manager is archived and removed. Assigning
-- the current manager again changes nothing (changed = false, no notification).
create or replace function public.assign_property_manager(
  p_property_id   uuid,
  p_manager_name  text,
  p_manager_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_owner    uuid;
  v_label    text;
  v_landlord text;
  v_mgr      record;
  v_prev     uuid[];
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  select p.user_id, coalesce(nullif(btrim(p.name), ''), nullif(btrim(p.address1), ''), 'a property')
    into v_owner, v_label
    from properties p
   where p.id = p_property_id;
  if not found then
    raise exception 'property not found' using errcode = 'P0002';
  end if;
  if v_owner is distinct from v_uid then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select * into v_mgr from _find_account(p_manager_email, 'manager');
  if v_mgr.id is null then
    raise exception 'manager not found' using errcode = 'P0002';
  end if;
  if v_mgr.full_name is not null and _norm_name(p_manager_name) <> _norm_name(v_mgr.full_name) then
    raise exception 'name does not match' using errcode = '22023';
  end if;

  select coalesce(array_agg(pc.manager_id order by pc.created_at), '{}')
    into v_prev
    from property_collaborators pc
   where pc.property_id = p_property_id and pc.status = 'active' and pc.manager_id <> v_mgr.id;

  if cardinality(v_prev) = 0 and exists (
    select 1 from property_collaborators pc
     where pc.property_id = p_property_id and pc.manager_id = v_mgr.id and pc.status = 'active'
  ) then
    return jsonb_build_object(
      'manager_id', v_mgr.id,
      'manager_name', coalesce(v_mgr.full_name, nullif(btrim(p_manager_name), '')),
      'previous_manager_ids', '[]'::jsonb,
      'changed', false
    );
  end if;

  -- Replace: archive + remove any other active manager first.
  insert into archive_property_collaborators (
    id, property_id, landlord_id, manager_id, status, created_by,
    created_at, updated_at, deleted_at, deleted_by
  )
  select id, property_id, landlord_id, manager_id, status, created_by,
         created_at, updated_at, now(), v_uid
    from property_collaborators
   where property_id = p_property_id and status = 'active' and manager_id <> v_mgr.id;

  delete from property_collaborators
   where property_id = p_property_id and status = 'active' and manager_id <> v_mgr.id;

  insert into property_collaborators (property_id, landlord_id, manager_id, status, created_by)
  values (p_property_id, v_uid, v_mgr.id, 'active', v_uid)
  on conflict (property_id, manager_id)
  do update set status = 'active', landlord_id = excluded.landlord_id, updated_at = now();

  update properties
     set property_manager_name = coalesce(v_mgr.full_name, nullif(btrim(p_manager_name), '')),
         updated_at = now()
   where id = p_property_id;

  select coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'your landlord')
    into v_landlord
    from profiles pr
   where pr.id = v_uid;

  insert into notifications (user_id, type, title, message, related_id, data)
  values (v_mgr.id, 'manager_assigned', 'New property to manage',
          v_label || ' · from ' || coalesce(v_landlord, 'your landlord'),
          p_property_id, jsonb_build_object('propertyId', p_property_id));

  insert into notifications (user_id, type, title, message, related_id, data)
  select m, 'manager_removed', 'Removed as property manager', v_label, p_property_id, '{}'::jsonb
    from unnest(v_prev) as m;

  return jsonb_build_object(
    'manager_id', v_mgr.id,
    'manager_name', coalesce(v_mgr.full_name, nullif(btrim(p_manager_name), '')),
    'previous_manager_ids', to_jsonb(v_prev),
    'changed', true
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Landlord: remove the manager of one property
-- ─────────────────────────────────────────────────────────────────────────────
-- Returns the removed managers' ids (empty when there was none).
create or replace function public.remove_property_manager(p_property_id uuid)
returns uuid[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_owner uuid;
  v_label text;
  v_ids   uuid[];
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  select p.user_id, coalesce(nullif(btrim(p.name), ''), nullif(btrim(p.address1), ''), 'a property')
    into v_owner, v_label
    from properties p
   where p.id = p_property_id;
  if not found then
    raise exception 'property not found' using errcode = 'P0002';
  end if;
  if v_owner is distinct from v_uid then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select coalesce(array_agg(pc.manager_id order by pc.created_at), '{}')
    into v_ids
    from property_collaborators pc
   where pc.property_id = p_property_id and pc.status = 'active';

  insert into archive_property_collaborators (
    id, property_id, landlord_id, manager_id, status, created_by,
    created_at, updated_at, deleted_at, deleted_by
  )
  select id, property_id, landlord_id, manager_id, status, created_by,
         created_at, updated_at, now(), v_uid
    from property_collaborators
   where property_id = p_property_id and status = 'active';

  delete from property_collaborators
   where property_id = p_property_id and status = 'active';

  update properties set property_manager_name = null, updated_at = now()
   where id = p_property_id;

  insert into notifications (user_id, type, title, message, related_id, data)
  select m, 'manager_removed', 'Removed as property manager', v_label, p_property_id, '{}'::jsonb
    from unnest(v_ids) as m;

  return v_ids;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Manager: add a property for a registered landlord
-- ─────────────────────────────────────────────────────────────────────────────
-- p_property keys: address1, address2, city, state, zip_code, country, property_type,
-- rent_complete_property, description, photos (array), parking_included, rent_amount,
-- utilities (object). The same address + type already on the landlord's account is linked
-- instead of duplicated (create_property_with_link does that), unless it already has a
-- different manager.
create or replace function public.create_property_for_landlord(
  p_landlord_name  text,
  p_landlord_email text,
  p_property       jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_me_type  text;
  v_me_name  text;
  v_ll       record;
  v_p        jsonb := coalesce(p_property, '{}'::jsonb);
  v_addr     text := btrim(coalesce(p_property ->> 'address1', ''));
  v_type     text := coalesce(nullif(btrim(p_property ->> 'property_type'), ''), 'single_unit');
  v_existing uuid;
  v_result   jsonb;
  v_pid      uuid;
  v_was      boolean;
  v_label    text;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  select pr.user_type, coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'Your property manager')
    into v_me_type, v_me_name
    from profiles pr
   where pr.id = v_uid;
  if v_me_type is distinct from 'manager' then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select * into v_ll from _find_account(p_landlord_email, 'landlord');
  if v_ll.id is null then
    raise exception 'landlord not found' using errcode = 'P0002';
  end if;
  if v_ll.full_name is not null and _norm_name(p_landlord_name) <> _norm_name(v_ll.full_name) then
    raise exception 'name does not match' using errcode = '22023';
  end if;
  if v_addr = '' then
    raise exception 'address required' using errcode = '22023';
  end if;

  -- Same matching rule as create_property_with_link.
  select p.id into v_existing
    from properties p
   where p.user_id = v_ll.id
     and lower(regexp_replace(trim(p.address1), '\s+', ' ', 'g')) = lower(regexp_replace(v_addr, '\s+', ' ', 'g'))
     and p.property_type = v_type
   limit 1;
  if v_existing is not null and exists (
    select 1 from property_collaborators pc
     where pc.property_id = v_existing and pc.status = 'active' and pc.manager_id <> v_uid
  ) then
    raise exception 'already managed' using errcode = '23505';
  end if;

  v_result := create_property_with_link(
    p_created_by             => v_uid,
    p_created_by_role        => 'manager',
    p_landlord_id            => v_ll.id,
    p_manager_id             => v_uid,
    p_landlord_name          => coalesce(v_ll.full_name, nullif(btrim(p_landlord_name), '')),
    p_manager_name           => v_me_name,
    p_name                   => nullif(btrim(v_p ->> 'name'), ''),
    p_address1               => v_addr,
    p_address2               => nullif(btrim(v_p ->> 'address2'), ''),
    p_city                   => coalesce(btrim(v_p ->> 'city'), ''),
    p_state                  => coalesce(btrim(v_p ->> 'state'), ''),
    p_zip_code               => coalesce(btrim(v_p ->> 'zip_code'), ''),
    p_country                => coalesce(nullif(btrim(v_p ->> 'country'), ''), 'Canada'),
    p_property_type          => v_type,
    p_rent_complete_property => (v_p ->> 'rent_complete_property')::boolean,
    p_description            => nullif(btrim(v_p ->> 'description'), ''),
    p_photos                 => case when jsonb_typeof(v_p -> 'photos') = 'array'
                                     then array(select jsonb_array_elements_text(v_p -> 'photos'))
                                     else null end,
    p_parking_included       => (v_p ->> 'parking_included')::boolean,
    p_rent_amount            => nullif(btrim(v_p ->> 'rent_amount'), '')::numeric,
    p_utilities              => case when jsonb_typeof(v_p -> 'utilities') = 'object'
                                     then v_p -> 'utilities' else null end
  );

  v_pid := (v_result ->> 'property_id')::uuid;
  v_was := coalesce((v_result ->> 'was_existing')::boolean, false);

  update properties set property_manager_name = v_me_name, updated_at = now()
   where id = v_pid;

  select coalesce(nullif(btrim(p.name), ''), nullif(btrim(p.address1), ''), 'a property')
    into v_label
    from properties p
   where p.id = v_pid;

  insert into notifications (user_id, type, title, message, related_id, data)
  values (v_ll.id, 'manager_added_property', 'Property added by your manager',
          v_me_name || case when v_was then ' is now managing ' else ' added ' end || v_label,
          v_pid, jsonb_build_object('propertyId', v_pid));

  return jsonb_build_object('property_id', v_pid, 'was_existing', v_was, 'landlord_id', v_ll.id);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Reads
-- ─────────────────────────────────────────────────────────────────────────────
-- Landlord + current manager of a property, for its owner or its active manager.
create or replace function public.get_property_people(p_property_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_owner   uuid;
  v_ll_name text;
  v_ll      jsonb;
  v_mgr     jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  select p.user_id, nullif(btrim(p.landlord_name), '')
    into v_owner, v_ll_name
    from properties p
   where p.id = p_property_id;
  if not found then
    raise exception 'property not found' using errcode = 'P0002';
  end if;
  if v_owner is distinct from v_uid and not exists (
    select 1 from property_collaborators pc
     where pc.property_id = p_property_id and pc.manager_id = v_uid and pc.status = 'active'
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select jsonb_build_object(
           'id', pr.id,
           'name', coalesce(nullif(btrim(pr.full_name), ''), v_ll_name),
           'email', coalesce(nullif(btrim(pr.email), ''), u.email::text))
    into v_ll
    from profiles pr
    left join auth.users u on u.id = pr.id
   where pr.id = v_owner;

  select jsonb_build_object(
           'id', pc.manager_id,
           'name', nullif(btrim(pr.full_name), ''),
           'email', coalesce(nullif(btrim(pr.email), ''), u.email::text))
    into v_mgr
    from property_collaborators pc
    left join profiles pr on pr.id = pc.manager_id
    left join auth.users u on u.id = pc.manager_id
   where pc.property_id = p_property_id and pc.status = 'active'
   order by pc.created_at desc
   limit 1;

  return jsonb_build_object('is_owner', v_owner = v_uid, 'landlord', v_ll, 'manager', v_mgr);
end;
$$;

-- The caller's managed properties with their landlords (manager Profile).
create or replace function public.get_my_managed_properties()
returns table (
  property_id    uuid,
  label          text,
  area           text,
  landlord_id    uuid,
  landlord_name  text,
  landlord_email text,
  since          timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select p.id,
         coalesce(nullif(btrim(p.name), ''), nullif(btrim(p.address1), ''), 'Property'),
         nullif(concat_ws(', ', nullif(btrim(p.city), ''), nullif(btrim(p.state), '')), ''),
         p.user_id,
         coalesce(nullif(btrim(lp.full_name), ''), nullif(btrim(p.landlord_name), ''), lp.email),
         coalesce(nullif(btrim(lp.email), ''), lu.email::text),
         pc.created_at
    from property_collaborators pc
    join properties p on p.id = pc.property_id
    left join profiles lp on lp.id = p.user_id
    left join auth.users lu on lu.id = p.user_id
   where auth.uid() is not null
     and pc.manager_id = auth.uid()
     and pc.status = 'active'
   order by 2;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Grants
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on function public._norm_name(text) from public, anon, authenticated;
revoke all on function public._find_account(text, text) from public, anon, authenticated;
revoke all on function public.assign_property_manager(uuid, text, text) from public, anon;
revoke all on function public.remove_property_manager(uuid) from public, anon;
revoke all on function public.create_property_for_landlord(text, text, jsonb) from public, anon;
revoke all on function public.get_property_people(uuid) from public, anon;
revoke all on function public.get_my_managed_properties() from public, anon;

grant execute on function public.assign_property_manager(uuid, text, text) to authenticated;
grant execute on function public.remove_property_manager(uuid) to authenticated;
grant execute on function public.create_property_for_landlord(text, text, jsonb) to authenticated;
grant execute on function public.get_property_people(uuid) to authenticated;
grant execute on function public.get_my_managed_properties() to authenticated;
