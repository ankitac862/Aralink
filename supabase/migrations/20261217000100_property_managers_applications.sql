-- ============================================================
-- Property managers, phase 3: applications and applicants
--
-- 1. Fixes the applicants policy "Applicants can view their own record". It read auth.users,
--    which signed-in users can't read, so every select on applicants failed with
--    "permission denied for table users", for landlords too. It now compares the email in the
--    caller's sign-in token (auth.jwt()), which Supabase copies from auth.users. Same rule,
--    no failure.
--
-- 2. Lets a property manager read and update applications and applicants on the properties
--    they manage, so they can review applications, approve or reject them, and use
--    "Add as tenant". Managers still can't delete an application. For applicants they may
--    only remove invite leftovers (status invited, pending or rejected), which approving an
--    application cleans up, as it does for landlords.
--
-- Landlords' and tenants' access is unchanged: these policies only add rows for managers.
-- Requires 20261216000000_property_managers.sql. Safe to run more than once.
-- ============================================================

do $$
begin
  if to_regprocedure('public._can_manage_property(uuid)') is null then
    raise exception 'public._can_manage_property is missing: run 20261216000000_property_managers.sql first';
  end if;
end $$;

-- 1. applicants: own-record policy without auth.users ------------------------------------------

drop policy if exists "Applicants can view their own record" on public.applicants;
create policy "Applicants can view their own record" on public.applicants
  for select
  using (email = (auth.jwt() ->> 'email'));

-- 2. applicants: managers ---------------------------------------------------------------------

drop policy if exists "Managers can view applicants for managed properties" on public.applicants;
create policy "Managers can view applicants for managed properties" on public.applicants
  for select to authenticated
  using (property_id is not null and public._can_manage_property(property_id));

drop policy if exists "Managers can update applicants for managed properties" on public.applicants;
create policy "Managers can update applicants for managed properties" on public.applicants
  for update to authenticated
  using (property_id is not null and public._can_manage_property(property_id))
  with check (property_id is not null and public._can_manage_property(property_id));

drop policy if exists "Managers can clear invite leftovers for managed properties" on public.applicants;
create policy "Managers can clear invite leftovers for managed properties" on public.applicants
  for delete to authenticated
  using (
    property_id is not null
    and public._can_manage_property(property_id)
    and status in ('invited', 'pending', 'rejected')
  );

-- 3. applications: managers -------------------------------------------------------------------

drop policy if exists "Managers can view applications for managed properties" on public.applications;
create policy "Managers can view applications for managed properties" on public.applications
  for select to authenticated
  using (property_id is not null and public._can_manage_property(property_id));

drop policy if exists "Managers can update applications for managed properties" on public.applications;
create policy "Managers can update applications for managed properties" on public.applications
  for update to authenticated
  using (property_id is not null and public._can_manage_property(property_id))
  with check (property_id is not null and public._can_manage_property(property_id));
