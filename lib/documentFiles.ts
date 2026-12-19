/**
 * Pure helpers for shared tenant documents (no React Native / Supabase imports, so they can
 * be compiled and checked with plain Node). Used by lib/tenantDocuments.ts and the UI.
 */

export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

// Must match allowed_mime_types on the `tenant-documents` bucket
// (supabase/migrations/20261215000500_tenant_documents.sql).
const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  csv: 'text/csv',
};
const ALLOWED_MIME = new Set(Object.values(MIME_BY_EXTENSION));

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The picker's type when it's one we accept, else the type implied by the extension; null = not allowed. */
export function resolveMimeType(fileName: string, pickerType?: string | null): string | null {
  const fromPicker = (pickerType || '').toLowerCase();
  if (ALLOWED_MIME.has(fromPicker)) return fromPicker;
  return MIME_BY_EXTENSION[extensionOf(fileName)] || null;
}

/** Storage-safe file name: letters, digits, "_", "-" and "." only; keeps the extension. */
export function safeFileName(name: string): string {
  let folded = name;
  try {
    // "é" → "e" + accent mark; the mark is then dropped.
    folded = name.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  } catch {
    // No normalize() on this engine: the replace below still makes the name safe.
  }
  const cleaned = folded
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.]+/, '');
  return (cleaned || 'file').slice(-120);
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** MaterialCommunityIcons name for a file. */
export function documentIcon(fileName: string, mimeType?: string | null): string {
  const mime = (mimeType || resolveMimeType(fileName) || '').toLowerCase();
  if (mime === 'application/pdf') return 'file-pdf-box';
  if (mime.startsWith('image/')) return 'file-image-outline';
  if (mime.includes('word')) return 'file-word-outline';
  if (mime.includes('excel') || mime.includes('spreadsheet') || mime === 'text/csv') return 'file-excel-outline';
  return 'file-document-outline';
}
