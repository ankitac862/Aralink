/**
 * Property managers — client API.
 *
 * Server side: supabase/migrations/20261216000000_property_managers.sql
 * Spec: docs/superpowers/specs/2026-12-16-property-managers-design.md
 *
 * Landlords assign / change / remove one manager per property (by name + email of an
 * existing Property Manager account). Managers can add a property for a registered
 * landlord. The bell entries are written server-side; the device push is sent from here
 * (fire-and-forget). Reads tolerate the migration not being applied (`notSetUp: true`).
 */
import { triggerPushNotification } from '@/lib/sendPushNotification';
import { supabase } from '@/lib/supabase';

export interface PersonRef {
  id: string;
  name: string | null;
  email: string | null;
}

export interface PropertyPeople {
  /** True when the signed-in user owns the property (false: they manage it). */
  isOwner: boolean;
  landlord: PersonRef | null;
  manager: PersonRef | null;
}

export interface ManagedProperty {
  propertyId: string;
  label: string;
  /** "City, Province", or null. */
  area: string | null;
  landlordId: string;
  landlordName: string | null;
  landlordEmail: string | null;
  since: string;
}

/** Fields of the Add Property form, in database column names. */
export interface NewPropertyFields {
  address1: string;
  address2?: string | null;
  city?: string;
  state?: string;
  zip_code?: string;
  country?: string;
  property_type?: string;
  rent_complete_property?: boolean | null;
  description?: string | null;
  photos?: string[] | null;
  parking_included?: boolean | null;
  rent_amount?: number | null;
  utilities?: Record<string, unknown> | null;
}

const NOT_SET_UP_CODES = new Set(['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883']);

/** True when the property-managers migration hasn't been applied (missing function). */
export function isManagersNotSetUp(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return !!code && NOT_SET_UP_CODES.has(code);
}

/** Loose email check for form validation (the server decides whether the account exists). */
export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function friendlyError(error: unknown, context: 'manage' | 'add-property' = 'manage'): string {
  const message = ((error as { message?: string } | null)?.message || '').toLowerCase();
  // On the add-property path, "not allowed" means the caller's account isn't a property manager.
  if (context === 'add-property' && message.includes('not allowed')) {
    return "Your account isn't set up as a Property Manager, so you can't add a property for a landlord. Please contact support.";
  }
  if (message.includes('manager not found')) {
    return 'No property manager account with that email. Ask them to sign up as a Property Manager first.';
  }
  if (message.includes('landlord not found')) {
    return 'No landlord account with that email. Ask them to sign up as a Landlord first.';
  }
  if (message.includes('name does not match')) return "That name doesn't match the account for this email.";
  if (message.includes('already managed')) return 'This property already has a different manager.';
  if (message.includes('address required')) return 'Please enter the street address.';
  if (message.includes('not allowed')) return 'Only the landlord can change the manager of this property.';
  if (message.includes('property not found')) return 'This property no longer exists.';
  if (isManagersNotSetUp(error)) return "Property managers aren't available yet. Please try again later.";
  return 'Something went wrong. Please try again.';
}

function toPerson(raw: unknown): PersonRef | null {
  const p = raw as { id?: string; name?: string | null; email?: string | null } | null;
  if (!p?.id) return null;
  return { id: p.id, name: p.name ?? null, email: p.email ?? null };
}

// ── Reads ────────────────────────────────────────────────────────────────────

/** Landlord + current manager of a property (owner or its manager only). */
export async function fetchPropertyPeople(
  propertyId: string,
): Promise<{ people: PropertyPeople | null; notSetUp: boolean }> {
  const { data, error } = await supabase.rpc('get_property_people', { p_property_id: propertyId });
  if (error) {
    const notSetUp = isManagersNotSetUp(error);
    if (!notSetUp) console.warn('fetchPropertyPeople:', error.message);
    return { people: null, notSetUp };
  }
  const raw = (data || {}) as { is_owner?: boolean; landlord?: unknown; manager?: unknown };
  return {
    people: { isOwner: !!raw.is_owner, landlord: toPerson(raw.landlord), manager: toPerson(raw.manager) },
    notSetUp: false,
  };
}

/** The signed-in manager's properties and their landlords. */
export async function fetchMyManagedProperties(): Promise<{ properties: ManagedProperty[]; notSetUp: boolean }> {
  const { data, error } = await supabase.rpc('get_my_managed_properties');
  if (error) {
    const notSetUp = isManagersNotSetUp(error);
    if (!notSetUp) console.warn('fetchMyManagedProperties:', error.message);
    return { properties: [], notSetUp };
  }
  const rows = (data || []) as {
    property_id: string;
    label: string;
    area: string | null;
    landlord_id: string;
    landlord_name: string | null;
    landlord_email: string | null;
    since: string;
  }[];
  return {
    properties: rows.map((r) => ({
      propertyId: r.property_id,
      label: r.label,
      area: r.area,
      landlordId: r.landlord_id,
      landlordName: r.landlord_name,
      landlordEmail: r.landlord_email,
      since: r.since,
    })),
    notSetUp: false,
  };
}

// ── Landlord ─────────────────────────────────────────────────────────────────

/** Assigns (or replaces) the property's manager. */
export async function assignPropertyManager(
  propertyId: string,
  name: string,
  email: string,
): Promise<{ manager?: PersonRef; error?: string }> {
  const { data, error } = await supabase.rpc('assign_property_manager', {
    p_property_id: propertyId,
    p_manager_name: name.trim(),
    p_manager_email: email.trim(),
  });
  if (error) return { error: friendlyError(error) };

  const raw = (data || {}) as {
    manager_id?: string;
    manager_name?: string | null;
    previous_manager_ids?: string[];
    changed?: boolean;
  };
  if (!raw.manager_id) return { error: friendlyError(null) };

  if (raw.changed) {
    void triggerPushNotification({
      userId: raw.manager_id,
      title: 'New property to manage',
      body: "You've been added as the property manager.",
      data: { type: 'manager_assigned', propertyId },
    });
    for (const previous of raw.previous_manager_ids || []) {
      void triggerPushNotification({
        userId: previous,
        title: 'Removed as property manager',
        body: "You no longer manage one of your properties.",
        data: { type: 'manager_removed' },
      });
    }
  }
  return { manager: { id: raw.manager_id, name: raw.manager_name ?? null, email: email.trim() } };
}

/** Removes the property's manager. */
export async function removePropertyManager(propertyId: string): Promise<{ error?: string }> {
  const { data, error } = await supabase.rpc('remove_property_manager', { p_property_id: propertyId });
  if (error) return { error: friendlyError(error) };
  for (const removed of (data || []) as string[]) {
    void triggerPushNotification({
      userId: removed,
      title: 'Removed as property manager',
      body: "You no longer manage one of your properties.",
      data: { type: 'manager_removed' },
    });
  }
  return {};
}

// ── Manager ──────────────────────────────────────────────────────────────────

/** A manager adds a property for a registered landlord (or links to the landlord's existing one). */
export async function createPropertyForLandlord(input: {
  landlordName: string;
  landlordEmail: string;
  property: NewPropertyFields;
}): Promise<{ propertyId?: string; wasExisting?: boolean; error?: string }> {
  const { data, error } = await supabase.rpc('create_property_for_landlord', {
    p_landlord_name: input.landlordName.trim(),
    p_landlord_email: input.landlordEmail.trim(),
    p_property: input.property,
  });
  if (error) return { error: friendlyError(error, 'add-property') };

  const raw = (data || {}) as { property_id?: string; was_existing?: boolean; landlord_id?: string };
  if (!raw.property_id) return { error: friendlyError(null) };

  if (raw.landlord_id) {
    void triggerPushNotification({
      userId: raw.landlord_id,
      title: 'Property added by your manager',
      body: input.property.address1,
      data: { type: 'manager_added_property', propertyId: raw.property_id },
    });
  }
  return { propertyId: raw.property_id, wasExisting: !!raw.was_existing };
}
