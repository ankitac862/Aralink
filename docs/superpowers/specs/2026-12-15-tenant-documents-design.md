# Tenant documents — design

Status: approved 2026-12-15.

## Goal
Landlords and managers share files with tenants. On the tenant dashboard, "My leases" becomes
**My documents**. It shows the tenant's leases (unchanged) and the files shared with them.

## Decisions (from the user)
- **Leases stay** as the first section of My documents. The lease flow (detail, download,
  reject) is unchanged.
- **Audience:**
  - uploaded from Tenant Detail → only that tenant;
  - uploaded from Property Detail → everyone renting at that property, including people who
    move in later.
- **Only landlords and managers upload or delete.** Tenants can view, save and share.
- **Each new file sends the tenant a bell notification and a push.** Tapping it opens My
  documents.

## Data (`supabase/migrations/20261215000500_tenant_documents.sql`)
- **Bucket `tenant-documents`:**
  - private, with a 10 MB limit per file;
  - allowed types: PDF, JPG, PNG, WebP, HEIC/HEIF, DOC/DOCX, XLS/XLSX, TXT, CSV;
  - files are stored at `<property_id>/<random>/<safe file name>`.
- **Table `tenant_documents`:**

  | Column | Meaning |
  |---|---|
  | `id` | Row id |
  | `property_id` | The property |
  | `tenant_record_id` | `tenants.id`; **null = whole property** |
  | `file_name` | Display name, 1–200 characters |
  | `storage_path` | Unique |
  | `mime_type`, `file_size` | File details |
  | `uploaded_by` | Null if that account is deleted |
  | `created_at` | When it was shared |

- **Who can read rows directly:** the owner and active managers (`_can_manage_property`).
  Every write goes through the database functions below.
- **Helpers:**

  | Helper | Returns true when |
  |---|---|
  | `_can_manage_document_path(name)` | The first folder of `name` is a property the caller manages. Invalid paths return false. |
  | `_can_read_tenant_document(name)` | A row with this `storage_path` exists and the caller has an active tenancy that covers it (`_my_tenancies`). |

- **Storage rules for the bucket:**
  - **Upload and delete:** allowed when `_can_manage_document_path(name)` is true.
  - **Read** (needed to create a link): allowed when `_can_manage_document_path(name)` or
    `_can_read_tenant_document(name)` is true.
- **Database functions:**
  - `add_tenant_document(p_property_id, p_tenant_record_id, p_storage_path, p_file_name,
    p_mime_type, p_file_size)` returns `{document_id, recipients[], target_count}`. It:
    1. checks the caller can manage the property;
    2. checks the path starts with `<property_id>/` and the file exists in the bucket;
    3. checks a single tenant has an active link to this property;
    4. saves the row;
    5. adds a `notifications` row of type `tenant_document` for each recipient's app
       account. Recipients are worked out the same way as for notices.

    It saves the file even when nobody has an app account yet, so they see it later.
  - `remove_tenant_document(p_document_id)` returns `storage_path`. It checks the caller
    can manage the property and deletes the row. The app then deletes the stored file.
  - `get_my_documents()` returns, for the caller's active tenancies: `id`, `file_name`,
    `mime_type`, `file_size`, `created_at`, `storage_path`, `property_label`, and
    `shared_with_all`.

## App
- **`lib/tenantDocuments.ts`:**
  - pick a file (`expo-document-picker`, any type), then upload it (fetch → ArrayBuffer,
    with the content type taken from the file extension when the picker gives none);
  - call `add_tenant_document`, and remove the stored file if that call fails;
  - send pushes;
  - list files, remove files, and open a file (link valid for 1 hour, opened in the
    in-app browser);
  - **if the migration isn't run yet**, everything reports `notSetUp`.
- **`components/documents-card.tsx`:**
  - shows a list with an Upload button;
  - each row has a type icon, the name, the date, "All tenants" for property-wide files,
    and a trash icon (asks for confirmation);
  - tapping a row opens the file;
  - hidden until the migration is run;
  - used on **Tenant Detail** (that tenant's files plus property-wide ones; uploads go to
    that tenant) and **Property Detail** (property-wide files only).
- **Tenant dashboard tile:** "My documents" with a `folder-outline` icon. The route stays
  `/tenant-leases`, so the dashboard banner, notification taps and lease status links
  keep working.
- **`tenant-leases.tsx`:**
  - the title becomes "My documents";
  - lease sections are unchanged;
  - a new "From your landlord" section follows them, each file showing "For you" or
    "Everyone at <property>";
  - the empty state changes to "No documents yet";
  - the loading text becomes "Loading your documents…".
- **Notifications:** `tenant_document` → `/tenant-leases` for tenants, with a folder
  icon in the activity list.

## Limits
- **Before move-in:** these tenants have an inactive link, so uploading to one of them is
  refused ("isn't currently renting here"). They see property-wide files once they move in.
- **Moving out:** tenants lose access to the files when their tenancy ends, the same as
  notices.
- **Deleting a tenant record:** this deletes their single-tenant file rows. The stored
  files stay in the bucket.
- **Not included:** renaming a file, tenant uploads, and folders.

## Testing
- No test runner.
- Check the migration through the catalog (bucket, policies, grants).
- Act as a tenant through `set_config` (`request.jwt.claims`) to check `get_my_documents`
  and `_can_read_tenant_document`. Check another tenant can't read the file.
- tsc count must stay at the 257 baseline, and lint must be clean on the new and edited
  files.
