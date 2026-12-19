-- ============================================================
-- Push phones and in-app alerts
--
-- 1. A phone belongs to whoever signed in on it last.
--    The app saved a phone's push token under each account that ever signed in on it and
--    never removed it, so a shared or handed-down phone kept getting the earlier accounts'
--    pushes. register_push_token saves the phone for the signed-in user and removes it from
--    every other account. Row security only lets a user touch their own rows, so this needs
--    to be a definer function. (Someone who knew another phone's token could claim it; tokens
--    are never readable by other users.)
--
-- 2. One-time clean-up of phones already registered under several accounts: each keeps only
--    its most recently saved account, i.e. the last one that opened the app on it.
--
-- 3. Only signed-in users can create in-app alerts.
--    "System can create notifications" let anyone, even signed out with the public key, add
--    an alert for any user. Every place the app adds alerts runs signed in; edge functions
--    use the service key and the database functions that add alerts are definer functions
--    owned by the table owner, so neither is affected by row security.
--    Signed-in users can still add an alert for another user; closing that means moving
--    alert creation to the server.
--
-- Safe to run more than once.
-- ============================================================

begin;

-- 1 ----------------------------------------------------------

create or replace function public.register_push_token(
  p_token text,
  p_platform text,
  p_device_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if p_token is null or length(btrim(p_token)) = 0 then
    raise exception 'Missing push token' using errcode = '22023';
  end if;

  delete from push_tokens where token = p_token and user_id <> v_uid;

  insert into push_tokens (user_id, token, platform, device_id, updated_at)
  values (v_uid, p_token, p_platform, p_device_id, now())
  on conflict (user_id, token) do update
    set platform = excluded.platform,
        device_id = excluded.device_id,
        updated_at = now();
end;
$$;

revoke all on function public.register_push_token(text, text, text) from public, anon;
grant execute on function public.register_push_token(text, text, text) to authenticated;

comment on function public.register_push_token(text, text, text) is
  'Saves this phone''s push token for the signed-in user and removes it from every other account.';

-- 2 ----------------------------------------------------------

delete from public.push_tokens older
using public.push_tokens newer
where older.token = newer.token
  and older.id <> newer.id
  and (coalesce(newer.updated_at, newer.created_at, '-infinity'::timestamptz), newer.id)
    > (coalesce(older.updated_at, older.created_at, '-infinity'::timestamptz), older.id);

-- 3 ----------------------------------------------------------

drop policy if exists "System can create notifications" on public.notifications;
drop policy if exists "Signed-in users can create notifications" on public.notifications;

create policy "Signed-in users can create notifications"
  on public.notifications
  for insert
  to authenticated
  with check (auth.uid() is not null);

commit;
