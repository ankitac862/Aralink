/**
 * Landlord uploads the final signed lease (the copy the tenant signed and emailed back).
 *
 * Shared by the lease screen, the application review screen and the applications list so
 * all three do exactly the same thing:
 *   1. explain what to pick, 2. pick the PDF, 3. upload it as the final document (v3),
 *   4. mark the lease fully signed, 5. notify the tenant, 6. offer to convert the applicant
 *   to a tenant (applicant leases only).
 */

import { Alert } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';

import {
  convertApplicantToTenant,
  fetchLeaseById,
  notifyTenantLeaseFinalized,
  updateLeaseInDb,
  uploadLeaseDocument,
} from '@/lib/supabase';

type Options = {
  leaseId: string;
  userId: string;
  /** Toggle a spinner/disabled state in the calling screen. */
  setBusy?: (busy: boolean) => void;
  /** Reload the calling screen once everything (including conversion) is done. */
  onDone?: () => void;
};

/** Asks for confirmation first, then runs the upload. */
export function startUploadSignedLease(opts: Options): void {
  Alert.alert(
    'Upload signed lease',
    'Choose the signed lease PDF the tenant emailed you. Save the email attachment to Files first if you have not already.\n\nThis marks the lease as fully signed and notifies the tenant.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Choose PDF', onPress: () => void runUpload(opts) },
    ],
  );
}

async function runUpload({ leaseId, userId, setBusy, onDone }: Options): Promise<void> {
  let picked: DocumentPicker.DocumentPickerResult;
  try {
    picked = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
  } catch {
    Alert.alert('Error', 'Could not open the file picker.');
    return;
  }
  if (picked.canceled || !picked.assets?.[0]) return;

  setBusy?.(true);
  try {
    const lease = await fetchLeaseById(leaseId);
    if (!lease) throw new Error('Lease not found');

    const upload = await uploadLeaseDocument(picked.assets[0].uri, leaseId, userId);
    if (!upload.success) throw new Error(upload.error || 'Failed to upload lease');

    const updated = await updateLeaseInDb(leaseId, {
      status: 'signed_pending_move_in',
      // The signed PDF carries both signatures; it replaces the unsigned copy as the lease document.
      signed_pdf_url: upload.url,
      document_url: upload.url,
      version: 3,
    });
    if (!updated) throw new Error('The file uploaded, but the lease could not be updated.');

    void notifyTenantLeaseFinalized(lease);

    if (lease.application_id && !lease.tenant_id) {
      setBusy?.(false);
      Alert.alert(
        'Lease complete',
        'The signed lease is saved. Add this applicant as a tenant of the property now? You can also do this later from the lease.',
        [
          { text: 'Later', style: 'cancel', onPress: () => onDone?.() },
          {
            text: 'Add as tenant',
            onPress: async () => {
              setBusy?.(true);
              try {
                const conv = await convertApplicantToTenant({
                  applicationId: lease.application_id!,
                  propertyId: lease.property_id,
                  unitId: lease.unit_id || undefined,
                  leaseId: lease.id,
                  startDate: lease.effective_date || undefined,
                  landlordFinalize: true,
                });
                Alert.alert(
                  conv?.tenant ? 'Tenant added' : 'Not finished',
                  conv?.tenant
                    ? 'The applicant is now a tenant on this lease.'
                    : 'The lease is saved, but adding the tenant did not complete. Use "Convert to Tenant" on the lease.',
                );
              } catch (e) {
                console.error('convertApplicantToTenant after signed upload:', e);
                Alert.alert('Not finished', 'The lease is saved, but adding the tenant failed. Use "Convert to Tenant" on the lease.');
              } finally {
                setBusy?.(false);
                onDone?.();
              }
            },
          },
        ],
      );
      return;
    }

    Alert.alert('Lease complete', 'The signed lease is saved and the tenant has been notified.');
    onDone?.();
  } catch (e) {
    console.error('Upload signed lease failed:', e);
    Alert.alert('Upload failed', e instanceof Error ? e.message : 'Failed to upload the signed lease.');
  } finally {
    setBusy?.(false);
  }
}
