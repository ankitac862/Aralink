# Lease PDF generation

This creates the Ontario Standard Lease (Form 2229E) PDF from what the landlord enters in
the lease wizard.

## Flow
1. **Wizard:** the landlord fills in `app/lease-wizard/` (stored in
   `store/ontarioLeaseStore.ts`).
2. **App side:** `services/lease-generation-service.ts` (`generateLeasePdf`)
   - checks the form;
   - converts it with `transformFormDataForEdgeFunction`;
   - POSTs `{ leaseId, formData }` to the `generate-lease-pdf` Edge Function, using the
     user's access token.
3. **Edge Function** (`supabase/functions/generate-lease-pdf/index.ts`)
   1. Checks the user's token.
   2. `buildFieldsAndAnnotations(formData)` builds two lists:
      - **fields:** text by the template's field name, with page numbers starting at 0
        (`'5'` = page 6);
      - **annotations:** an "X" drawn at fixed x/y positions for each checkbox. These
        show up in every PDF viewer, unlike form checkboxes.
   3. POSTs the template URL plus fields and annotations to **PDF.co**
      (`https://api.pdf.co/v1/pdf/edit/add`), then downloads the result.
   4. Uploads it to the `lease-documents` bucket at
      `leases/<userId>/lease-<leaseId>-<timestamp>.pdf`.
   5. Creates a signed URL valid for 1 year.
   6. Updates `leases`: `document_url`, `document_storage_key`, `status = 'generated'`.
4. **Sending:** the landlord sends the lease with the `send-lease` function, which sets
   `sent`. What happens next (tenant signs or rejects, landlord uploads the signed copy) is
   described in [features.md](features.md#applications--lease--move-in).

## Configuration
| Secret | Meaning |
|---|---|
| `PDFCO_API_KEY` | PDF.co API key |
| `LEASE_TEMPLATE_URL` | Public URL of the blank fillable lease template PDF |

If either is missing, the function returns `CONFIG_ERROR`.

## Changing field positions
- **Text fields:** these use the template's field names. If the template changes, the
  names must change too.
- **Checkboxes:** these use hard-coded coordinates in `buildFieldsAndAnnotations`, with a
  comment for each section. Move them a few points at a time and check the output in more
  than one viewer (Safari, Chrome, and a downloaded file).

## Leftovers
- The app-side service still has `useXfa` / `FALLBACK_USED` options from an earlier XFA
  approach. The current function ignores them.
- `config.toml` mentions `XFA_ENGINE_*` / `PDF_GENERATOR_*` secrets that are no longer
  used.

The old troubleshooting notes for this function (field mapping, checkbox fixes, PDF.co
setup) are archived in [archive/lease-pdf-function/](archive/lease-pdf-function/). They
describe earlier versions and may not match the current code.
