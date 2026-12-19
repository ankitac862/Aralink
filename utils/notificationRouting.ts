import type { useRouter } from 'expo-router';

import { fetchPropertyById } from '@/lib/supabase';

type Router = ReturnType<typeof useRouter>;

// Where tapping a notification (Recent Activity, View All, Notifications tab) takes the user.
// Kept in one place so every list opens the same screen for the same notification.

export interface RoutableNotification {
  type: string;
  title?: string;
  data?: unknown;
}

export function parseNotificationData(raw: unknown): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object') return raw as Record<string, any>;
  return {};
}

function readIds(data: Record<string, any>) {
  return {
    propertyId: data.propertyId || data.property_id,
    leaseId: data.leaseId || data.lease_id,
    inviteId: data.inviteId || data.invite_id,
    unitId: data.unitId || data.unit_id,
    subUnitId: data.subUnitId || data.sub_unit_id || data.roomId,
    requestId: data.requestId || data.request_id,
    applicationId: data.applicationId || data.application_id,
    transactionId: data.transactionId || data.transaction_id,
    conversationId: data.conversationId || data.conversation_id,
  };
}

/** Landlords and managers: open the record the notification is about (never tenant flows). */
function openForLandlord(router: Router, notif: RoutableNotification): boolean {
  const data = parseNotificationData(notif.data);
  const ids = readIds(data);
  const type = (notif.type || '').toLowerCase();
  const title = (notif.title || '').toLowerCase();
  const go = (href: string) => router.push(href as any);

  if (ids.requestId || type.includes('maintenance') || title.includes('maintenance')) {
    go(ids.requestId ? `/landlord-maintenance-detail?id=${ids.requestId}` : '/landlord-maintenance-overview');
    return true;
  }

  switch (type) {
    case 'application':
    case 'application_approved':
    case 'application_rejected':
      go(ids.applicationId ? `/landlord-application-review?id=${ids.applicationId}` : '/landlord-applications');
      return true;
    case 'property_added':
    case 'manager_assigned':
    case 'manager_added_property':
      go(ids.propertyId ? `/property-detail?id=${ids.propertyId}` : '/properties');
      return true;
    case 'manager_removed':
      // They no longer have access to that property.
      go('/properties');
      return true;
    case 'payment':
    case 'expense':
      go(ids.transactionId ? `/transaction-detail?id=${ids.transactionId}` : '/accounting');
      return true;
    case 'rent_payment':
      // A tenant reported paying rent: the "to verify" list sits at the top of Accounting.
      go('/accounting');
      return true;
    case 'lease':
    case 'lease_received':
    case 'lease_rejected':
    case 'arrival_date_change_request':
      go(ids.leaseId ? `/lease-detail?id=${ids.leaseId}` : '/leases');
      return true;
    case 'chat_message':
      go(ids.conversationId ? `/chat/${ids.conversationId}` : '/(tabs)/messages');
      return true;
    case 'invite':
      go('/tenants');
      return true;
  }

  // Unknown type: fall back to the most specific record we can identify.
  const fallback = ids.applicationId
    ? `/landlord-application-review?id=${ids.applicationId}`
    : ids.leaseId
    ? `/lease-detail?id=${ids.leaseId}`
    : ids.transactionId
    ? `/transaction-detail?id=${ids.transactionId}`
    : ids.propertyId
    ? `/property-detail?id=${ids.propertyId}`
    : null;
  if (!fallback) return false;
  go(fallback);
  return true;
}

/** Tenants and applicants. */
async function openForTenant(router: Router, notif: RoutableNotification): Promise<boolean> {
  const data = parseNotificationData(notif.data);
  const { propertyId, leaseId, inviteId, unitId, subUnitId, requestId, applicationId, conversationId } = readIds(data);
  const type = (notif.type || '').toLowerCase();
  const title = (notif.title || '').toLowerCase();
  const go = (href: string) => router.push(href as any);

  const openLeaseStart = async (fromInvite: boolean) => {
    if (!propertyId) return false;
    let address = data.propertyAddress || data.property_address || '';
    if (!address) {
      const p = await fetchPropertyById(propertyId);
      if (p) address = [p.address1, p.city, p.state, p.zip_code].filter(Boolean).join(', ');
    }
    router.push({
      pathname: '/tenant-lease-start',
      params: {
        propertyId,
        address: address || '',
        unitId: unitId || '',
        subUnitId: subUnitId || '',
        inviteId: inviteId || '',
        fromInvite: fromInvite || !!inviteId ? 'true' : 'false',
      },
    } as any);
    return true;
  };

  if (requestId || type.includes('maintenance') || title.includes('maintenance')) {
    go(requestId ? `/tenant-maintenance-detail?id=${requestId}` : '/tenant-maintenance-status');
    return true;
  }
  if (type === 'chat_message') {
    go(conversationId ? `/chat/${conversationId}` : '/(tabs)/messages');
    return true;
  }
  // Must come before the propertyId fallbacks below (these carry a propertyId too).
  if (type === 'rent_payment') {
    go('/pay-rent');
    return true;
  }
  // Landlord notice: it's shown as a banner on the tenant home screen.
  if (type === 'tenant_notice') {
    go('/(tabs)/tenant-dashboard');
    return true;
  }
  // File shared by the landlord: My documents (the screen's route is still /tenant-leases).
  if (type === 'tenant_document') {
    go('/tenant-leases');
    return true;
  }
  if (leaseId || type === 'lease' || type === 'lease_received' || type === 'lease_rejected' || title.includes('lease agreement')) {
    go(leaseId ? `/tenant-lease-detail?id=${leaseId}` : '/tenant-leases');
    return true;
  }
  if (type === 'invite' || title.includes('invited to apply') || title.includes('invitation')) {
    if (propertyId) return openLeaseStart(true);
    go('/invite');
    return true;
  }
  if (type === 'application_approved' || type === 'application_rejected') {
    // A decision exists, so show its status rather than starting a fresh application.
    if (applicationId) {
      go('/tenant-lease-status');
      return true;
    }
    if (propertyId) return openLeaseStart(false);
  }
  if (propertyId && (type === 'announcement' || title.includes('assigned'))) {
    go('/(tabs)/tenant-dashboard');
    return true;
  }
  if (propertyId && (await openLeaseStart(false))) return true;
  if (applicationId) {
    go('/tenant-lease-status');
    return true;
  }
  if (title.includes('assigned') || title.includes('your property')) {
    go('/(tabs)/tenant-dashboard');
    return true;
  }
  return false;
}

/** Opens the screen for a notification. Returns false when there was nothing to open. */
export async function openNotification(
  router: Router,
  notif: RoutableNotification,
  role: string | null | undefined
): Promise<boolean> {
  if (role === 'landlord' || role === 'manager') return openForLandlord(router, notif);
  return openForTenant(router, notif);
}

// ── Push notifications ───────────────────────────────────────────────────────

/** A tapped push: its data.type, its title and its data payload. */
export interface PushTap {
  type: string;
  title?: string;
  data: Record<string, any>;
}

/**
 * True once the root layout (app/_layout.tsx) has stopped redirecting: the user is no longer
 * on the splash or sign-in screens, and is on their own dashboard. A screen opened before
 * that would be replaced by the redirect.
 */
export function navigationSettled(role: string | null | undefined, segments: readonly string[]): boolean {
  const [first, second] = segments;
  if (!first || first === 'splash' || first === '(auth)') return false;
  if (first === '(tabs)') {
    // The tabs fall back to the landlord dashboard; tenants are then moved to theirs.
    return role === 'tenant' ? second !== 'landlord-dashboard' : second !== 'tenant-dashboard';
  }
  return true;
}

/**
 * Opens the screen for a tapped push: the same screen as tapping that alert in the app, so
 * it follows the user's role. Falls back to the alerts list. Never throws.
 */
export async function openPushNotification(
  router: Router,
  tap: PushTap,
  role: string | null | undefined
): Promise<void> {
  try {
    // Chat pushes are titled with the sender's name, which the routing above would read as a
    // hint (e.g. "… Maintenance"). They always open the conversation.
    if (tap.type.toLowerCase() === 'chat_message') {
      const conversationId = tap.data.conversationId || tap.data.conversation_id;
      router.push((conversationId ? `/chat/${conversationId}` : '/(tabs)/messages') as any);
      return;
    }
    const opened = await openNotification(router, { type: tap.type, title: tap.title, data: tap.data }, role);
    if (!opened) router.push('/notifications' as any);
  } catch (navError) {
    console.error('⚠️ Navigation from push notification failed:', navError);
  }
}
