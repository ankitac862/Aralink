-- Recipients can't UPDATE messages they didn't send (RLS only allows sender_id = auth.uid()),
-- so marking messages as read from the client silently did nothing. This function marks
-- only the messages sent TO the caller as read, and only in conversations they belong to.
create or replace function public.mark_conversation_read(p_conversation_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not exists (select 1 from conversations c where c.id = p_conversation_id
                 and auth.uid() in (c.tenant_id, c.landlord_id, c.manager_id)) then
    raise exception 'not a participant';
  end if;
  update messages set is_read = true, read_at = now()
   where conversation_id = p_conversation_id and sender_id <> auth.uid() and is_read = false;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.mark_conversation_read(uuid) from public, anon;
grant execute on function public.mark_conversation_read(uuid) to authenticated;
