-- End a lease early.
--
-- The landlord/manager picks an end date:
--   * today or earlier  -> the lease ends now
--   * a future date     -> the lease stays active and an hourly job ends it on that date
-- Ending a lease: lease -> 'terminated'; the tenant's property link -> 'removed' (with an end
-- date); the tenant record -> 'inactive' when they have no other active home; the tenant gets
-- an in-app notification. Nothing is deleted — the lease, PDF and tenant history are kept.
-- Additive only: new nullable columns + new functions + a new cron job.

alter table public.leases
  add column if not exists termination_date date,
  add column if not exists termination_reason text,
  add column if not exists terminated_at timestamptz,
  add column if not exists terminated_by uuid;

-- ---------------------------------------------------------------------------------------------
-- Internal: apply the end of a lease whose termination_date has been set. Not callable by users.
create or replace function public._apply_lease_termination(p_lease_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v record;
begin
  select id, tenant_id, property_id, termination_date, status
    into v
    from public.leases
   where id = p_lease_id
   for update;

  if v.id is null or v.termination_date is null or v.status not in ('active', 'signed_pending_move_in') then
    return;
  end if;

  update public.leases
     set status = 'terminated',
         terminated_at = coalesce(terminated_at, now())
   where id = v.id;

  if v.tenant_id is null then
    return;
  end if;

  -- Close the tenant's home link(s) for this property.
  update public.tenant_property_links k
     set status = 'removed',
         link_end_date = greatest(coalesce(k.link_start_date, v.termination_date), v.termination_date),
         updated_at = now()
   where k.tenant_id = v.tenant_id
     and k.property_id = v.property_id
     and k.status in ('active', 'pending_invite');

  -- Tenant record goes inactive unless they still have another active home.
  update public.tenants t
     set status = 'inactive',
         end_date = v.termination_date,
         updated_at = now()
   where t.id = v.tenant_id
     and not exists (
       select 1 from public.tenant_property_links k2
        where k2.tenant_id = t.id and k2.status = 'active'
     );

  insert into public.notifications (user_id, type, title, message, related_id, data, is_read, created_at)
  select t.user_id,
         'lease',
         'Your lease has ended',
         'Your lease ended on ' || to_char(v.termination_date, 'Mon DD, YYYY') || '. Your landlord can share any next steps with you.',
         v.id,
         jsonb_build_object('leaseId', v.id, 'event', 'lease_ended'),
         false,
         now()
    from public.tenants t
   where t.id = v.tenant_id
     and t.user_id is not null;
end;
$$;

revoke all on function public._apply_lease_termination(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Can the current user manage this lease? (lease creator, property owner, or active manager)
create or replace function public._can_manage_lease(p_lease_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.leases l
      left join public.properties p on p.id = l.property_id
     where l.id = p_lease_id
       and (
         l.user_id = auth.uid()
         or p.user_id = auth.uid()
         or exists (
           select 1 from public.property_collaborators pc
            where pc.property_id = l.property_id
              and pc.manager_id = auth.uid()
              and pc.status = 'active'
         )
       )
  );
$$;

revoke all on function public._can_manage_lease(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Called from the app: end a lease early (now, or schedule a future end date).
create or replace function public.end_lease_early(
  p_lease_id uuid,
  p_end_date date,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/Toronto')::date;
  v record;
begin
  if auth.uid() is null or not public._can_manage_lease(p_lease_id) then
    raise exception 'You do not have permission to end this lease.';
  end if;

  if p_end_date is null then
    raise exception 'Choose the date the lease should end.';
  end if;

  select id, status, expiry_date, tenant_id into v
    from public.leases where id = p_lease_id for update;

  if v.status not in ('active', 'signed_pending_move_in') then
    raise exception 'Only an active or signed lease can be ended early.';
  end if;

  if v.expiry_date is not null and v.expiry_date < date '9999-01-01' and p_end_date >= v.expiry_date then
    raise exception 'That date is on or after the lease''s own end date (%). Choose an earlier date.', to_char(v.expiry_date, 'Mon DD, YYYY');
  end if;

  update public.leases
     set termination_date = p_end_date,
         termination_reason = nullif(btrim(coalesce(p_reason, '')), ''),
         terminated_by = auth.uid()
   where id = p_lease_id;

  if p_end_date <= v_today then
    perform public._apply_lease_termination(p_lease_id);
    return jsonb_build_object('status', 'ended', 'end_date', p_end_date);
  end if;

  -- Scheduled: let the tenant know now; the hourly job ends it on the date.
  insert into public.notifications (user_id, type, title, message, related_id, data, is_read, created_at)
  select t.user_id,
         'lease',
         'Your lease is ending early',
         'Your landlord has set your lease to end on ' || to_char(p_end_date, 'Mon DD, YYYY') || '.',
         p_lease_id,
         jsonb_build_object('leaseId', p_lease_id, 'event', 'lease_ending'),
         false,
         now()
    from public.tenants t
   where t.id = v.tenant_id
     and t.user_id is not null;

  return jsonb_build_object('status', 'scheduled', 'end_date', p_end_date);
end;
$$;

revoke all on function public.end_lease_early(uuid, date, text) from public, anon;
grant execute on function public.end_lease_early(uuid, date, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Called from the app: cancel a scheduled (future) early end. Not possible once it has ended.
create or replace function public.cancel_lease_early_end(p_lease_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v record;
begin
  if auth.uid() is null or not public._can_manage_lease(p_lease_id) then
    raise exception 'You do not have permission to change this lease.';
  end if;

  select id, status, termination_date, tenant_id into v
    from public.leases where id = p_lease_id for update;

  if v.status not in ('active', 'signed_pending_move_in') or v.termination_date is null then
    raise exception 'This lease has no scheduled end to cancel.';
  end if;

  update public.leases
     set termination_date = null,
         termination_reason = null,
         terminated_by = null
   where id = p_lease_id;

  insert into public.notifications (user_id, type, title, message, related_id, data, is_read, created_at)
  select t.user_id,
         'lease',
         'Your lease will continue',
         'The early end of your lease has been cancelled. Your lease continues as normal.',
         p_lease_id,
         jsonb_build_object('leaseId', p_lease_id, 'event', 'lease_end_cancelled'),
         false,
         now()
    from public.tenants t
   where t.id = v.tenant_id
     and t.user_id is not null;

  return jsonb_build_object('status', 'cancelled');
end;
$$;

revoke all on function public.cancel_lease_early_end(uuid) from public, anon;
grant execute on function public.cancel_lease_early_end(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Hourly job: end leases whose scheduled end date has arrived (Toronto date).
create or replace function public.end_due_leases()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/Toronto')::date;
  r record;
  n integer := 0;
begin
  for r in
    select id from public.leases
     where status in ('active', 'signed_pending_move_in')
       and termination_date is not null
       and termination_date <= v_today
  loop
    perform public._apply_lease_termination(r.id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke all on function public.end_due_leases() from public, anon, authenticated;

select cron.schedule('end-due-leases', '10 * * * *', $$select public.end_due_leases();$$);
