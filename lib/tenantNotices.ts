/**
 * Landlord notices + tenant rent status — client API.
 *
 * Server side: supabase/migrations/20261215000400_tenant_notices.sql. Landlords / active
 * managers publish Warning or Critical notices; tenants read and hide them through RPCs.
 * Every function tolerates the migration not being applied yet and reports
 * `notSetUp: true` (or a friendly error) instead of throwing.
 */
import type { RentStatusInput } from '@/lib/rentStatus';
import { triggerPushNotification } from '@/lib/sendPushNotification';
import { supabase } from '@/lib/supabase';

export type NoticeSeverity = 'warning' | 'critical';

export const NOTICE_SEVERITY_LABELS: Record<NoticeSeverity, string> = {
  warning: 'Warning',
  critical: 'Critical',
};
export const NOTICE_TITLE_MAX = 80;
export const NOTICE_BODY_MAX = 1000;

/** A notice as the tenant sees it. */
export interface TenantNotice {
  id: string;
  severity: NoticeSeverity;
  title: string;
  body: string;
  created_at: string;
  property_label: string | null;
  author_name: string | null;
}

/** A notice as the landlord sees it in the posted list. */
export interface PostedNotice {
  id: string;
  severity: NoticeSeverity;
  title: string;
  body: string;
  created_at: string;
  target_count: number;
  recipient_count: number;
  tenant_record_id: string | null;
  dismissals: { user_id: string; dismissed_at: string }[];
}

export interface PublishResult {
  /** null when nobody could receive it (nothing was posted). */
  noticeId: string | null;
  /** Tenants' app accounts that got it. */
  recipients: string[];
  /** Tenant records targeted (including those without an app account). */
  targetCount: number;
  /** The same notice was just sent (double tap); no second push. */
  duplicate: boolean;
}

const NOT_SET_UP_CODES = new Set(['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883']);

/** True when the tenant-notices migration hasn't been applied (missing table/function). */
export function isNoticesNotSetUp(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return !!code && NOT_SET_UP_CODES.has(code);
}

function friendlyError(error: unknown): string {
  const message = ((error as { message?: string } | null)?.message || '').toLowerCase();
  if (message.includes('not allowed')) return 'You can only send notices for properties you own or manage.';
  if (message.includes('tenant not at property')) return "This tenant isn't currently renting at this property.";
  if (message.includes('invalid title')) return `Add a title (up to ${NOTICE_TITLE_MAX} characters).`;
  if (message.includes('invalid message')) return `Add a message (up to ${NOTICE_BODY_MAX} characters).`;
  if (message.includes('invalid severity')) return 'Choose Warning or Critical.';
  if (isNoticesNotSetUp(error)) return "Notices aren't available yet. Please try again later.";
  return 'Something went wrong. Please try again.';
}

// ── Tenant ───────────────────────────────────────────────────────────────────

export async function fetchMyNotices(): Promise<{ notices: TenantNotice[]; notSetUp: boolean }> {
  const { data, error } = await supabase.rpc('get_my_notices');
  if (error) {
    const notSetUp = isNoticesNotSetUp(error);
    if (!notSetUp) console.error('fetchMyNotices:', error);
    return { notices: [], notSetUp };
  }
  return { notices: (data || []) as TenantNotice[], notSetUp: false };
}

export async function dismissNotice(noticeId: string): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('dismiss_tenant_notice', { p_notice_id: noticeId });
  return error ? { error: friendlyError(error) } : {};
}

interface RentStatusRow {
  rent: number | string | null;
  pay_day: number | string | null;
  start_date: string | null;
  end_date: string | null;
  payments: { amount: number | string; date: string; kind: 'confirmed' | 'awaiting' }[] | null;
}

/** Inputs for computeRentStatus(); null when the tenant has no active lease. */
export async function fetchMyRentStatus(): Promise<{ status: RentStatusInput | null; notSetUp: boolean }> {
  const { data, error } = await supabase.rpc('get_my_rent_status');
  if (error) {
    const notSetUp = isNoticesNotSetUp(error);
    if (!notSetUp) console.error('fetchMyRentStatus:', error);
    return { status: null, notSetUp };
  }
  const row = data as RentStatusRow | null;
  if (!row) return { status: null, notSetUp: false };
  return {
    status: {
      rent: Number(row.rent) || 0,
      payDay: Number(row.pay_day) || 1,
      startDate: row.start_date ? String(row.start_date).slice(0, 10) : null,
      endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
      payments: (row.payments || []).map((p) => ({
        amount: Number(p.amount) || 0,
        date: String(p.date).slice(0, 10),
        kind: p.kind === 'confirmed' ? 'confirmed' : 'awaiting',
      })),
    },
    notSetUp: false,
  };
}

// ── Landlord / manager ───────────────────────────────────────────────────────

export async function publishNotice(input: {
  propertyId: string;
  /** tenants.id, or null for every current tenant of the property. */
  tenantRecordId: string | null;
  severity: NoticeSeverity;
  title: string;
  body: string;
}): Promise<{ result?: PublishResult; error?: string }> {
  const title = input.title.trim();
  const body = input.body.trim();
  const { data, error } = await supabase.rpc('publish_tenant_notice', {
    p_property_id: input.propertyId,
    p_tenant_record_id: input.tenantRecordId,
    p_severity: input.severity,
    p_title: title,
    p_body: body,
  });
  if (error) return { error: friendlyError(error) };

  const raw = (data || {}) as { notice_id?: string | null; recipients?: string[]; target_count?: number; duplicate?: boolean };
  const result: PublishResult = {
    noticeId: raw.notice_id ?? null,
    recipients: raw.recipients || [],
    targetCount: raw.target_count || 0,
    duplicate: !!raw.duplicate,
  };

  // Device push per tenant. Fire-and-forget: the bell entry already exists server-side.
  if (result.noticeId && !result.duplicate) {
    const pushTitle = input.severity === 'critical' ? `Critical: ${title}` : title;
    for (const userId of result.recipients) {
      triggerPushNotification({
        userId,
        title: pushTitle,
        body,
        data: { type: 'tenant_notice', noticeId: result.noticeId },
      });
    }
  }
  return { result };
}

export async function removeNotice(noticeId: string): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('remove_tenant_notice', { p_notice_id: noticeId });
  return error ? { error: friendlyError(error) } : {};
}

/** Notices still showing: one tenant's (tenantRecordId) or the property-wide ones (null). */
export async function fetchPostedNotices(
  propertyId: string,
  tenantRecordId: string | null,
): Promise<{ notices: PostedNotice[]; notSetUp: boolean }> {
  let query = supabase
    .from('tenant_notices')
    .select('id, severity, title, body, created_at, target_count, recipient_count, tenant_record_id, dismissals:tenant_notice_dismissals(user_id, dismissed_at)')
    .eq('property_id', propertyId)
    .is('removed_at', null);
  query = tenantRecordId ? query.eq('tenant_record_id', tenantRecordId) : query.is('tenant_record_id', null);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(20);
  if (error) {
    const notSetUp = isNoticesNotSetUp(error);
    if (!notSetUp) console.error('fetchPostedNotices:', error);
    return { notices: [], notSetUp };
  }
  return {
    notices: ((data || []) as PostedNotice[]).map((n) => ({ ...n, dismissals: n.dismissals || [] })),
    notSetUp: false,
  };
}
