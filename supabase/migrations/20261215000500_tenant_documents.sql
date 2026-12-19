-- ============================================================================
-- Tenant documents: landlords / managers share files with one tenant or with
-- every tenant of a property. Tenants see them under "My documents".
-- Spec: docs/superpowers/specs/2026-12-15-tenant-documents-design.md
--
-- Needs 20261215000400_tenant_notices.sql (uses _can_manage_property and
-- _my_tenancies). Safe to run more than once.
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Private storage bucket (10 MB per file, common document / image types)
-- ─────────────────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'tenant-documents',
  'tenant-documents',
  false,
  10485760,
  array[
    'application/pdf',
    'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain', 'text/csv'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Table
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.tenant_documents (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  tenant_record_id uuid references public.tenants(id) on delete cascade, -- null = whole property
  file_name        text not null check (char_length(file_name) between 1 and 200),
  storage_path     text not null unique,
  mime_type        text,
  file_size        bigint,
  uploaded_by      uuid references auth.users(id) on delete set null,
  created_at       timestamptz not null default now()
);

create index if not exists tenant_documents_property_idx
  on public.tenant_documents (property_id, created_at desc);
create index if not exists tenant_documents_tenant_idx
  on public.tenant_documents (tenant_record_id) where tenant_record_id is not null;

-- Reads: owner / active managers of the property. Tenants read through get_my_documents().
-- All writes go through the functions below (no INSERT/UPDATE/DELETE policies on purpose).
alter table public.tenant_documents enable row level security;

drop policy if exists tenant_documents_select on public.tenant_documents;
create policy tenant_documents_select on public.tenant_documents
  for select to authenticated
  using (public._can_manage_property(property_id));

revoke all on public.tenant_documents from anon, authenticated;
grant select on public.tenant_documents to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Access helpers used by the storage policies
-- ─────────────────────────────────────────────────────────────────────────────
-- Files live at <property_id>/<random>/<file name>. True when the caller owns or
-- manages that property. Anything that isn't a valid path is false (never an error).
create or replace function public._can_manage_document_path(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_folder text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if v_folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return public._can_manage_property(v_folder::uuid);
end;
$$;

-- True when the file belongs to a document the caller can see as a current tenant.
create or replace function public._can_read_tenant_document(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from tenant_documents d
      join _my_tenancies() m
        on m.property_id = d.property_id
       and (d.tenant_record_id is null or d.tenant_record_id = m.tenant_record_id)
     where d.storage_path = p_name
  );
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Storage policies for the bucket
-- ─────────────────────────────────────────────────────────────────────────────
drop policy if exists tenant_documents_upload on storage.objects;
create policy tenant_documents_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'tenant-documents' and public._can_manage_document_path(name));

drop policy if exists tenant_documents_read on storage.objects;
create policy tenant_documents_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'tenant-documents'
    and (public._can_manage_document_path(name) or public._can_read_tenant_document(name))
  );

drop policy if exists tenant_documents_delete on storage.objects;
create policy tenant_documents_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'tenant-documents' and public._can_manage_document_path(name));

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Landlord / manager: add and remove
-- ─────────────────────────────────────────────────────────────────────────────
-- Call after uploading the file to storage. Records it, then adds a bell entry for each
-- tenant with an app account (the app sends the device push). The document is kept even
-- when nobody has an app account yet: they see it once they sign in.
create or replace function public.add_tenant_document(
  p_property_id      uuid,
  p_tenant_record_id uuid,
  p_storage_path     text,
  p_file_name        text,
  p_mime_type        text,
  p_file_size        bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid        uuid := auth.uid();
  v_name       text := btrim(coalesce(p_file_name, ''));
  v_owner      uuid;
  v_label      text;
  v_targets    uuid[];
  v_recipients uuid[];
  v_id         uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if p_property_id is null or not _can_manage_property(p_property_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 200 then
    raise exception 'invalid file name' using errcode = '22023';
  end if;
  if p_storage_path is null or left(p_storage_path, 37) <> p_property_id::text || '/' then
    raise exception 'invalid path' using errcode = '22023';
  end if;
  if not exists (
    select 1 from storage.objects o
     where o.bucket_id = 'tenant-documents' and o.name = p_storage_path
  ) then
    raise exception 'file not uploaded' using errcode = 'P0002';
  end if;

  select p.user_id, coalesce(nullif(btrim(p.name), ''), p.address1, 'your home')
    into v_owner, v_label
    from properties p
   where p.id = p_property_id;

  -- Tenant records currently renting here (or just the one asked for).
  select coalesce(array_agg(distinct l.tenant_id), '{}')
    into v_targets
    from tenant_property_links l
   where l.property_id = p_property_id
     and l.status = 'active'
     and (p_tenant_record_id is null or l.tenant_id = p_tenant_record_id);

  if p_tenant_record_id is not null and cardinality(v_targets) = 0 then
    raise exception 'tenant not at property' using errcode = 'P0002';
  end if;

  -- Their app accounts: tenants.user_id unless it's the owner / a manager, else by email.
  select coalesce(array_agg(distinct r.uid), '{}')
    into v_recipients
    from (
      select case
               when t.user_id is not null
                and t.user_id is distinct from v_owner
                and not exists (
                  select 1 from property_collaborators pc
                   where pc.property_id = p_property_id and pc.manager_id = t.user_id
                )
               then t.user_id
               else (
                 select pr.id from profiles pr
                  where t.email is not null and btrim(t.email) <> ''
                    and lower(pr.email) = lower(btrim(t.email))
                    and pr.id is distinct from v_owner
                  limit 1
               )
             end as uid
        from tenants t
       where t.id = any(v_targets)
    ) r
   where r.uid is not null and r.uid <> v_uid;

  insert into tenant_documents (property_id, tenant_record_id, file_name, storage_path, mime_type, file_size, uploaded_by)
  values (p_property_id, p_tenant_record_id, v_name, p_storage_path, nullif(btrim(coalesce(p_mime_type, '')), ''), p_file_size, v_uid)
  returning id into v_id;

  insert into notifications (user_id, type, title, message, related_id, data)
  select r,
         'tenant_document',
         'New document',
         v_name || ' · ' || v_label,
         v_id,
         jsonb_build_object('documentId', v_id, 'propertyId', p_property_id)
    from unnest(v_recipients) as r;

  return jsonb_build_object(
    'document_id', v_id,
    'recipients', to_jsonb(v_recipients),
    'target_count', cardinality(v_targets)
  );
end;
$$;

-- Deletes the record and returns its storage path; the app then deletes the file.
create or replace function public.remove_tenant_document(p_document_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_property uuid;
  v_path     text;
begin
  select d.property_id, d.storage_path into v_property, v_path
    from tenant_documents d
   where d.id = p_document_id;
  if v_property is null or not _can_manage_property(v_property) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from tenant_documents where id = p_document_id;
  return v_path;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Tenant: list my documents
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.get_my_documents()
returns table (
  id uuid,
  file_name text,
  mime_type text,
  file_size bigint,
  created_at timestamptz,
  storage_path text,
  property_label text,
  shared_with_all boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (select * from _my_tenancies())
  select d.id, d.file_name, d.mime_type, d.file_size, d.created_at, d.storage_path,
         (select m.property_label from mine m where m.property_id = d.property_id limit 1),
         d.tenant_record_id is null
    from tenant_documents d
   where exists (
     select 1 from mine m
      where m.property_id = d.property_id
        and (d.tenant_record_id is null or d.tenant_record_id = m.tenant_record_id)
   )
   order by d.created_at desc
   limit 200;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Grants
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on function public._can_manage_document_path(text) from public, anon;
revoke all on function public._can_read_tenant_document(text) from public, anon;
revoke all on function public.add_tenant_document(uuid, uuid, text, text, text, bigint) from public, anon;
revoke all on function public.remove_tenant_document(uuid) from public, anon;
revoke all on function public.get_my_documents() from public, anon;

-- The two helpers are called by the storage policies as the signed-in user, so they
-- must be executable; they only answer true / false for a path.
grant execute on function public._can_manage_document_path(text) to authenticated;
grant execute on function public._can_read_tenant_document(text) to authenticated;
grant execute on function public.add_tenant_document(uuid, uuid, text, text, text, bigint) to authenticated;
grant execute on function public.remove_tenant_document(uuid) to authenticated;
grant execute on function public.get_my_documents() to authenticated;
