-- ============================================================
-- Fix: new sign-ups get no profiles row
--
-- handle_new_user (the AFTER INSERT trigger on auth.users) read
-- NEW.app_metadata, but that column doesn't exist; it's
-- raw_app_meta_data. Every sign-up hit SQLSTATE 42703, the trigger's
-- own handler swallowed it, and the account was created without a
-- profile. Property-manager features look accounts up in profiles, so
-- an affected manager could neither add a property ("not allowed") nor
-- be assigned by a landlord ("manager not found").
--
-- Behaviour is otherwise unchanged:
--   * errors are still logged and never block a sign-up;
--   * existing profiles are never modified (ON CONFLICT DO NOTHING);
--   * user_type comes from metadata 'role', then 'user_type', then
--     'tenant'. A value the profiles check would reject now falls
--     through to the next option instead of losing the profile.
--
-- Safe to run more than once.
-- ============================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_provider text;
  v_type text;
begin
  v_provider := new.raw_app_meta_data->>'provider';
  v_type := case
    when new.raw_user_meta_data->>'role' in ('landlord', 'tenant', 'manager', 'ara_partner', 'admin')
      then new.raw_user_meta_data->>'role'
    when new.raw_user_meta_data->>'user_type' in ('landlord', 'tenant', 'manager', 'ara_partner', 'admin')
      then new.raw_user_meta_data->>'user_type'
    else 'tenant'
  end;

  insert into public.profiles (
    id, email, full_name, user_type,
    is_social_login, social_provider, avatar_url, phone,
    account_status, has_set_password
  )
  values (
    new.id,
    new.email,
    coalesce(
      new.raw_user_meta_data->>'full_name',
      new.raw_user_meta_data->>'name',
      split_part(coalesce(new.email, new.phone, 'User'), '@', 1)
    ),
    v_type,
    coalesce(v_provider in ('google', 'apple', 'facebook'), false),
    case when v_provider in ('google', 'apple', 'facebook') then v_provider else null end,
    new.raw_user_meta_data->>'avatar_url',
    new.phone,
    'active',
    false
  )
  on conflict (id) do nothing;

  return new;
exception when others then
  raise log 'TRIGGER ERROR for user % - SQLSTATE: % - MESSAGE: %', new.id, sqlstate, sqlerrm;
  return new;
end;
$$;

-- Backfill every account the broken trigger skipped (one at the time of
-- writing), with the same rules as the trigger above.
insert into public.profiles (
  id, email, full_name, user_type,
  is_social_login, social_provider, avatar_url, phone,
  account_status, has_set_password
)
select
  u.id,
  u.email,
  coalesce(
    u.raw_user_meta_data->>'full_name',
    u.raw_user_meta_data->>'name',
    split_part(coalesce(u.email, u.phone, 'User'), '@', 1)
  ),
  case
    when u.raw_user_meta_data->>'role' in ('landlord', 'tenant', 'manager', 'ara_partner', 'admin')
      then u.raw_user_meta_data->>'role'
    when u.raw_user_meta_data->>'user_type' in ('landlord', 'tenant', 'manager', 'ara_partner', 'admin')
      then u.raw_user_meta_data->>'user_type'
    else 'tenant'
  end,
  coalesce(u.raw_app_meta_data->>'provider' in ('google', 'apple', 'facebook'), false),
  case when u.raw_app_meta_data->>'provider' in ('google', 'apple', 'facebook')
    then u.raw_app_meta_data->>'provider' else null end,
  u.raw_user_meta_data->>'avatar_url',
  u.phone,
  'active',
  false
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict (id) do nothing;
