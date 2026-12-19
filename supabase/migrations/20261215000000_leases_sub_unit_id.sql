-- Leases can now record the room (sub-unit) they are for, not just the unit.
-- Additive only: new nullable column + index + a backfill that only fills empty values.

alter table public.leases
  add column if not exists sub_unit_id uuid references public.sub_units(id) on delete set null;

create index if not exists leases_sub_unit_id_idx on public.leases (sub_unit_id);

-- Backfill from the application each lease was created from. Only touches leases whose
-- unit/room are empty (or whose unit already matches the application), never overwrites.
update public.leases l
set
  unit_id = coalesce(l.unit_id, a.unit_id),
  sub_unit_id = a.sub_unit_id
from public.applications a
where l.application_id = a.id
  and l.sub_unit_id is null
  and a.sub_unit_id is not null
  and (l.unit_id is null or l.unit_id = a.unit_id);

update public.leases l
set unit_id = a.unit_id
from public.applications a
where l.application_id = a.id
  and l.unit_id is null
  and a.unit_id is not null
  and a.sub_unit_id is null;

-- Tenants converted from a room lease got a property link without the room. Fill in the
-- room only where it's empty and the link is for the same unit as the lease.
update public.tenant_property_links k
set sub_unit_id = l.sub_unit_id
from public.leases l
where l.tenant_id = k.tenant_id
  and l.property_id = k.property_id
  and l.status in ('signed_pending_move_in', 'active')
  and l.sub_unit_id is not null
  and k.status in ('active', 'pending_invite')
  and k.sub_unit_id is null
  and k.unit_id = l.unit_id;
