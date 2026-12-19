import { supabase } from '@/lib/supabase';

/** Profile id for an email, matched as typed or in lower case (sign-up stores it lower case). */
export async function findProfileIdByEmail(email: string): Promise<string | null> {
  const trimmed = email.trim();
  if (!trimmed) return null;
  const { data } = await supabase
    .from('profiles')
    .select('id')
    .in('email', Array.from(new Set([trimmed, trimmed.toLowerCase()])))
    .limit(1);
  return data?.[0]?.id ?? null;
}

/**
 * The login (auth user id) of the person a `tenants` row describes, or null if they haven't
 * signed up, plus the row's property.
 *
 * tenants.user_id is unreliable: it holds either the tenant's own login or whoever created the
 * row (the landlord, or a property manager). It's only trusted when it isn't the caller, the
 * property's owner, or another landlord or manager account. Otherwise the tenant's email is
 * matched against profiles.
 */
export async function resolveTenantLogin(
  tenantRowId: string,
  callerId: string | undefined,
): Promise<{ userId: string | null; propertyId: string | null }> {
  const { data: row } = await supabase
    .from('tenants')
    .select('user_id, email, property_id')
    .eq('id', tenantRowId)
    .maybeSingle();
  const propertyId = row?.property_id ? String(row.property_id) : null;

  if (row?.user_id && row.user_id !== callerId) {
    let ownerId: string | null = null;
    if (propertyId) {
      const { data: prop } = await supabase.from('properties').select('user_id').eq('id', propertyId).maybeSingle();
      ownerId = prop?.user_id ?? null;
    }
    if (row.user_id !== ownerId) {
      const { data: profile } = await supabase.from('profiles').select('user_type').eq('id', row.user_id).maybeSingle();
      const type = profile?.user_type;
      if (type !== 'landlord' && type !== 'manager') return { userId: row.user_id, propertyId };
    }
  }

  const userId = await findProfileIdByEmail(row?.email || '');
  return { userId, propertyId };
}
