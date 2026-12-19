-- Let tenants (and approved applicants) message their property manager as well as
-- their landlord.
--
-- property_collaborators RLS only lets the landlord and the manager read rows, so a
-- tenant can't see who manages their home. This read-only SECURITY DEFINER function
-- returns the active manager(s) for the given properties, and only for properties
-- the caller is actually connected to:
--   * an active tenant_property_links row for one of the caller's tenant records
--     (links point at tenants.id; a tenant record is the caller's by tenants.user_id or
--     by email), or
--   * a tenants row for the property that is the caller's (same match), or
--   * an application by the caller that has reached approval.
-- It changes no data and adds no table access beyond the manager's public profile fields
-- (name, email, avatar), which every authenticated user can already read from profiles.

create or replace function public.get_property_managers_for_tenant(p_property_ids uuid[])
returns table (property_id uuid, manager_id uuid, full_name text, email text, avatar_url text)
language sql
stable
security definer
set search_path = public
as $$
  select pc.property_id, pc.manager_id, pr.full_name, pr.email, pr.avatar_url
  from property_collaborators pc
  join profiles pr on pr.id = pc.manager_id
  where pc.status = 'active'
    and pc.property_id = any (p_property_ids)
    and (
      exists (
        select 1 from tenant_property_links l
        join tenants t on t.id = l.tenant_id
        where l.property_id = pc.property_id
          and l.status = 'active'
          and (t.user_id = auth.uid() or lower(t.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
      )
      or exists (
        select 1 from tenants t
        where t.property_id = pc.property_id
          and (t.user_id = auth.uid() or lower(t.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
      )
      or exists (
        select 1 from applications a
        where a.property_id = pc.property_id
          and a.user_id = auth.uid()
          and a.status in ('approved', 'lease_ready', 'lease_sent', 'lease_signed', 'move_in_approved')
      )
    );
$$;

revoke all on function public.get_property_managers_for_tenant(uuid[]) from public, anon;
grant execute on function public.get_property_managers_for_tenant(uuid[]) to authenticated;
