-- ============================================================
-- Property managers, phase 3: copy managers on landlord alerts
--
-- Alerts that a tenant or applicant sends the landlord (new maintenance request, move-in
-- date change, lease rejected, new application) are sent from the app, one recipient at a
-- time. Tenants and applicants can't read property_collaborators, so the app couldn't find
-- the property's managers to copy them in.
--
-- get_property_manager_ids returns the ids of a property's active managers, and only to
-- someone with a reason to contact them: the owner, a manager of it, a tenant there (the
-- same test as get_property_managers_for_tenant), or anyone who has applied for it.
-- Everyone else gets no rows. It returns ids only, no names or emails.
--
-- Read-only; changes no existing function or policy. Requires
-- 20261216000000_property_managers.sql. Safe to run more than once.
-- ============================================================

do $$
begin
  if to_regprocedure('public._can_manage_property(uuid)') is null then
    raise exception 'public._can_manage_property is missing: run 20261216000000_property_managers.sql first';
  end if;
end $$;

create or replace function public.get_property_manager_ids(p_property_id uuid)
returns table (manager_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select distinct pc.manager_id
  from property_collaborators pc
  where pc.property_id = p_property_id
    and pc.status = 'active'
    and auth.uid() is not null
    and (
      -- the owner, or one of its managers
      public._can_manage_property(p_property_id)
      -- a tenant there
      or exists (
        select 1 from tenant_property_links l
        join tenants t on t.id = l.tenant_id
        where l.property_id = p_property_id
          and l.status = 'active'
          and (t.user_id = auth.uid() or lower(t.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
      )
      or exists (
        select 1 from tenants t
        where t.property_id = p_property_id
          and (t.user_id = auth.uid() or lower(t.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
      )
      -- anyone who has applied for it
      or exists (
        select 1 from applications a
        where a.property_id = p_property_id and a.user_id = auth.uid()
      )
    );
$$;

revoke all on function public.get_property_manager_ids(uuid) from public, anon;
grant execute on function public.get_property_manager_ids(uuid) to authenticated;

comment on function public.get_property_manager_ids(uuid) is
  'Active manager ids of a property, for copying them on alerts. Only returns rows to its owner, its managers, its tenants and its applicants.';
