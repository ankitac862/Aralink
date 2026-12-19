-- Tenants can reject a lease (app/tenant-lease-detail.tsx -> rejectLease sets status = 'rejected',
-- and the "tenant_can_reject_lease" RLS policy expects it), but the status CHECK constraint
-- never included 'rejected', so every rejection failed. Add it; all other statuses unchanged.
alter table public.leases drop constraint leases_status_check;
alter table public.leases add constraint leases_status_check check (
  status = any (array[
    'draft', 'generated', 'uploaded', 'sent', 'signed',
    'signed_pending_move_in', 'active', 'terminated', 'rejected'
  ])
);
