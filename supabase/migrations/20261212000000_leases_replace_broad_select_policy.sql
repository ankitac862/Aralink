-- "Authenticated users can view leases" let any signed-in user read every lease
-- (names, rent, documents). Replace it with rules for the people who need access.
--
-- The broad rule was also silently covering tenants whose lease points at their
-- tenants row (tenant_id = tenants.id): "Tenants can view their direct leases"
-- compares tenant_id to auth.uid() and never matches those. Dropping the broad rule
-- alone would hide 3 tenants' leases, hence the first policy below.
--
-- Checked against live data (read-only) before writing: every lease owner (31),
-- property landlord (28), applicant (17) and tenant-row tenant (9) keeps access.
-- Neither the AaraPartner admin area nor Aralink_web reads leases.

create policy "Tenants can view leases for their tenant record" on public.leases for select
  using (tenant_id in (select t.id from public.tenants t where t.user_id = auth.uid()));

create policy "Property owners can view leases on their properties" on public.leases for select
  using (property_id in (select p.id from public.properties p where p.user_id = auth.uid()));

create policy "Managers can view leases on managed properties" on public.leases for select
  using (property_id in (
    select pc.property_id from public.property_collaborators pc
    where pc.manager_id = auth.uid() and pc.status = 'active'
  ));

drop policy "Authenticated users can view leases" on public.leases;
