import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  Image,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import React, { useState, useEffect, useRef } from 'react';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import {
  activateScheduledTenancyForUser,
  fetchTenantNotifications,
  fetchLeasesByTenant,
  fetchApplicantLeaseOverview,
  DbLease,
} from '@/lib/supabase';
import { getActivityIconInfo } from '@/utils/activityIcon';
import { NotificationBell } from '@/components/notification-bell';
import { useUnreadNotificationsStore } from '@/store/unreadNotificationsStore';
import { RentDueBanner } from '@/components/rent-due-banner';
import { TenantNoticeBanner } from '@/components/tenant-notice-banner';
import { toISODateLocal } from '@/lib/dateUtils';
import { computeRentStatus, type RentDue } from '@/lib/rentStatus';
import { dismissNotice, fetchMyNotices, fetchMyRentStatus, type TenantNotice } from '@/lib/tenantNotices';

interface Announcement {
  id: string;
  icon: string;
  title: string;
  description: string;
  createdAt: string;
  type?: string;
  data?: any;
  is_read?: boolean;
}

interface PendingInvite {
  id: string;
  notificationId?: string;
  inviteId?: string;
  propertyId: string;
  propertyAddress: string;
  unitId?: string;
  subUnitId?: string;
}

interface ApplicationSummary {
  id: string;
  status: string;
  propertyId?: string;
  propertyLabel?: string;
  leaseId?: string;
  leaseStatus?: string;
}

// Lease statuses the tenant can open: sent to them or further. Earlier ones
// (draft / generated / uploaded) are still the landlord's working copy.
const TENANT_VISIBLE_LEASE_STATUSES = ['sent', 'pending_signature', 'signed', 'signed_pending_move_in', 'active'];

function leaseStatusText(status?: string) {
  switch (status) {
    case 'sent':
    case 'pending_signature':
      return 'Sign & email to your landlord';
    case 'signed':
      return 'Signed by you · awaiting landlord';
    case 'signed_pending_move_in':
      return 'Fully signed';
    case 'active':
      return 'Active';
    default:
      return 'Ready to view';
  }
}

interface QuickAction {
  id: string;
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  route: string;
  /** Full-width row tile (with subtitle and chevron) instead of a half-width square. */
  wide?: boolean;
  subtitle?: string;
}

const QUICK_ACTIONS: QuickAction[] = [
  { id: 'repair', icon: 'wrench-outline', label: 'Request a repair', route: '/tenant-maintenance-request' },
  { id: 'requests', icon: 'clipboard-text-outline', label: 'My requests', route: '/tenant-maintenance-status' },
  { id: 'leases', icon: 'folder-outline', label: 'My documents', route: '/tenant-leases' },
  { id: 'message', icon: 'message-text-outline', label: 'Message landlord / manager', route: '/tenant-start-chat' },
  {
    id: 'pay',
    icon: 'cash-multiple',
    label: 'Pay rent',
    subtitle: 'e-Transfer or record a payment',
    route: '/pay-rent',
    wide: true,
  },
];

const APPLICATION_STEPS = ['Applied', 'In review', 'Approved', 'Lease', 'Move-in'];

// Application statuses that mean "this application is still going" (so don't offer to start another).
const ACTIVE_APPLICATION_STATUSES = [
  'submitted',
  'under_review',
  'approved',
  'lease_ready',
  'lease_sent',
  'lease_signed',
  'move_in_approved',
];

/** Combines the application row with its lease so the dashboard reflects the furthest stage reached. */
function effectiveApplicationStatus(app: ApplicationSummary): string {
  const lease = app.leaseStatus;
  if (app.status === 'rejected' || app.status === 'move_in_approved' || app.status === 'completed') return app.status;
  if (lease === 'signed' || lease === 'signed_pending_move_in') return 'lease_signed';
  if (lease === 'sent' || lease === 'pending_signature') return 'lease_sent';
  return app.status;
}

function applicationStage(status: string): { completed: number; title: string; detail: string } {
  switch (status) {
    case 'submitted':
      return { completed: 1, title: 'Application submitted', detail: 'Your landlord will review it soon.' };
    case 'under_review':
      return { completed: 1, title: 'Under review', detail: 'Your landlord is reviewing your application.' };
    case 'approved':
      return { completed: 3, title: 'Application approved', detail: 'Your landlord will send your lease next.' };
    case 'lease_ready':
      return { completed: 3, title: 'Lease being prepared', detail: 'Your landlord is preparing your lease.' };
    case 'lease_sent':
      return { completed: 3, title: 'Lease ready to sign', detail: 'Download it, sign it, and email the signed copy to your landlord.' };
    case 'lease_signed':
      return { completed: 4, title: 'Lease signed', detail: 'Waiting for your landlord to confirm move-in.' };
    case 'move_in_approved':
    case 'completed':
      return { completed: 5, title: 'Move-in approved', detail: 'Your home will appear here on your move-in date.' };
    case 'rejected':
      return { completed: 0, title: 'Application not approved', detail: 'Contact your landlord for more details.' };
    default:
      return { completed: 0, title: 'Application in progress', detail: 'Finish and submit your application.' };
  }
}

function initials(name?: string) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return ((parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export default function TenantDashboardScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const sharedUnreadNotifications = useUnreadNotificationsStore((st) => st.count);
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();
  const [, setAnnouncements] = useState<Announcement[]>([]);
  const [tenantInfo, setTenantInfo] = useState<{ name: string; email?: string; avatarUrl?: string } | null>(null);
  const [propertyInfo, setPropertyInfo] = useState<any>(null);
  const [rentStatus, setRentStatus] = useState<any>(null);
  const [coTenants, setCoTenants] = useState<any[]>([]);
  const [pendingInvites, setPendingInvites] = useState<PendingInvite[]>([]);
  const [pendingLeases, setPendingLeases] = useState<DbLease[]>([]);
  const [application, setApplication] = useState<ApplicationSummary | null>(null);
  const [notices, setNotices] = useState<TenantNotice[]>([]);
  const [rentDue, setRentDue] = useState<RentDue | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const openingInvite = useRef(false);

  const isDark = colorScheme === 'dark';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const textPrimaryColor = isDark ? '#FFFFFF' : '#111315';
  const textSecondaryColor = isDark ? '#9BA1A6' : '#5F6468';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const subtleBg = isDark ? '#222428' : '#F2F2F4';
  const successColor = isDark ? '#34D399' : '#059669';
  const dangerColor = isDark ? '#F87171' : '#DC2626';
  const warnBg = isDark ? '#3A2A0A' : '#FEF3C7';
  const warnBorder = isDark ? '#8A5A12' : '#FCD34D';
  const warnText = isDark ? '#FDE68A' : '#92400E';
  const isApplicantOnly = !propertyInfo;

  const loadAll = async () => {
    // allSettled: one failing request must not leave the dashboard stuck on the spinner.
    await Promise.allSettled([loadNotifications(), loadTenantData(), loadPendingLeases(), loadApplication(), loadAttention()]);
    setInitialLoading(false);
  };

  // Load data when screen comes into focus
  useFocusEffect(
    React.useCallback(() => {
      if (user?.id) loadAll();
    }, [user])
  );

  // Reload data when app returns from background (phone sleep / switching apps)
  useEffect(() => {
    const appStateRef = { current: AppState.currentState };
    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const prev = appStateRef.current;
      appStateRef.current = nextState;
      if ((prev === 'background' || prev === 'inactive') && nextState === 'active' && user?.id) {
        loadAll();
      }
    });
    return () => subscription.remove();
  }, [user?.id]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadAll();
    setRefreshing(false);
  };

  const loadPendingLeases = async () => {
    if (!user?.id) return;
    try {
      const leases = await fetchLeasesByTenant(user.id);
      if (leases) {
        // Leases sent to the tenant and waiting for their signature. A merely "generated"
        // lease hasn't been sent yet, so the landlord may still change it.
        setPendingLeases(leases.filter((l) => ['sent', 'pending_signature'].includes(l.status as string)));
      }
    } catch (err) {
      console.error('Error loading pending leases:', err);
    }
  };

  // Landlord notices + the rent-due banner. Both stay empty until the migration is run.
  const loadAttention = async () => {
    if (!user?.id) return;
    const [noticeResult, rentResult] = await Promise.all([fetchMyNotices(), fetchMyRentStatus()]);
    setNotices(noticeResult.notices);
    setRentDue(rentResult.status ? computeRentStatus(rentResult.status, toISODateLocal(new Date())) : null);
  };

  const handleDismissNotice = async (noticeId: string) => {
    setNotices((prev) => prev.filter((n) => n.id !== noticeId));
    const { error } = await dismissNotice(noticeId);
    if (error) {
      Alert.alert('Could not hide notice', error);
      loadAttention();
    }
  };

  const loadApplication = async () => {
    if (!user?.id) return;
    try {
      const { application: app, lease } = await fetchApplicantLeaseOverview(user.id);
      if (!app?.id) {
        setApplication(null);
        return;
      }
      const propertyId = (app.property_id as string) || undefined;
      let propertyLabel: string | undefined;
      if (propertyId) {
        const { supabase } = await import('@/lib/supabase');
        const { data: property } = await supabase
          .from('properties')
          .select('name, address1, city')
          .eq('id', propertyId)
          .maybeSingle();
        propertyLabel = property
          ? [property.address1 || property.name, property.city].filter(Boolean).join(', ')
          : undefined;
      }
      setApplication({
        id: app.id as string,
        status: (app.status as string) || 'submitted',
        propertyId,
        propertyLabel,
        leaseId: lease?.id,
        leaseStatus: lease?.status,
      });
    } catch (err) {
      console.error('Error loading application overview:', err);
    }
  };

  const loadTenantData = async () => {
    if (!user?.id) return;

    try {
      await activateScheduledTenancyForUser(user.id);

      const { supabase } = await import('@/lib/supabase');

      const { data: profile } = await supabase
        .from('profiles')
        .select('full_name, email, avatar_url')
        .eq('id', user.id)
        .single();

      // tenant_property_links.tenant_id points to tenants.id, NOT user.id,
      // so find the tenant record for this user first.
      const { data: tenantRecords } = await supabase
        .from('tenants')
        .select('id, first_name, last_name, email, status, rent_amount')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      const activeTenant = tenantRecords?.find((t) => t.status === 'active') || tenantRecords?.[0];
      const tenantIdToUse = activeTenant?.id || user.id;

      const { data: tenantLink, error: linkError } = await supabase
        .from('tenant_property_links')
        .select(`
          *,
          properties (
            id,
            name,
            address1,
            address2,
            city,
            state,
            zip_code,
            property_type
          ),
          units (
            id,
            name
          ),
          sub_units (
            id,
            name
          )
        `)
        .eq('tenant_id', tenantIdToUse)
        .eq('status', 'active')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (linkError) console.log('❌ Tenant link error:', linkError);

      setTenantInfo({
        // Greet with the user's own account name (editable in Profile); fall back to the
        // landlord-entered tenant record name only if the profile has none.
        name:
          profile?.full_name?.trim() ||
          (activeTenant ? `${activeTenant.first_name} ${activeTenant.last_name}`.trim() : '') ||
          'Tenant',
        email: activeTenant?.email || profile?.email,
        avatarUrl: profile?.avatar_url || undefined,
      });

      if (tenantLink && tenantLink.properties) {
        const prop = tenantLink.properties as any;

        const street = [prop.address1, prop.address2].filter(Boolean).join(', ');
        const cityLine = [prop.city, prop.state, prop.zip_code].filter(Boolean).join(', ');

        // Show only the unit as part of the address (rooms/sub-units are not shown).
        // Only multi-unit buildings (apartments) have a meaningful unit number; single-unit
        // houses get an auto-created "Main Unit" placeholder, which we never show.
        const rawUnit: string =
          prop.property_type === 'multi_unit' ? (tenantLink.units?.name || '').trim() : '';
        const unitName: string | undefined = rawUnit && !/^main unit$/i.test(rawUnit)
          ? /^(unit|apt|apartment|suite)\b/i.test(rawUnit) ? rawUnit : `Unit ${rawUnit}`
          : undefined;

        setPropertyInfo({
          propertyId: tenantLink.property_id,
          unitId: tenantLink.unit_id,
          subUnitId: tenantLink.sub_unit_id,
          name: prop.name,
          street: street || prop.name || 'Your home',
          cityLine,
          address: [street, cityLine].filter(Boolean).join(', '),
          unitName,
        });

        // Rent is stored on the tenant record; the link's rent_amount is usually empty.
        setRentStatus({
          amount: Number(tenantLink.rent_amount) || Number((activeTenant as any)?.rent_amount) || 0,
        });

        await loadCoTenants(tenantLink.id);
      } else {
        setPropertyInfo(null);
        setRentStatus(null);
        setCoTenants([]);
      }
    } catch (error) {
      console.error('❌ Error loading tenant data:', error);
      Alert.alert('Error', 'Failed to load tenant data. Please try again.');
    }
  };

  const loadCoTenants = async (tenantLinkId: string) => {
    try {
      const { supabase } = await import('@/lib/supabase');
      const { data, error } = await supabase
        .from('co_tenants')
        .select('*')
        .eq('tenant_id', tenantLinkId)
        .order('created_at', { ascending: true });

      if (error) {
        console.error('Error loading co-tenants:', error);
        return;
      }
      setCoTenants(data || []);
    } catch (error) {
      console.error('Error fetching co-tenants:', error);
    }
  };

  const loadNotifications = async () => {
    if (!user?.id) return;

    const notifications = await fetchTenantNotifications(user.id);

    const notificationAnnouncements: Announcement[] = notifications.map((notif: any) => ({
      id: notif.id,
      icon: getActivityIconInfo(notif.type).icon,
      title: notif.title,
      description: notif.message,
      createdAt: notif.created_at,
      type: notif.type,
      data: notif.data,
      is_read: notif.is_read,
    }));

    const inviteSummaries = notifications
      .filter((notif: any) => notif.type === 'invite')
      .map((notif: any) => {
        const notifData = notif.data || {};
        const propertyId = notifData.propertyId || '';
        const unitId = notifData.unitId || '';
        const subUnitId = notifData.subUnitId || '';

        return {
          id: `${propertyId}-${unitId}-${subUnitId}-${notif.id}`,
          notificationId: notif.id,
          inviteId: notifData.inviteId || '',
          propertyId,
          propertyAddress: notifData.propertyAddress || 'Invited property',
          unitId,
          subUnitId,
        } as PendingInvite;
      })
      .filter((invite: PendingInvite) => !!invite.propertyId);

    const uniqueInvites = inviteSummaries.filter((invite: PendingInvite, index: number, all: PendingInvite[]) => {
      const inviteKey = `${invite.propertyId}-${invite.unitId || ''}-${invite.subUnitId || ''}`;
      return index === all.findIndex((item) => `${item.propertyId}-${item.unitId || ''}-${item.subUnitId || ''}` === inviteKey);
    });

    setPendingInvites(uniqueInvites);
    useUnreadNotificationsStore.getState().refresh();
    // Show at most 3 most recent activity items
    setAnnouncements(notificationAnnouncements.slice(0, 3));
  };

  const markRead = async (notificationId?: string) => {
    if (!notificationId) return;
    setAnnouncements((prev) => prev.map((a) => (a.id === notificationId ? { ...a, is_read: true } : a)));
    const { markNotificationAsRead } = await import('@/lib/supabase');
    await markNotificationAsRead(notificationId);
  };

  /** Start (or continue) the application for one invited property. */
  const openInvite = async (invite: PendingInvite) => {
    if (openingInvite.current) return;
    openingInvite.current = true;
    try {
      let address = invite.propertyAddress;
      if (!address || address === 'Invited property') {
        const { fetchPropertyById } = await import('@/lib/supabase');
        const property = await fetchPropertyById(invite.propertyId);
        if (!property) {
          Alert.alert(
            'Property not available',
            'The property for this invite could not be loaded. Please contact your landlord.'
          );
          return;
        }
        address = [property.address1, property.address2, property.city, property.state, property.zip_code]
          .filter(Boolean)
          .join(', ');
      }

      router.push({
        pathname: '/tenant-lease-start',
        params: {
          propertyId: invite.propertyId,
          address,
          unitId: invite.unitId || '',
          subUnitId: invite.subUnitId || '',
          inviteId: invite.inviteId || '',
          fromInvite: 'true',
        },
      });
      await markRead(invite.notificationId);
    } finally {
      openingInvite.current = false;
    }
  };

  // Invites still worth acting on: not for the home the tenant already lives in, and not for a
  // property they already have an application going for.
  const activeApplication =
    application && ACTIVE_APPLICATION_STATUSES.includes(effectiveApplicationStatus(application)) ? application : null;
  const actionableInvites = pendingInvites.filter((invite) => {
    const isCurrentHome =
      !!propertyInfo &&
      invite.propertyId === propertyInfo.propertyId &&
      (invite.unitId || '') === (propertyInfo.unitId || '') &&
      (invite.subUnitId || '') === (propertyInfo.subUnitId || '');
    const alreadyApplied = !!activeApplication && activeApplication.propertyId === invite.propertyId;
    return !isCurrentHome && !alreadyApplied;
  });

  const firstName = tenantInfo?.name?.split(' ')[0] || 'there';
  const hasPendingLease = pendingLeases.length > 0;

  // ---------- UI pieces ----------

  const SectionTitle = ({ title, action }: { title: string; action?: { label: string; onPress: () => void } }) => (
    <View style={styles.sectionHeader}>
      <ThemedText accessibilityRole="header" style={[styles.sectionTitle, { color: textPrimaryColor }]}>
        {title}
      </ThemedText>
      {action && (
        <TouchableOpacity onPress={action.onPress} hitSlop={8} accessibilityRole="button">
          <ThemedText style={[styles.sectionAction, { color: textSecondaryColor }]}>{action.label}</ThemedText>
        </TouchableOpacity>
      )}
    </View>
  );

  const renderHeader = () => (
    <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: bgColor }]}>
      <TouchableOpacity
        style={styles.userInfo}
        onPress={() => router.push('/profile')}
        accessibilityRole="button"
        accessibilityLabel="Open profile">
        <View style={[styles.avatar, { backgroundColor: isDark ? '#2A2C30' : '#E4E5E8' }]}>
          {tenantInfo?.avatarUrl ? (
            <Image source={{ uri: tenantInfo.avatarUrl }} style={styles.avatarImage} />
          ) : (
            <ThemedText style={[styles.avatarText, { color: textPrimaryColor }]}>
              {initials(tenantInfo?.name)}
            </ThemedText>
          )}
        </View>
        <View style={styles.greetingWrap}>
          <ThemedText style={[styles.greetingSmall, { color: textSecondaryColor }]}>Welcome back</ThemedText>
          <ThemedText numberOfLines={1} style={[styles.greeting, { color: textPrimaryColor }]}>
            {firstName}
          </ThemedText>
        </View>
      </TouchableOpacity>
      <NotificationBell
        count={sharedUnreadNotifications}
        onPress={() => router.push('/notifications' as any)}
        iconColor={textPrimaryColor}
        ringColor={bgColor}
        max={9}
        style={[styles.bellButton, { backgroundColor: cardBgColor }]}
      />
    </View>
  );

  const renderHomeCard = () => (
    <View style={[styles.homeCard, { backgroundColor: primaryColor }]}>
      <View style={styles.homeTop}>
        <View style={[styles.homeIcon, { backgroundColor: isDark ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.12)' }]}>
          <MaterialCommunityIcons name="home-variant" size={26} color={onPrimaryColor} />
        </View>
        <View style={[styles.activePill, { backgroundColor: isDark ? 'rgba(5,150,105,0.15)' : 'rgba(52,211,153,0.18)' }]}>
          <View style={[styles.activeDot, { backgroundColor: isDark ? '#059669' : '#34D399' }]} />
          <ThemedText style={[styles.activePillText, { color: isDark ? '#047857' : '#A7F3D0' }]}>Active lease</ThemedText>
        </View>
      </View>
      <ThemedText style={[styles.homeLabel, { color: onPrimaryColor, opacity: 0.65 }]}>YOUR HOME</ThemedText>
      <ThemedText style={[styles.homeStreet, { color: onPrimaryColor }]}>
        {[propertyInfo.unitName, propertyInfo.street].filter(Boolean).join(', ')}
      </ThemedText>
      {!!propertyInfo.cityLine && (
        <ThemedText style={[styles.homeCity, { color: onPrimaryColor, opacity: 0.75 }]}>
          {propertyInfo.cityLine}
        </ThemedText>
      )}
      <View style={[styles.homeFooter, { borderTopColor: isDark ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.14)' }]}>
        <View>
          <ThemedText style={[styles.homeFooterLabel, { color: onPrimaryColor, opacity: 0.65 }]}>Monthly rent</ThemedText>
          <ThemedText style={[styles.homeRent, { color: onPrimaryColor }]}>
            {rentStatus?.amount
              ? `$${rentStatus.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : 'See lease'}
          </ThemedText>
        </View>
        <TouchableOpacity
          style={[styles.homeButton, { backgroundColor: onPrimaryColor }]}
          onPress={() => router.push('/tenant-leases')}
          accessibilityRole="button">
          <ThemedText style={[styles.homeButtonText, { color: primaryColor }]}>View lease</ThemedText>
          <MaterialCommunityIcons name="chevron-right" size={18} color={primaryColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderApplicationCard = (app: ApplicationSummary) => {
    const status = effectiveApplicationStatus(app);
    const stage = applicationStage(status);
    const rejected = status === 'rejected';
    const needsSignature = status === 'lease_sent' || hasPendingLease;
    const canMessage = stage.completed >= 3 && !rejected;
    const leaseVisible = !!app.leaseId && TENANT_VISIBLE_LEASE_STATUSES.includes(app.leaseStatus || '');
    const leaseRoute = leaseVisible ? `/tenant-lease-detail?id=${app.leaseId}` : '/tenant-leases';

    return (
      <View style={[styles.card, { backgroundColor: cardBgColor }]}>
        <View style={styles.appHeader}>
          <View
            style={[
              styles.appIcon,
              { backgroundColor: rejected ? (isDark ? '#3B1515' : '#FEE2E2') : isDark ? '#14321E' : '#D1FAE5' },
            ]}>
            <MaterialCommunityIcons
              name={rejected ? 'file-remove-outline' : stage.completed >= 3 ? 'file-check-outline' : 'file-clock-outline'}
              size={24}
              color={rejected ? dangerColor : successColor}
            />
          </View>
          <View style={styles.flex}>
            <ThemedText style={[styles.cardEyebrow, { color: textSecondaryColor }]}>YOUR APPLICATION</ThemedText>
            <ThemedText style={[styles.appTitle, { color: textPrimaryColor }]}>{stage.title}</ThemedText>
          </View>
        </View>

        {!!app.propertyLabel && (
          <View style={[styles.addressRow, { backgroundColor: subtleBg }]}>
            <MaterialCommunityIcons name="map-marker-outline" size={18} color={textSecondaryColor} />
            <ThemedText numberOfLines={2} style={[styles.addressText, { color: textPrimaryColor }]}>
              {app.propertyLabel}
            </ThemedText>
          </View>
        )}

        {!rejected && (
          <View
            style={styles.steps}
            accessible
            accessibilityLabel={`Progress: step ${Math.min(stage.completed + 1, APPLICATION_STEPS.length)} of ${APPLICATION_STEPS.length}`}>
            {APPLICATION_STEPS.map((label, index) => {
              const done = index < stage.completed;
              const current = index === stage.completed;
              return (
                <View key={label} style={styles.step}>
                  <View style={styles.stepTrack}>
                    <View
                      style={[
                        styles.stepLine,
                        { backgroundColor: index === 0 ? 'transparent' : index <= stage.completed ? successColor : borderColor },
                      ]}
                    />
                    <View
                      style={[
                        styles.stepDot,
                        done
                          ? { backgroundColor: successColor, borderColor: successColor }
                          : current
                          ? { backgroundColor: cardBgColor, borderColor: successColor }
                          : { backgroundColor: cardBgColor, borderColor },
                      ]}>
                      {done && <MaterialCommunityIcons name="check" size={11} color="#FFFFFF" />}
                    </View>
                    <View
                      style={[
                        styles.stepLine,
                        {
                          backgroundColor:
                            index === APPLICATION_STEPS.length - 1
                              ? 'transparent'
                              : index < stage.completed
                              ? successColor
                              : borderColor,
                        },
                      ]}
                    />
                  </View>
                  <ThemedText
                    numberOfLines={1}
                    style={[
                      styles.stepLabel,
                      { color: done || current ? textPrimaryColor : textSecondaryColor, fontWeight: current ? '700' : '500' },
                    ]}>
                    {label}
                  </ThemedText>
                </View>
              );
            })}
          </View>
        )}

        <ThemedText style={[styles.appDetail, { color: textSecondaryColor }]}>{stage.detail}</ThemedText>

        {leaseVisible && (
          <TouchableOpacity
            style={[styles.leaseRow, { borderColor }]}
            onPress={() => router.push(leaseRoute as any)}
            accessibilityRole="button"
            accessibilityLabel={`Your lease. ${leaseStatusText(app.leaseStatus)}. Open lease`}>
            <View style={[styles.leaseRowIcon, { backgroundColor: isDark ? '#312E81' : '#E0E7FF' }]}>
              <MaterialCommunityIcons name="file-sign" size={20} color={isDark ? '#818CF8' : '#4F46E5'} />
            </View>
            <View style={styles.flex}>
              <ThemedText style={[styles.leaseRowTitle, { color: textPrimaryColor }]}>Your lease</ThemedText>
              <ThemedText style={[styles.leaseRowText, { color: textSecondaryColor }]}>
                {leaseStatusText(app.leaseStatus)}
              </ThemedText>
            </View>
            <ThemedText style={[styles.leaseRowAction, { color: textPrimaryColor }]}>Open</ThemedText>
            <MaterialCommunityIcons name="chevron-right" size={20} color={textSecondaryColor} />
          </TouchableOpacity>
        )}

        <View style={styles.buttonRow}>
          <TouchableOpacity
            style={[styles.primaryButton, styles.flex, { backgroundColor: primaryColor }]}
            onPress={() => router.push((needsSignature ? leaseRoute : '/tenant-lease-status') as any)}
            accessibilityRole="button">
            <MaterialCommunityIcons
              name={needsSignature ? 'draw-pen' : 'file-search-outline'}
              size={18}
              color={onPrimaryColor}
            />
            <ThemedText style={[styles.primaryButtonText, { color: onPrimaryColor }]}>
              {needsSignature ? 'Review lease' : 'View application'}
            </ThemedText>
          </TouchableOpacity>
          {canMessage && (
            <TouchableOpacity
              style={[styles.iconSquare, { borderColor }]}
              onPress={() => router.push('/tenant-start-chat')}
              accessibilityRole="button"
              accessibilityLabel="Message landlord or property manager">
              <MaterialCommunityIcons name="message-text-outline" size={22} color={textPrimaryColor} />
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  const renderInviteCard = (invite: PendingInvite) => (
    <View key={invite.id} style={[styles.card, { backgroundColor: cardBgColor }]}>
      <View style={styles.appHeader}>
        <View style={[styles.appIcon, { backgroundColor: isDark ? '#1E3A5F' : '#DBEAFE' }]}>
          <MaterialCommunityIcons name="email-open-outline" size={24} color={isDark ? '#60A5FA' : '#2563EB'} />
        </View>
        <View style={styles.flex}>
          <ThemedText style={[styles.cardEyebrow, { color: textSecondaryColor }]}>{"YOU'RE INVITED TO APPLY"}</ThemedText>
          <ThemedText numberOfLines={2} style={[styles.inviteAddress, { color: textPrimaryColor }]}>
            {invite.propertyAddress}
          </ThemedText>
        </View>
      </View>
      <TouchableOpacity
        style={[styles.primaryButton, { backgroundColor: primaryColor }]}
        onPress={() => openInvite(invite)}
        accessibilityRole="button"
        accessibilityLabel={`Start application for ${invite.propertyAddress}`}>
        <MaterialCommunityIcons name="file-document-edit-outline" size={18} color={onPrimaryColor} />
        <ThemedText style={[styles.primaryButtonText, { color: onPrimaryColor }]}>Start application</ThemedText>
      </TouchableOpacity>
    </View>
  );

  const renderLeaseBanner = () => (
    <TouchableOpacity
      style={[styles.banner, { backgroundColor: warnBg, borderColor: warnBorder }]}
      onPress={() =>
        router.push(
          (pendingLeases.length === 1 ? `/tenant-lease-detail?id=${pendingLeases[0].id}` : '/tenant-leases') as any
        )
      }
      accessibilityRole="button"
      accessibilityLabel="Lease signature required. Review and sign.">
      <View style={[styles.bannerIcon, { backgroundColor: isDark ? 'rgba(251,191,36,0.15)' : 'rgba(245,158,11,0.18)' }]}>
        <MaterialCommunityIcons name="file-document-edit-outline" size={22} color={isDark ? '#FCD34D' : '#D97706'} />
      </View>
      <View style={styles.flex}>
        <ThemedText style={[styles.bannerTitle, { color: warnText }]}>Lease signature required</ThemedText>
        <ThemedText style={[styles.bannerText, { color: warnText }]}>
          {pendingLeases.length} agreement{pendingLeases.length > 1 ? 's' : ''} waiting for you
        </ThemedText>
      </View>
      <MaterialCommunityIcons name="chevron-right" size={22} color={warnText} />
    </TouchableOpacity>
  );

  const renderQuickActions = () => (
    <>
      <SectionTitle title="Quick actions" />
      <View style={styles.actionsGrid}>
        {QUICK_ACTIONS.map((action) =>
          action.wide ? (
            <TouchableOpacity
              key={action.id}
              style={[styles.actionTile, styles.actionTileWide, { backgroundColor: cardBgColor }]}
              onPress={() => router.push(action.route as any)}
              accessibilityRole="button"
              accessibilityLabel={action.subtitle ? `${action.label}, ${action.subtitle}` : action.label}>
              <View style={[styles.actionIcon, { backgroundColor: subtleBg }]}>
                <MaterialCommunityIcons name={action.icon} size={22} color={textPrimaryColor} />
              </View>
              <View style={styles.actionWideText}>
                <ThemedText style={[styles.actionLabel, { color: textPrimaryColor }]}>{action.label}</ThemedText>
                {!!action.subtitle && (
                  <ThemedText style={[styles.actionSubtitle, { color: textSecondaryColor }]} numberOfLines={1}>
                    {action.subtitle}
                  </ThemedText>
                )}
              </View>
              <MaterialCommunityIcons name="chevron-right" size={22} color={textSecondaryColor} />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              key={action.id}
              style={[styles.actionTile, { backgroundColor: cardBgColor }]}
              onPress={() => router.push(action.route as any)}
              accessibilityRole="button">
              <View style={[styles.actionIcon, { backgroundColor: subtleBg }]}>
                <MaterialCommunityIcons name={action.icon} size={22} color={textPrimaryColor} />
              </View>
              <ThemedText style={[styles.actionLabel, { color: textPrimaryColor }]}>{action.label}</ThemedText>
            </TouchableOpacity>
          )
        )}
      </View>
    </>
  );

  const renderCoTenants = () => (
    <>
      <SectionTitle title={`Living with you (${coTenants.length})`} />
      <View style={[styles.card, styles.listCard, { backgroundColor: cardBgColor }]}>
        {coTenants.map((coTenant, index) => (
          <View
            key={coTenant.id}
            style={[
              styles.personRow,
              index > 0 && { borderTopColor: borderColor, borderTopWidth: StyleSheet.hairlineWidth },
            ]}>
            <View style={[styles.personAvatar, { backgroundColor: subtleBg }]}>
              <ThemedText style={[styles.personAvatarText, { color: textPrimaryColor }]}>
                {initials(coTenant.full_name)}
              </ThemedText>
            </View>
            <View style={styles.flex}>
              <ThemedText style={[styles.personName, { color: textPrimaryColor }]}>{coTenant.full_name}</ThemedText>
              {!!(coTenant.email || coTenant.phone) && (
                <ThemedText numberOfLines={1} style={[styles.personContact, { color: textSecondaryColor }]}>
                  {[coTenant.email, coTenant.phone].filter(Boolean).join(' · ')}
                </ThemedText>
              )}
            </View>
          </View>
        ))}
      </View>
    </>
  );

  const renderApplicantEmpty = () => (
    <View style={[styles.card, styles.emptyCard, { backgroundColor: cardBgColor }]}>
      <View style={[styles.appIcon, { backgroundColor: subtleBg }]}>
        <MaterialCommunityIcons name="home-search-outline" size={26} color={textSecondaryColor} />
      </View>
      <ThemedText style={[styles.emptyTitle, { color: textPrimaryColor }]}>No home yet</ThemedText>
      <ThemedText style={[styles.emptyText, { color: textSecondaryColor }]}>
        When a landlord invites you to apply, the invite will appear here. If you recently signed a lease, your home
        will appear on your move-in date.
      </ThemedText>
    </View>
  );

  // ---------- Layout ----------

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {renderHeader()}

      {initialLoading ? (
        <View style={styles.loading}>
          <ActivityIndicator size="large" color={primaryColor} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={primaryColor} />}>
          {isApplicantOnly ? (
            <>
              {application && renderApplicationCard(application)}
              {!application && hasPendingLease && renderLeaseBanner()}
              {actionableInvites.map(renderInviteCard)}
              {!application && actionableInvites.length === 0 && !hasPendingLease && renderApplicantEmpty()}
            </>
          ) : (
            <>
              {renderHomeCard()}
              {notices
                .filter((n) => n.severity === 'critical')
                .map((n) => <TenantNoticeBanner key={n.id} notice={n} onDismiss={handleDismissNotice} />)}
              <RentDueBanner status={rentDue} onPress={() => router.push('/pay-rent' as any)} />
              {notices
                .filter((n) => n.severity === 'warning')
                .map((n) => <TenantNoticeBanner key={n.id} notice={n} onDismiss={handleDismissNotice} />)}
              {hasPendingLease && renderLeaseBanner()}
              {renderQuickActions()}
              {actionableInvites.length > 0 && (
                <>
                  <SectionTitle title="New invitations" />
                  {actionableInvites.map(renderInviteCard)}
                </>
              )}
              {coTenants.length > 0 && renderCoTenants()}
            </>
          )}

        </ScrollView>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 32,
    gap: 12,
  },

  // Header
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  userInfo: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImage: {
    width: 48,
    height: 48,
  },
  avatarText: {
    fontSize: 17,
    fontWeight: '700',
  },
  greetingWrap: {
    flex: 1,
  },
  greetingSmall: {
    fontSize: 14,
  },
  greeting: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
  },
  bellButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellBadge: {
    position: 'absolute',
    top: 4,
    right: 2,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: '#EF4444',
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
  },

  // Sections
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingHorizontal: 4,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  sectionAction: {
    fontSize: 14,
    fontWeight: '600',
  },

  // Cards
  card: {
    borderRadius: 18,
    padding: 16,
    gap: 14,
  },
  listCard: {
    paddingVertical: 4,
    gap: 0,
  },
  cardEyebrow: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.6,
  },

  // Home card
  homeCard: {
    borderRadius: 22,
    padding: 20,
  },
  homeTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
  homeIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  activeDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  activePillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  homeLabel: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  homeStreet: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
  },
  homeCity: {
    fontSize: 14,
    marginTop: 4,
  },
  homeFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
    paddingTop: 16,
    borderTopWidth: 1,
  },
  homeFooterLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  homeRent: {
    fontSize: 20,
    fontWeight: '700',
    marginTop: 2,
  },
  homeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingLeft: 16,
    paddingRight: 10,
    minHeight: 40,
    borderRadius: 20,
  },
  homeButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },

  // Application / invite cards
  appHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  appIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appTitle: {
    fontSize: 19,
    lineHeight: 24,
    fontWeight: '700',
    marginTop: 2,
  },
  appDetail: {
    fontSize: 14,
    lineHeight: 20,
  },
  addressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  addressText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
  },
  inviteAddress: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    marginTop: 2,
  },
  steps: {
    flexDirection: 'row',
  },
  step: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
  },
  stepTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  stepLine: {
    flex: 1,
    height: 2,
  },
  stepDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepLabel: {
    fontSize: 11,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 10,
  },
  leaseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  leaseRowIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  leaseRowTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  leaseRowText: {
    fontSize: 13,
    marginTop: 1,
  },
  leaseRowAction: {
    fontSize: 14,
    fontWeight: '600',
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    borderRadius: 14,
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  iconSquare: {
    width: 48,
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Lease banner
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  bannerIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  bannerText: {
    fontSize: 13,
    marginTop: 2,
  },

  // Quick actions
  actionsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  actionTile: {
    width: '48.5%',
    flexGrow: 1,
    borderRadius: 16,
    padding: 14,
    gap: 10,
    minHeight: 96,
  },
  actionIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  actionTileWide: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 72,
  },
  actionWideText: {
    flex: 1,
    minWidth: 0,
  },
  actionSubtitle: {
    fontSize: 13,
    marginTop: 2,
  },

  // People
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
  },
  personAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  personAvatarText: {
    fontSize: 14,
    fontWeight: '700',
  },
  personName: {
    fontSize: 15,
    fontWeight: '600',
  },
  personContact: {
    fontSize: 13,
    marginTop: 1,
  },

  // Activity
  activityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
  },
  activityIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activityTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  activityTitle: {
    flex: 1,
    fontSize: 15,
  },
  activityTime: {
    fontSize: 12,
  },
  activityText: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },

  // Empty
  emptyCard: {
    alignItems: 'center',
    paddingVertical: 24,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
});
