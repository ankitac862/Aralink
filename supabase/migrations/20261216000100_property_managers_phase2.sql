-- Property managers, phase 2: managers work on the properties they manage.
--
-- Run AFTER 20261216000000_property_managers.sql. Safe to run more than once.
--
-- 1. co_tenants: managers can view, add, edit and remove co-tenants on
--    properties they manage. The landlord and tenant policies stay as they are.
-- 2. lease_documents: managers can view, update and remove lease files for
--    leases on properties they manage. Uploading already works for anyone
--    (the "Users can create lease documents" policy checks uploaded_by only).
-- 3. maintenance_requests.manager_insert: a manager can only log a request
--    for a property they manage. Today it accepts any property.
-- 4. archive_and_delete_unit / _subunit / _tenant: today anyone, even signed
--    out, can call these and delete any unit, room or tenant. Each original
--    is renamed to _archive_and_delete_*_impl (body untouched, no longer
--    callable by app users) and the old name becomes a wrapper that checks
--    the caller first. Same names and arguments, so the app needs no change.
--
-- Uses public._can_manage_property(uuid) (from 20261215000400_tenant_notices.sql):
-- true for the property's owner or an active manager on it.

do $$
begin
  if to_regprocedure('public._can_manage_property(uuid)') is null then
    raise exception 'public._can_manage_property(uuid) is missing. Run 20261215000400_tenant_notices.sql first.';
  end if;
  if to_regclass('public.property_collaborators') is null then
    raise exception 'public.property_collaborators is missing. Run the earlier property manager migrations first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. co_tenants
-- ---------------------------------------------------------------------------
drop policy if exists "Managers can view co-tenants for managed properties" on public.co_tenants;
create policy "Managers can view co-tenants for managed properties" on public.co_tenants
  for select to authenticated
  using (public._can_manage_property(property_id));

drop policy if exists "Managers can create co-tenants for managed properties" on public.co_tenants;
create policy "Managers can create co-tenants for managed properties" on public.co_tenants
  for insert to authenticated
  with check (public._can_manage_property(property_id));

drop policy if exists "Managers can update co-tenants for managed properties" on public.co_tenants;
create policy "Managers can update co-tenants for managed properties" on public.co_tenants
  for update to authenticated
  using (public._can_manage_property(property_id))
  with check (public._can_manage_property(property_id));

drop policy if exists "Managers can delete co-tenants for managed properties" on public.co_tenants;
create policy "Managers can delete co-tenants for managed properties" on public.co_tenants
  for delete to authenticated
  using (public._can_manage_property(property_id));

-- ---------------------------------------------------------------------------
-- 2. lease_documents
-- ---------------------------------------------------------------------------
-- Runs as the definer so the check doesn't depend on the leases read
-- policies (and can't loop through them). Returns only true/false.
create or replace function public._can_manage_lease_property(p_lease_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from leases l
    where l.id = p_lease_id
      and l.property_id is not null
      and public._can_manage_property(l.property_id)
  );
$$;
revoke all on function public._can_manage_lease_property(uuid) from public, anon;
grant execute on function public._can_manage_lease_property(uuid) to authenticated;

drop policy if exists "Managers can view lease documents for managed properties" on public.lease_documents;
create policy "Managers can view lease documents for managed properties" on public.lease_documents
  for select to authenticated
  using (public._can_manage_lease_property(lease_id));

drop policy if exists "Managers can update lease documents for managed properties" on public.lease_documents;
create policy "Managers can update lease documents for managed properties" on public.lease_documents
  for update to authenticated
  using (public._can_manage_lease_property(lease_id))
  with check (public._can_manage_lease_property(lease_id));

drop policy if exists "Managers can delete lease documents for managed properties" on public.lease_documents;
create policy "Managers can delete lease documents for managed properties" on public.lease_documents
  for delete to authenticated
  using (public._can_manage_lease_property(lease_id));

-- ---------------------------------------------------------------------------
-- 3. maintenance_requests: manager_insert
-- ---------------------------------------------------------------------------
drop policy if exists manager_insert on public.maintenance_requests;
create policy manager_insert on public.maintenance_requests
  for insert to authenticated
  with check (
    (auth.uid() = created_by_id)
    and ((created_by_role)::text = 'manager')
    and public._can_manage_property(property_id)
  );

-- ---------------------------------------------------------------------------
-- 4. Delete functions: rename the originals, put a checked wrapper in front
-- ---------------------------------------------------------------------------
do $$
begin
  -- Rename only on the first run. On a re-run the _impl already exists and
  -- the public name is the wrapper, which must not be renamed over it.
  if to_regprocedure('public._archive_and_delete_unit_impl(uuid, uuid)') is null then
    if to_regprocedure('public.archive_and_delete_unit(uuid, uuid)') is null then
      raise exception 'public.archive_and_delete_unit(uuid, uuid) is missing.';
    end if;
    alter function public.archive_and_delete_unit(uuid, uuid) rename to _archive_and_delete_unit_impl;
  end if;

  if to_regprocedure('public._archive_and_delete_subunit_impl(uuid, uuid)') is null then
    if to_regprocedure('public.archive_and_delete_subunit(uuid, uuid)') is null then
      raise exception 'public.archive_and_delete_subunit(uuid, uuid) is missing.';
    end if;
    alter function public.archive_and_delete_subunit(uuid, uuid) rename to _archive_and_delete_subunit_impl;
  end if;

  if to_regprocedure('public._archive_and_delete_tenant_impl(uuid, uuid)') is null then
    if to_regprocedure('public.archive_and_delete_tenant(uuid, uuid)') is null then
      raise exception 'public.archive_and_delete_tenant(uuid, uuid) is missing.';
    end if;
    alter function public.archive_and_delete_tenant(uuid, uuid) rename to _archive_and_delete_tenant_impl;
  end if;
end $$;

revoke all on function public._archive_and_delete_unit_impl(uuid, uuid) from public, anon, authenticated;
revoke all on function public._archive_and_delete_subunit_impl(uuid, uuid) from public, anon, authenticated;
revoke all on function public._archive_and_delete_tenant_impl(uuid, uuid) from public, anon, authenticated;

create or replace function public.archive_and_delete_unit(p_unit_id uuid, p_deleted_by uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_property uuid;
begin
  if auth.uid() is null or auth.uid() is distinct from p_deleted_by then
    raise exception 'not_authorized';
  end if;

  select u.property_id into v_property from units u where u.id = p_unit_id;
  if not found then
    return; -- already gone
  end if;
  if v_property is null or not public._can_manage_property(v_property) then
    raise exception 'not_authorized';
  end if;

  perform public._archive_and_delete_unit_impl(p_unit_id, p_deleted_by);
end;
$$;

create or replace function public.archive_and_delete_subunit(p_subunit_id uuid, p_deleted_by uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_property uuid;
begin
  if auth.uid() is null or auth.uid() is distinct from p_deleted_by then
    raise exception 'not_authorized';
  end if;

  select u.property_id into v_property
  from sub_units s
  left join units u on u.id = s.unit_id
  where s.id = p_subunit_id;
  if not found then
    return; -- already gone
  end if;
  if v_property is null or not public._can_manage_property(v_property) then
    raise exception 'not_authorized';
  end if;

  perform public._archive_and_delete_subunit_impl(p_subunit_id, p_deleted_by);
end;
$$;

create or replace function public.archive_and_delete_tenant(p_tenant_id uuid, p_deleted_by uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant record;
  v_allowed boolean;
begin
  if auth.uid() is null or auth.uid() is distinct from p_deleted_by then
    raise exception 'not_authorized';
  end if;

  select t.id, t.user_id, t.property_id into v_tenant from tenants t where t.id = p_tenant_id;
  if not found then
    return; -- already gone
  end if;

  -- Allowed when the caller owns or manages any property the tenant is at.
  v_allowed :=
    (v_tenant.property_id is not null and public._can_manage_property(v_tenant.property_id))
    or exists (
      select 1 from tenant_property_links l
      where l.tenant_id = p_tenant_id
        and l.property_id is not null
        and public._can_manage_property(l.property_id)
    );

  -- Or: the caller created the record and none of its properties exist any
  -- more (an orphan left behind), so nobody else could clean it up.
  if not v_allowed and v_tenant.user_id = auth.uid() then
    v_allowed := not exists (
      select 1 from properties p
      where p.id = v_tenant.property_id
         or p.id in (select l.property_id from tenant_property_links l where l.tenant_id = p_tenant_id)
    );
  end if;

  if not v_allowed then
    raise exception 'not_authorized';
  end if;

  perform public._archive_and_delete_tenant_impl(p_tenant_id, p_deleted_by);
end;
$$;

revoke all on function public.archive_and_delete_unit(uuid, uuid) from public, anon;
revoke all on function public.archive_and_delete_subunit(uuid, uuid) from public, anon;
revoke all on function public.archive_and_delete_tenant(uuid, uuid) from public, anon;
grant execute on function public.archive_and_delete_unit(uuid, uuid) to authenticated;
grant execute on function public.archive_and_delete_subunit(uuid, uuid) to authenticated;
grant execute on function public.archive_and_delete_tenant(uuid, uuid) to authenticated;
