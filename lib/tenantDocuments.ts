/**
 * Tenant documents — client API.
 *
 * Server side: supabase/migrations/20261215000500_tenant_documents.sql
 * Spec: docs/superpowers/specs/2026-12-15-tenant-documents-design.md
 *
 * Landlords / managers upload files for one tenant or for every tenant of a property;
 * tenants see them under "My documents". Files live in the private `tenant-documents`
 * bucket and open through short-lived signed links. Every function tolerates the
 * migration not being applied yet and reports `notSetUp: true` instead of throwing.
 */
import * as DocumentPicker from 'expo-document-picker';
import * as WebBrowser from 'expo-web-browser';

import { DOCUMENT_MAX_BYTES, resolveMimeType, safeFileName } from '@/lib/documentFiles';
import { triggerPushNotification } from '@/lib/sendPushNotification';
import { supabase } from '@/lib/supabase';

export { documentIcon, formatFileSize } from '@/lib/documentFiles';

export const DOCUMENTS_BUCKET = 'tenant-documents';
const SIGNED_URL_SECONDS = 60 * 60;

/** A file as the tenant sees it (get_my_documents). */
export interface MyDocument {
  id: string;
  file_name: string;
  mime_type: string | null;
  file_size: number | null;
  created_at: string;
  storage_path: string;
  property_label: string | null;
  shared_with_all: boolean;
}

/** A file as the landlord / manager sees it. */
export interface SharedDocument {
  id: string;
  file_name: string;
  mime_type: string | null;
  file_size: number | null;
  created_at: string;
  storage_path: string;
  /** tenants.id, or null when shared with every tenant of the property. */
  tenant_record_id: string | null;
}

export interface ShareResult {
  documentId: string;
  fileName: string;
  /** Tenants' app accounts that were notified. */
  recipients: string[];
  /** Tenant records currently renting there (or 1 for a single tenant). */
  targetCount: number;
}

const NOT_SET_UP_CODES = new Set(['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883']);

/** True when the tenant-documents migration hasn't been applied (missing table/function). */
export function isDocumentsNotSetUp(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return !!code && NOT_SET_UP_CODES.has(code);
}

function friendlyError(error: unknown): string {
  const message = ((error as { message?: string } | null)?.message || '').toLowerCase();
  if (message.includes('not allowed')) return 'You can only share files for properties you own or manage.';
  if (message.includes('tenant not at property')) {
    return "This tenant isn't currently renting here. You can share files once they've moved in.";
  }
  if (message.includes('file not uploaded')) return "The upload didn't finish. Please try again.";
  if (message.includes('invalid file name')) return 'This file needs a name.';
  if (message.includes('payload too large') || message.includes('exceeded the maximum')) {
    return 'This file is larger than 10 MB.';
  }
  if (message.includes('mime type')) return "This file type isn't supported.";
  if (isDocumentsNotSetUp(error)) return "Documents aren't available yet. Please try again later.";
  return 'Something went wrong. Please try again.';
}

// ── Tenant ───────────────────────────────────────────────────────────────────

export async function fetchMyDocuments(): Promise<{ documents: MyDocument[]; notSetUp: boolean }> {
  const { data, error } = await supabase.rpc('get_my_documents');
  if (error) {
    const notSetUp = isDocumentsNotSetUp(error);
    if (!notSetUp) console.error('fetchMyDocuments:', error);
    return { documents: [], notSetUp };
  }
  return { documents: (data || []) as MyDocument[], notSetUp: false };
}

/** Opens a file (landlord or tenant) in the in-app browser through a 1-hour signed link. */
export async function openDocument(storagePath: string): Promise<{ error?: string }> {
  const { data, error } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUrl(storagePath, SIGNED_URL_SECONDS);
  if (error || !data?.signedUrl) {
    console.error('openDocument:', error);
    return { error: "This file couldn't be opened. It may have been removed." };
  }
  try {
    await WebBrowser.openBrowserAsync(data.signedUrl);
    return {};
  } catch (e) {
    console.error('openDocument browser:', e);
    return { error: "This file couldn't be opened." };
  }
}

// ── Landlord / manager ───────────────────────────────────────────────────────

/**
 * Files for Tenant Detail (tenantRecordId: that tenant's + the property-wide ones) or
 * Property Detail (tenantRecordId null: property-wide only).
 */
export async function fetchSharedDocuments(
  propertyId: string,
  tenantRecordId: string | null,
): Promise<{ documents: SharedDocument[]; notSetUp: boolean }> {
  let query = supabase
    .from('tenant_documents')
    .select('id, file_name, mime_type, file_size, created_at, storage_path, tenant_record_id')
    .eq('property_id', propertyId);
  query = tenantRecordId
    ? query.or(`tenant_record_id.eq.${tenantRecordId},tenant_record_id.is.null`)
    : query.is('tenant_record_id', null);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(100);
  if (error) {
    const notSetUp = isDocumentsNotSetUp(error);
    if (!notSetUp) console.error('fetchSharedDocuments:', error);
    return { documents: [], notSetUp };
  }
  return { documents: (data || []) as SharedDocument[], notSetUp: false };
}

/**
 * Lets the landlord pick a file, uploads it, records it and notifies the tenant(s).
 * `canceled` when the picker was dismissed.
 */
export async function pickAndShareDocument(input: {
  propertyId: string;
  /** tenants.id, or null for every tenant of the property. */
  tenantRecordId: string | null;
}): Promise<{ result?: ShareResult; canceled?: boolean; error?: string }> {
  let picked: DocumentPicker.DocumentPickerResult;
  try {
    picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
  } catch (e) {
    console.error('pickAndShareDocument picker:', e);
    return { error: 'Could not open the file picker.' };
  }
  const asset = picked.canceled ? null : picked.assets?.[0];
  if (!asset) return { canceled: true };

  const fileName = (asset.name || 'file').trim() || 'file';
  if (asset.size && asset.size > DOCUMENT_MAX_BYTES) return { error: 'This file is larger than 10 MB.' };
  const mimeType = resolveMimeType(fileName, asset.mimeType);
  if (!mimeType) {
    return { error: "This file type isn't supported. Use a PDF, photo, Word, Excel, text or CSV file." };
  }

  let bytes: Uint8Array;
  try {
    // ArrayBuffer works on native (Hermes has no blob/FileReader support here) and on web.
    const response = await fetch(asset.uri);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (e) {
    console.error('pickAndShareDocument read:', e);
    return { error: "This file couldn't be read. Please try another one." };
  }
  if (bytes.byteLength > DOCUMENT_MAX_BYTES) return { error: 'This file is larger than 10 MB.' };

  const folder = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const storagePath = `${input.propertyId}/${folder}/${safeFileName(fileName)}`;

  const { error: uploadError } = await supabase.storage
    .from(DOCUMENTS_BUCKET)
    .upload(storagePath, bytes, { contentType: mimeType, upsert: false });
  if (uploadError) {
    console.error('pickAndShareDocument upload:', uploadError);
    return { error: friendlyError(uploadError) };
  }

  const { data, error } = await supabase.rpc('add_tenant_document', {
    p_property_id: input.propertyId,
    p_tenant_record_id: input.tenantRecordId,
    p_storage_path: storagePath,
    p_file_name: fileName.slice(0, 200),
    p_mime_type: mimeType,
    p_file_size: bytes.byteLength,
  });
  if (error) {
    // Don't leave an orphaned file behind.
    void supabase.storage.from(DOCUMENTS_BUCKET).remove([storagePath]);
    return { error: friendlyError(error) };
  }

  const raw = (data || {}) as { document_id?: string; recipients?: string[]; target_count?: number };
  const result: ShareResult = {
    documentId: raw.document_id || '',
    fileName,
    recipients: raw.recipients || [],
    targetCount: raw.target_count || 0,
  };

  // Device push per tenant. Fire-and-forget: the bell entry already exists server-side.
  for (const userId of result.recipients) {
    void triggerPushNotification({
      userId,
      title: 'New document',
      body: fileName,
      data: { type: 'tenant_document', documentId: result.documentId },
    });
  }
  return { result };
}

export async function removeSharedDocument(documentId: string): Promise<{ error?: string }> {
  const { data, error } = await supabase.rpc('remove_tenant_document', { p_document_id: documentId });
  if (error) return { error: friendlyError(error) };
  const path = typeof data === 'string' ? data : null;
  if (path) {
    const { error: storageError } = await supabase.storage.from(DOCUMENTS_BUCKET).remove([path]);
    // The record is gone, so tenants can no longer reach the file either way.
    if (storageError) console.warn('removeSharedDocument storage:', storageError);
  }
  return {};
}
