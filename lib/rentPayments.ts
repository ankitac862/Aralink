/**
 * Pay rent — client API.
 *
 * Tenants report rent they paid (e-Transfer or outside the app) into `rent_payments`.
 * A landlord / active manager approves it, which creates the paid rent income row in
 * `transactions`. All writes go through two SECURITY DEFINER RPCs
 * (supabase/migrations/20261215000300_rent_payments.sql).
 *
 * Every function tolerates the migration not being applied yet and reports
 * `notSetUp: true` instead of throwing.
 */
import { supabase } from '@/lib/supabase';

export type RentPaymentMethod = 'etransfer' | 'cash' | 'cheque' | 'other' | 'card';
export type RentPaymentStatus = 'submitted' | 'approved' | 'rejected';

export interface RentPayment {
  id: string;
  tenant_user_id: string;
  tenant_record_id: string | null;
  property_id: string;
  unit_id: string | null;
  sub_unit_id: string | null;
  lease_id: string | null;
  amount: number;
  paid_on: string;
  method: RentPaymentMethod;
  note: string | null;
  status: RentPaymentStatus;
  review_note: string | null;
  reviewed_at: string | null;
  transaction_id: string | null;
  created_at: string;
}

/** A submitted payment with the labels a landlord needs to recognise it. */
export interface RentPaymentToVerify extends RentPayment {
  tenantName: string;
  placeLabel: string;
}

export interface TenantRentContext {
  tenantRecordId: string;
  propertyId: string;
  propertyLabel: string;
  /** "Room 2" / "Unit 4" — null when the tenant rents the whole place. */
  roomLabel: string | null;
  rentAmount: number;
  etransferEmail: string | null;
}

export const RENT_METHOD_LABELS: Record<RentPaymentMethod, string> = {
  etransfer: 'e-Transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  other: 'Other',
  card: 'Card',
};

export const RENT_STATUS_LABELS: Record<RentPaymentStatus, string> = {
  submitted: 'Awaiting approval',
  approved: 'Approved',
  rejected: 'Not received',
};

const NOT_SET_UP_CODES = new Set(['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883']);

/** True when the rent-payments migration hasn't been applied (missing table/column/function). */
export function isPaymentsNotSetUp(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return !!code && NOT_SET_UP_CODES.has(code);
}

/** Turn RPC exceptions into something a person can act on. */
function friendlyError(error: unknown): string {
  const message = ((error as { message?: string } | null)?.message || '').toLowerCase();
  if (message.includes('no active tenancy')) return "We couldn't find an active tenancy for your account. Ask your landlord to check your tenant details.";
  if (message.includes('invalid amount')) return 'Enter an amount greater than $0.';
  if (message.includes('invalid date')) return "Choose the date you paid (it can't be in the future).";
  if (message.includes('invalid method')) return 'Choose how you paid.';
  if (message.includes('already reviewed')) return 'This payment was already reviewed.';
  if (message.includes('not allowed')) return "You don't have permission to review payments for this property.";
  if (message.includes('payment not found')) return 'This payment no longer exists.';
  return 'Something went wrong. Please try again.';
}

const placeName = (name?: string | null, address1?: string | null) =>
  (name || '').trim() || (address1 || '').trim() || 'Property';

const roomLabelOf = (unitName?: string | null, subUnitName?: string | null): string | null => {
  const room = (subUnitName || '').trim();
  if (room) return /^room\b/i.test(room) ? room : `Room ${room}`;
  const unit = (unitName || '').trim();
  if (!unit || /^main unit$/i.test(unit)) return null;
  return /^(unit|apt|apartment|suite)\b/i.test(unit) ? unit : `Unit ${unit}`;
};

/**
 * The signed-in tenant's current home: same lookup as the tenant home screen
 * (tenant record by user_id, else by email → active tenant_property_links row).
 */
export async function fetchTenantRentContext(userId: string, email?: string | null): Promise<TenantRentContext | null> {
  let { data: records } = await supabase
    .from('tenants')
    .select('id, status, rent_amount')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  if ((!records || records.length === 0) && email) {
    ({ data: records } = await supabase
      .from('tenants')
      .select('id, status, rent_amount')
      // case-insensitive exact match: escape LIKE wildcards (_ is common in emails)
      .ilike('email', email.trim().replace(/[\\%_]/g, m => `\\${m}`))
      .order('created_at', { ascending: false }));
  }
  if (!records || records.length === 0) return null;

  const ordered = [...records].sort((a, b) => (a.status === 'active' ? -1 : 0) - (b.status === 'active' ? -1 : 0));
  for (const record of ordered) {
    const { data: link } = await supabase
      .from('tenant_property_links')
      .select('property_id, unit_id, sub_unit_id, rent_amount, properties ( id, name, address1 ), units ( name ), sub_units ( name )')
      .eq('tenant_id', record.id)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!link?.property_id) continue;

    const prop = (link as any).properties as { name?: string; address1?: string } | null;
    // Separate query so a missing etransfer_email column (migration not run) can't break the lookup.
    const { data: payTo } = await supabase
      .from('properties')
      .select('etransfer_email')
      .eq('id', link.property_id)
      .maybeSingle();

    return {
      tenantRecordId: record.id,
      propertyId: link.property_id,
      propertyLabel: placeName(prop?.name, prop?.address1),
      roomLabel: roomLabelOf((link as any).units?.name, (link as any).sub_units?.name),
      rentAmount: Number(link.rent_amount) || Number(record.rent_amount) || 0,
      etransferEmail: ((payTo as { etransfer_email?: string | null } | null)?.etransfer_email || '').trim() || null,
    };
  }
  return null;
}

/** The signed-in tenant's own payment reports, newest first. */
export async function fetchMyRentPayments(userId: string): Promise<{ data: RentPayment[]; notSetUp: boolean }> {
  const { data, error } = await supabase
    .from('rent_payments')
    .select('*')
    .eq('tenant_user_id', userId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) {
    if (isPaymentsNotSetUp(error)) return { data: [], notSetUp: true };
    console.error('Error loading rent payments:', error);
    return { data: [], notSetUp: false };
  }
  return { data: (data || []) as RentPayment[], notSetUp: false };
}

export async function submitRentPayment(input: {
  amount: number;
  paidOn: string; // YYYY-MM-DD
  method: Exclude<RentPaymentMethod, 'card'>;
  note?: string;
  propertyId?: string;
}): Promise<{ id?: string; error?: string; notSetUp?: boolean }> {
  const { data, error } = await supabase.rpc('submit_rent_payment', {
    p_amount: input.amount,
    p_paid_on: input.paidOn,
    p_method: input.method,
    p_note: input.note?.trim() || null,
    p_property_id: input.propertyId || null,
  });
  if (error) {
    if (isPaymentsNotSetUp(error)) return { notSetUp: true, error: "Payments aren't set up yet." };
    console.error('Error submitting rent payment:', error);
    return { error: friendlyError(error) };
  }
  return { id: data as string };
}

/**
 * Payments waiting for the signed-in landlord/manager (RLS limits rows to properties they
 * own or manage). Pass `tenantRecordId` to show one tenant only.
 */
export async function fetchPaymentsToVerify(
  userId: string,
  opts: { tenantRecordId?: string } = {}
): Promise<{ data: RentPaymentToVerify[]; notSetUp: boolean }> {
  let query = supabase
    .from('rent_payments')
    .select('*')
    .eq('status', 'submitted')
    .neq('tenant_user_id', userId)
    .order('paid_on', { ascending: true })
    .order('created_at', { ascending: true });
  if (opts.tenantRecordId) query = query.eq('tenant_record_id', opts.tenantRecordId);

  const { data, error } = await query;
  if (error) {
    if (isPaymentsNotSetUp(error)) return { data: [], notSetUp: true };
    console.error('Error loading payments to verify:', error);
    return { data: [], notSetUp: false };
  }
  const rows = (data || []) as RentPayment[];
  if (rows.length === 0) return { data: [], notSetUp: false };

  const unique = (ids: (string | null)[]) => [...new Set(ids.filter(Boolean) as string[])];
  const [tenants, properties, units, subUnits] = await Promise.all([
    supabase.from('tenants').select('id, first_name, last_name').in('id', unique(rows.map(r => r.tenant_record_id))),
    supabase.from('properties').select('id, name, address1').in('id', unique(rows.map(r => r.property_id))),
    supabase.from('units').select('id, name').in('id', unique(rows.map(r => r.unit_id))),
    supabase.from('sub_units').select('id, name').in('id', unique(rows.map(r => r.sub_unit_id))),
  ]);
  const byId = <T extends { id: string }>(list: T[] | null) => new Map((list || []).map(item => [item.id, item]));
  const tenantMap = byId(tenants.data as { id: string; first_name?: string; last_name?: string }[] | null);
  const propertyMap = byId(properties.data as { id: string; name?: string; address1?: string }[] | null);
  const unitMap = byId(units.data as { id: string; name?: string }[] | null);
  const subUnitMap = byId(subUnits.data as { id: string; name?: string }[] | null);

  return {
    notSetUp: false,
    data: rows.map(row => {
      const t = row.tenant_record_id ? tenantMap.get(row.tenant_record_id) : undefined;
      const p = propertyMap.get(row.property_id);
      const room = roomLabelOf(
        row.unit_id ? unitMap.get(row.unit_id)?.name : null,
        row.sub_unit_id ? subUnitMap.get(row.sub_unit_id)?.name : null
      );
      return {
        ...row,
        amount: Number(row.amount) || 0,
        tenantName: [t?.first_name, t?.last_name].filter(Boolean).join(' ').trim() || 'Tenant',
        placeLabel: [placeName(p?.name, p?.address1), room].filter(Boolean).join(' · '),
      };
    }),
  };
}

export async function reviewRentPayment(
  paymentId: string,
  approve: boolean,
  note?: string
): Promise<{ transactionId?: string | null; error?: string }> {
  const { data, error } = await supabase.rpc('review_rent_payment', {
    p_payment_id: paymentId,
    p_approve: approve,
    p_note: note?.trim() || null,
  });
  if (error) {
    console.error('Error reviewing rent payment:', error);
    return { error: isPaymentsNotSetUp(error) ? "Payments aren't set up yet." : friendlyError(error) };
  }
  return { transactionId: (data as string | null) ?? null };
}

/** The property's e-Transfer email (landlord side). */
export async function fetchPropertyEtransferEmail(
  propertyId: string
): Promise<{ email: string | null; notSetUp: boolean }> {
  const { data, error } = await supabase
    .from('properties')
    .select('etransfer_email')
    .eq('id', propertyId)
    .maybeSingle();
  if (error) {
    if (isPaymentsNotSetUp(error)) return { email: null, notSetUp: true };
    console.error('Error loading e-Transfer email:', error);
    return { email: null, notSetUp: false };
  }
  return {
    email: ((data as { etransfer_email?: string | null } | null)?.etransfer_email || '').trim() || null,
    notSetUp: false,
  };
}

export async function updatePropertyEtransferEmail(
  propertyId: string,
  email: string | null
): Promise<{ error?: string; notSetUp?: boolean }> {
  const { error } = await supabase
    .from('properties')
    .update({ etransfer_email: email?.trim() || null })
    .eq('id', propertyId);
  if (error) {
    if (isPaymentsNotSetUp(error)) return { notSetUp: true, error: "Payments aren't set up yet." };
    console.error('Error saving e-Transfer email:', error);
    return { error: 'Could not save the e-Transfer email. Please try again.' };
  }
  return {};
}
