/**
 * Landlord-facing description of where a lease is in the paper-signing flow:
 *
 *   generated/uploaded ─► sent (tenant signs outside the app and emails it back)
 *                      ─► landlord uploads the signed copy ─► signed_pending_move_in ─► active
 *
 * One place for the badge text, explanation and next action so the applications list,
 * application review and lease screens all say the same thing.
 */

import { fmtDate } from '@/lib/dateUtils';

export type LeaseStageKey =
  | 'not_sent'
  | 'with_tenant'
  | 'tenant_signed'
  | 'complete'
  | 'active'
  | 'rejected'
  | 'ended';

export type LeaseStage = {
  key: LeaseStageKey;
  /** Short badge text, e.g. "Awaiting signed copy". */
  badge: string;
  /** One sentence: what is happening / what the landlord should do next. */
  next: string;
  color: string;
  icon: string;
  /** Landlord can upload the final signed PDF from here. */
  canUploadSigned: boolean;
  /** Lease has not been sent yet; the landlord should open it and send it. */
  needsSend: boolean;
};

const AMBER = '#D97706';
const GREEN = '#059669';
const INDIGO = '#4F46E5';
const RED = '#DC2626';
const GRAY = '#6B7280';

export function getLeaseStage(
  lease: { status: string; effective_date?: string | null },
  tenantName?: string | null,
): LeaseStage {
  const who = tenantName?.trim() || 'the tenant';
  switch (lease.status) {
    case 'draft':
    case 'generated':
    case 'uploaded':
      return {
        key: 'not_sent',
        badge: 'Lease not sent',
        next: `The lease is ready. Open it and send it to ${who}.`,
        color: INDIGO,
        icon: 'file-send-outline',
        canUploadSigned: false,
        needsSend: true,
      };
    case 'sent':
      return {
        key: 'with_tenant',
        badge: 'Awaiting signed copy',
        next: `Sent to ${who}. They sign it and email it back to you — then upload the signed PDF here.`,
        color: AMBER,
        icon: 'email-fast-outline',
        canUploadSigned: true,
        needsSend: false,
      };
    case 'signed':
      return {
        key: 'tenant_signed',
        badge: 'Tenant signed',
        next: `${capitalize(who)} signed. Upload the final signed lease to complete it.`,
        color: AMBER,
        icon: 'file-sign',
        canUploadSigned: true,
        needsSend: false,
      };
    case 'signed_pending_move_in':
      return {
        key: 'complete',
        badge: 'Fully signed',
        next: lease.effective_date
          ? `Lease is complete. Move-in on ${fmtDate(lease.effective_date)}.`
          : 'Lease is complete.',
        color: GREEN,
        icon: 'check-decagram',
        canUploadSigned: false,
        needsSend: false,
      };
    case 'active':
      return {
        key: 'active',
        badge: 'Active',
        next: 'Tenancy is active.',
        color: GREEN,
        icon: 'home-check-outline',
        canUploadSigned: false,
        needsSend: false,
      };
    case 'rejected':
      return {
        key: 'rejected',
        badge: 'Rejected by tenant',
        next: `${capitalize(who)} rejected this lease. Edit it and send it again.`,
        color: RED,
        icon: 'close-circle-outline',
        canUploadSigned: false,
        needsSend: false,
      };
    default:
      return {
        key: 'ended',
        badge: lease.status === 'terminated' ? 'Ended' : capitalize(lease.status.replace(/_/g, ' ')),
        next: 'This lease is no longer active.',
        color: GRAY,
        icon: 'file-cancel-outline',
        canUploadSigned: false,
        needsSend: false,
      };
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
