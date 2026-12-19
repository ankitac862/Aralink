-- Move-in activation that runs on the server, so it no longer depends on the tenant opening the app.
--
-- On/after the move-in date (tenant_property_links.link_start_date, Toronto time) this:
--   1. activates the pending tenant record + property link (same rules as the app's
--      activateScheduledTenancyForUser: the user's other active tenancies are closed),
--   2. flips the matching lease from 'signed_pending_move_in' to 'active'.
-- Landlord "Activate Lease" button still works for early move-ins.
-- Runs every hour (5 past) so it is DST-safe; the Toronto date decides what is due.

create extension if not exists pg_cron with schema pg_catalog;

create or replace function public.activate_due_tenancies()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/Toronto')::date;
  r record;
  v_count integer := 0;
begin
  for r in
    select l.id as link_id, l.tenant_id, t.user_id
    from tenant_property_links l
    join tenants t on t.id = l.tenant_id
    where l.status = 'pending_invite'
      and l.link_start_date <= v_today
      and t.user_id is not null
    order by l.link_start_date, l.created_at
  loop
    -- Close this user's other active tenancies (mirrors the app logic).
    update tenant_property_links
       set status = 'removed',
           link_end_date = greatest(link_start_date, v_today),
           updated_at = now()
     where status = 'active'
       and tenant_id in (select id from tenants where user_id = r.user_id and id <> r.tenant_id);

    update tenants
       set status = 'inactive', updated_at = now()
     where user_id = r.user_id and id <> r.tenant_id and status = 'active';

    update tenant_property_links
       set status = 'active', updated_at = now()
     where id = r.link_id;

    update tenants
       set status = 'active', updated_at = now()
     where id = r.tenant_id;

    v_count := v_count + 1;
  end loop;

  -- Leases whose tenant has moved in (link active, start date reached) become Active.
  update leases le
     set status = 'active', updated_at = now()
   where le.status = 'signed_pending_move_in'
     and le.tenant_id is not null
     and exists (
       select 1 from tenant_property_links l
        where l.tenant_id = le.tenant_id
          and l.property_id = le.property_id
          and l.status = 'active'
          and l.link_start_date <= v_today
     );

  return v_count;
end;
$$;

-- Only the scheduler (postgres) may run it; not callable from the app.
revoke all on function public.activate_due_tenancies() from public, anon, authenticated;

-- Every hour at :05. Re-running this file just updates the same named job.
select cron.schedule(
  'activate-due-tenancies',
  '5 * * * *',
  $cron$select public.activate_due_tenancies();$cron$
);

-- Catch up anything already due right now.
select public.activate_due_tenancies();
