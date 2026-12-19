import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Href, useRouter } from 'expo-router';
import { useState, useRef, useEffect } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
  AppState,
  AppStateStatus,
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import React from 'react';

import AppDatePicker from '@/components/AppDatePicker';
import RentChart from '@/components/RentChart';
import { ThemedText } from '@/components/themed-text';
import { NotificationBell } from '@/components/notification-bell';
import { useUnreadNotificationsStore } from '@/store/unreadNotificationsStore';
import { fmtShortDate, fmtDateTime, toISODateLocal } from '@/lib/dateUtils';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import { usePropertyStore } from '@/store/propertyStore';
import { getUserProfile, supabase, fetchLandlordNotifications, markNotificationAsRead, fetchManagerScopePropertyIds } from '@/lib/supabase';
import { scopeToUser } from '@/lib/dashboardScope';
import { openNotification } from '@/utils/notificationRouting';
import { getActivityIconInfo } from '@/utils/activityIcon';
import { computeRentCollection, type RentCollectionResult, type RentLease, type RentTxn } from '@/lib/rentCollection';

interface RentCollection {
  collected: number;      // rent money received in the period ("Paid")
  overdue: number;        // rent due in the period that isn't covered yet
  total: number;          // rent due in the period (active leases)
  covered: number;        // part of `total` that's settled (see lib/rentCollection)
  paidInAdvance: number;  // part of `covered` paid before a lease started
  month: string;
  year: number;
}

// Rent maths (per-lease matching, advance credit) lives in lib/rentCollection.
// Callers only pass leases with status 'active' and a tenant assigned (see the
// fetch below); the lease's own rent (form_data.baseRent) is what's owed.
const toRentCollection = (r: RentCollectionResult) => ({
  collected: r.received,
  overdue: r.overdue,
  total: r.due,
  covered: r.covered,
  paidInAdvance: r.paidInAdvance,
});

interface DashboardTile {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
  route: string;
}

interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  data?: any;
  created_at: string;
  is_read?: boolean;
}

export default function LandlordDashboardScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const sharedUnreadNotifications = useUnreadNotificationsStore((st) => st.count);
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();
  const { loadFromSupabase } = usePropertyStore();
  
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [userName, setUserName] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [stats, setStats] = useState({
    propertyCount: 0,
    tenantCount: 0,
    leaseCount: 0,
    occupancyRate: 0,
    maintenanceCount: 0,
    applicantCount: 0,
  });
  const [rentCollection, setRentCollection] = useState<RentCollection>({
    collected: 0,
    overdue: 0,
    total: 0,
    covered: 0,
    paidInAdvance: 0,
    // Same short format the period effect uses ("Dec"), so first load doesn't jump either.
    month: new Date().toLocaleDateString('en-US', { month: 'short' }),
    year: new Date().getFullYear(),
  });
  const [rentPeriod, setRentPeriod] = useState<1 | 3 | 6 | 'cr'>(1);
  const [rawRentTxns, setRawRentTxns] = useState<(RentTxn & { amount: number })[]>([]);
  const [rentMonths, setRentMonths] = useState<{ label: string; start: string; end: string }[]>([]);
  const [activeLeaseRents, setActiveLeaseRents] = useState<RentLease[]>([]);

  // Extra dashboard counts (read-only; loaded alongside the main dashboard data)
  const [attention, setAttention] = useState({
    applicationsToReview: 0,
    leasesNotSent: 0,
    awaitingSignedCopy: 0,
    tenantSigned: 0,
    rentToVerify: 0,
    newMaintenance: 0,
  });
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Chart carousel
  const chartScrollRef = useRef<ScrollView>(null);
  const [chartPage, setChartPage] = useState(0);
  const SCREEN_WIDTH = Dimensions.get('window').width - 32; // card width = screen - horizontal padding

  // Income vs Expense data
  const [incomeExpenseData, setIncomeExpenseData] = useState<{ month: string; income: number; expense: number }[]>([]);
  const [incomeExpensePeriod, setIncomeExpensePeriod] = useState<1 | 3 | 6 | 'cr'>(6);

  // Custom range state (shared modal, separate stored ranges per chart)
  const [rentCustomRange, setRentCustomRange] = useState<{ start: string; end: string } | null>(null);
  const [ieCustomRange, setIeCustomRange] = useState<{ start: string; end: string } | null>(null);
  const [crModalTarget, setCrModalTarget] = useState<'rent' | 'ie' | null>(null);
  const [crDraftStart, setCrDraftStart] = useState('');
  const [crDraftEnd, setCrDraftEnd] = useState('');
  const [showCRStartPicker, setShowCRStartPicker] = useState(false);
  const [showCREndPicker, setShowCREndPicker] = useState(false);

  const isDark = colorScheme === 'dark';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const textPrimaryColor = isDark ? '#FFFFFF' : '#111315';
  const textSecondaryColor = isDark ? '#9BA1A6' : '#6E7377';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  // Neutral icon styling used everywhere on the dashboard (no per-item colours).
  const iconBgColor = isDark ? '#26282C' : '#F2F2F4';

  // Load data every time the screen comes into focus so changes from other screens are reflected
  useFocusEffect(
    React.useCallback(() => {
      if (user?.id) {
        setIsLoading(false);
        loadDashboardDataInBackground();
        loadAttentionCounts();
      }
    }, [user?.id])
  );

  // Reload data when app comes back to foreground (e.g. after phone sleep or switching apps)
  useEffect(() => {
    const appStateRef = { current: AppState.currentState };

    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const prev = appStateRef.current;
      appStateRef.current = nextState;
      // fired when returning from background or inactive (phone locked)
      if ((prev === 'background' || prev === 'inactive') && nextState === 'active') {
        if (user?.id) {
          loadDashboardDataInBackground();
          loadAttentionCounts();
        }
      }
    });

    return () => subscription.remove();
  }, [user?.id]);

  // Recalculate rent collection client-side when the period toggle changes.
  // "Total" is reconstructed per-month (not a flat current-rate × months
  // multiplication) so a lease that started or ended partway through a
  // multi-month period only contributes for the months it was actually active.
  useEffect(() => {
    if (rentMonths.length < 12) return;

    let periodMonths: { start: string; end: string }[];
    let firstLabel: string;

    if (rentPeriod === 'cr') {
      if (!rentCustomRange) return;
      // Break the custom range into per-month buckets, clamped to the range —
      // mirrors the income/expense chart's custom-range month-splitting below.
      periodMonths = [];
      const d = new Date(rentCustomRange.start + 'T00:00:00');
      d.setDate(1);
      const endD = new Date(rentCustomRange.end + 'T00:00:00');
      endD.setDate(1);
      while (d <= endD) {
        const monthStart = toISODateLocal(new Date(d.getFullYear(), d.getMonth(), 1));
        const monthEnd = toISODateLocal(new Date(d.getFullYear(), d.getMonth() + 1, 0));
        periodMonths.push({
          start: monthStart < rentCustomRange.start ? rentCustomRange.start : monthStart,
          end: monthEnd > rentCustomRange.end ? rentCustomRange.end : monthEnd,
        });
        d.setMonth(d.getMonth() + 1);
      }
      firstLabel = new Date(rentCustomRange.start + 'T00:00:00').toLocaleDateString('en-US', { month: 'long' });
    } else {
      const selectedMonths = rentMonths.slice(12 - rentPeriod);
      periodMonths = selectedMonths;
      firstLabel = selectedMonths[0].label;
    }

    // Pass every loaded transaction, not just this period's: a payment made
    // before a lease started is credited to that lease's first month.
    const result = computeRentCollection(activeLeaseRents, rawRentTxns, periodMonths);
    setRentCollection({ ...toRentCollection(result), month: firstLabel, year: new Date().getFullYear() });
  }, [rentPeriod, rentCustomRange, rawRentTxns, rentMonths, activeLeaseRents]);

  // Recalculate income vs expense client-side when period changes
  useEffect(() => {
    if (rawRentTxns.length === 0 && rentMonths.length === 0) return;
    const months: { label: string; start: string; end: string }[] = [];

    if (incomeExpensePeriod === 'cr') {
      if (!ieCustomRange) return;
      // iterate from the 1st of each month so day-31 starts can't skip months
      // and the end month is always included
      const d = new Date(ieCustomRange.start + 'T00:00:00');
      d.setDate(1);
      const endD = new Date(ieCustomRange.end + 'T00:00:00');
      endD.setDate(1);
      while (d <= endD) {
        const monthStart = toISODateLocal(new Date(d.getFullYear(), d.getMonth(), 1));
        const monthEnd = toISODateLocal(new Date(d.getFullYear(), d.getMonth() + 1, 0));
        // clamp partial first/last months to the selected range
        const start = monthStart < ieCustomRange.start ? ieCustomRange.start : monthStart;
        const end = monthEnd > ieCustomRange.end ? ieCustomRange.end : monthEnd;
        months.push({ label: d.toLocaleDateString('en-US', { month: 'short' }), start, end });
        d.setMonth(d.getMonth() + 1);
      }
    } else {
      const d = new Date();
      // Reset to day 1 BEFORE doing month arithmetic — setMonth on a date
      // that's still on day 29/30/31 silently rolls into the next month
      // whenever it lands on a shorter month (e.g. July 31 minus a few
      // months walks through September/April/June, none of which have 31
      // days), shifting every subsequent month in the loop forward by one.
      d.setDate(1);
      d.setMonth(d.getMonth() - (incomeExpensePeriod - 1));
      for (let i = 0; i < incomeExpensePeriod; i++) {
        const start = new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split('T')[0];
        const end = new Date(d.getFullYear(), d.getMonth() + 1, 0).toISOString().split('T')[0];
        months.push({ label: d.toLocaleDateString('en-US', { month: 'short' }), start, end });
        d.setMonth(d.getMonth() + 1);
      }
    }

    const result = months.map(({ label, start, end }) => {
      const bucket = rawRentTxns.filter(t => t.date >= start && t.date <= end);
      const income = bucket.filter(t => t.type === 'income' && t.status !== 'pending').reduce((s, t) => s + (t.amount || 0), 0);
      const expense = bucket.filter(t => t.type === 'expense' && t.status !== 'pending').reduce((s, t) => s + (t.amount || 0), 0);
      return { month: label, income, expense };
    });
    setIncomeExpenseData(result);
  }, [incomeExpensePeriod, ieCustomRange, rawRentTxns, rentMonths]);

  // Load data in background without blocking UI
  const loadDashboardDataInBackground = async () => {
    if (!user?.id) return;
    
    try {
      // OPTIMIZATION 6: Don't await these, let them load in background
      // This shows the dashboard instantly while loading data
      
      // Load profile asynchronously
      getUserProfile(user.id).then(profile => {
        if (profile?.full_name) {
          setUserName(profile.full_name.split(' ')[0]);
        }
      }).catch(err => console.error('Profile load error:', err));

      // Load properties asynchronously
      loadFromSupabase(user.id).catch(err => console.error('Properties load error:', err));

      // Build last-12-months labels (supports all period options: 1M/3M/6M/12M)
      const months: { label: string; start: string; end: string }[] = [];
      const dMonth = new Date();
      // Reset to day 1 BEFORE doing month arithmetic — see the identical fix
      // (and explanation) in the income/expense month-builder below.
      dMonth.setDate(1);
      dMonth.setMonth(dMonth.getMonth() - 11);

      for (let i = 0; i < 12; i++) {
        const start = new Date(dMonth.getFullYear(), dMonth.getMonth(), 1).toISOString().split('T')[0];
        const end = new Date(dMonth.getFullYear(), dMonth.getMonth() + 1, 0).toISOString().split('T')[0];
        months.push({
          label: dMonth.toLocaleDateString('en-US', { month: 'short' }),
          start,
          end,
        });
        dMonth.setMonth(dMonth.getMonth() + 1);
      }

      // Property managers: rows on the properties they manage belong to the landlord, so
      // each query also takes in those properties. Landlords have no scope (null) and run
      // exactly the queries they always did.
      const scopeIds = await fetchManagerScopePropertyIds(user.id);

      // Fetch ALL transactions for the last 12 months
      const [
        { count: propertyCount },
        { count: tenantCount },
        { count: leaseCount },
        { count: maintenanceCount },
        { count: applicantCount },
        { data: leaseData },
        { data: txns }
      ] = await Promise.all([
        scopeIds
          ? supabase.from('properties').select('id', { count: 'exact', head: true }).in('id', scopeIds)
          : supabase.from('properties').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
        scopeIds
          ? supabase.from('tenant_property_links').select('id', { count: 'exact', head: true }).in('property_id', scopeIds).eq('status', 'active')
          : supabase.from('tenant_property_links').select('id, properties!inner(user_id)', { count: 'exact', head: true }).eq('properties.user_id', user.id).eq('status', 'active'),
        scopeToUser(supabase.from('leases').select('id', { count: 'exact', head: true }), 'user_id', user.id, scopeIds).not('status', 'in', '(draft,terminated)'),
        scopeToUser(supabase.from('maintenance_requests').select('id', { count: 'exact', head: true }), 'landlord_id', user.id, scopeIds).in('status', ['new', 'under_review', 'in_progress', 'waiting_vendor']),
        scopeToUser(supabase.from('applicants').select('id', { count: 'exact', head: true }), 'landlord_id', user.id, scopeIds).in('status', ['invited', 'applied']),
        // Rent total is sourced from the LEASE's own rent (form_data.baseRent),
        // never the property/unit's listed rent — the lease is the final
        // agreed amount. Only leases with status 'active' count: that status
        // specifically means the tenant has moved in (as opposed to
        // 'signed_pending_move_in'), so this also satisfies the "tenant has
        // moved in" requirement without a separate date check.
        // id + tenant_id let each rent payment be matched to its own lease.
        scopeToUser(supabase.from('leases').select('id, tenant_id, effective_date, expiry_date, form_data'), 'user_id', user.id, scopeIds).eq('status', 'active').not('tenant_id', 'is', null),
        scopeToUser(supabase.from('transactions').select('type, category, amount, date, status, lease_id, tenant_id'), 'user_id', user.id, scopeIds).gte('date', months[0].start).lte('date', months[11].end)
      ]);

      // Calculate occupancy rate
      let occupancyRate = 0;
      if ((propertyCount || 0) > 0 && (tenantCount || 0) > 0) {
        occupancyRate = Math.round(((tenantCount || 0) / (propertyCount || 0)) * 100);
      }

      // Store raw data; the rent-collection effect above recomputes the card from it for the
      // selected period. (It's the only writer of rentCollection: setting it here too made the
      // label and amounts flicker on every return to the dashboard.)
      setActiveLeaseRents(leaseData || []);
      setRentMonths(months);
      setRawRentTxns(txns || []);

      setStats({
        propertyCount: propertyCount || 0,
        tenantCount: tenantCount || 0,
        leaseCount: leaseCount || 0,
        occupancyRate,
        maintenanceCount: maintenanceCount || 0,
        applicantCount: applicantCount || 0,
      });


      // OPTIMIZATION 7: Load recent activity asynchronously (don't block main data)
      fetchLandlordNotifications(user.id)
        .then(notifs => {
          setNotifications(notifs.slice(0, 3));
        })
        .catch(err => console.error('Notifications load error:', err));

    } catch (error) {
      console.error('❌ Error loading dashboard:', error);
    }
  };



  // Counts for the New Applicants tile and the notifications bell. Separate from the main
  // loader so the existing dashboard numbers and charts are computed exactly as before.
  const loadAttentionCounts = async () => {
    if (!user?.id) return;
    try {
      // The bell count comes from the shared unread-notifications store; just ask it to recount.
      useUnreadNotificationsStore.getState().refresh();
      // Same manager scope as the main loader (null for landlords: queries unchanged).
      const scopeIds = await fetchManagerScopePropertyIds(user.id);
      const [apps, leases, rentPayments, newRequests] = await Promise.all([
        scopeIds
          ? supabase
              .from('applications')
              .select('id', { count: 'exact', head: true })
              .in('property_id', scopeIds)
              .in('status', ['submitted', 'under_review'])
          : supabase
              .from('applications')
              .select('id, properties!applications_property_id_fkey!inner(user_id)', { count: 'exact', head: true })
              .eq('properties.user_id', user.id)
              .in('status', ['submitted', 'under_review']),
        scopeToUser(supabase.from('leases').select('status'), 'user_id', user.id, scopeIds).in('status', ['draft', 'generated', 'uploaded', 'sent', 'signed']),
        // Tenant-reported rent payments waiting for this landlord/manager to approve (RLS scopes the rows).
        // Errors (e.g. table not set up yet) just mean "no badge".
        supabase
          .from('rent_payments')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'submitted')
          .neq('tenant_user_id', user.id),
        // Maintenance requests nobody has picked up yet.
        scopeToUser(
          supabase.from('maintenance_requests').select('id', { count: 'exact', head: true }),
          'landlord_id',
          user.id,
          scopeIds,
        ).eq('status', 'new'),
      ]);
      const rows = (leases.data || []) as { status: string }[];
      setAttention({
        applicationsToReview: apps.count || 0,
        leasesNotSent: rows.filter((l) => ['draft', 'generated', 'uploaded'].includes(l.status)).length,
        awaitingSignedCopy: rows.filter((l) => l.status === 'sent').length,
        tenantSigned: rows.filter((l) => l.status === 'signed').length,
        rentToVerify: rentPayments.error ? 0 : rentPayments.count || 0,
        newMaintenance: newRequests.error ? 0 : newRequests.count || 0,
      });
    } catch (err) {
      console.error('Attention counts load error:', err);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([loadDashboardDataInBackground(), loadAttentionCounts()]);
    } finally {
      setIsRefreshing(false);
    }
  };

  const dashboardTiles: DashboardTile[] = [
    { 
      id: '1', 
      title: 'My Properties', 
      subtitle: `${stats.propertyCount} ${stats.propertyCount === 1 ? 'property' : 'properties'}`, 
      icon: 'office-building', 
      route: '/properties' 
    },
    {
      id: '2',
      title: 'My Tenants',
      subtitle: 'Add & manage',
      icon: 'account-group',
      route: '/tenants',
    },
    {
      id: '3',
      title: 'Leases',
      subtitle: '',
      icon: 'gavel',
      route: '/leases',
    },
    { 
      id: '4', 
      title: 'Accounting', 
      subtitle: 'Review finances', 
      icon: 'file-document-outline', 
      route: '/accounting' 
    },
    { 
      id: '5', 
      title: 'Maintenance', 
      subtitle: `${stats.maintenanceCount} open ${stats.maintenanceCount === 1 ? 'request' : 'requests'}`, 
      icon: 'toolbox', 
      route: '/landlord-maintenance-overview' 
    },
    {
      id: '6',
      title: 'New Applicants',
      subtitle: '',
      icon: 'file-document',
      route: '/landlord-applications',
    },
    {
      id: '7',
      title: 'Marketplace',
      subtitle: 'Find vendors',
      icon: 'store',
      route: '/marketplace',
    },
  ];

  const handleAddProperty = () => {
    setShowAddMenu(false);
    router.push('/add-property');
  };

  const handleAddTenant = () => {
    setShowAddMenu(false);
    router.push('/add-tenant');
  };

  const handleInviteApplicant = () => {
    setShowAddMenu(false);
    router.push('/add-applicant');
  };

  const handleActivityPress = async (notif: Notification) => {
    if (!notif.is_read) {
      markNotificationAsRead(notif.id);
      setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, is_read: true } : n)));
    }
    // Same routing as View All / Notifications tab (utils/notificationRouting).
    const opened = await openNotification(router, notif, user?.role || 'landlord');
    if (!opened) router.push('/notifications' as any);
  };

  const displayName = userName || user?.name?.split(' ')[0] || 'there';
  const initials = (userName || user?.name || '?').trim().charAt(0).toUpperCase();
  const todayLabel = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  const relativeTime = (iso: string) => {
    const diff = Date.now() - new Date(iso).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'Just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    if (d < 7) return `${d}d ago`;
    return fmtDateTime(iso);
  };

  // Shortcut tiles with live counts (same seven destinations as before).
  // `badge` = count of new items needing the landlord (shown as a small bubble on the tile).
  const tileMeta: Record<string, { subtitle: string; color: string; badge?: number; badgeLabel?: string }> = {
    '1': { subtitle: dashboardTiles[0].subtitle, color: '#2563EB' },
    '2': { subtitle: dashboardTiles[1].subtitle, color: '#059669' },
    '3': { subtitle: `${stats.leaseCount} ${stats.leaseCount === 1 ? 'lease' : 'leases'}`, color: '#7C3AED' },
    '4': {
      subtitle: attention.rentToVerify > 0 ? `${attention.rentToVerify} to verify` : dashboardTiles[3].subtitle,
      color: '#0891B2',
      badge: attention.rentToVerify,
      badgeLabel: `${attention.rentToVerify} rent ${attention.rentToVerify === 1 ? 'payment' : 'payments'} to verify`,
    },
    '5': {
      subtitle: dashboardTiles[4].subtitle,
      color: '#DC2626',
      badge: attention.newMaintenance,
      badgeLabel: `${attention.newMaintenance} new ${attention.newMaintenance === 1 ? 'request' : 'requests'}`,
    },
    '6': {
      subtitle: attention.applicationsToReview > 0 ? `${attention.applicationsToReview} to review` : 'Applications',
      color: '#D97706',
    },
    '7': { subtitle: dashboardTiles[6].subtitle, color: '#DB2777' },
  };

  const renderPeriodToggle = (
    value: 1 | 3 | 6 | 'cr',
    onPick: (p: 1 | 3 | 6) => void,
    onCustom: () => void,
    label: string,
  ) => (
    <View style={[styles.periodToggle, { backgroundColor: isDark ? '#26282C' : '#EEEEF0' }]}>
      {([1, 3, 6] as const).map((p) => {
        const active = value === p;
        return (
          <TouchableOpacity
            key={p}
            style={[styles.periodBtn, active && { backgroundColor: primaryColor }]}
            onPress={() => onPick(p)}
            hitSlop={{ top: 8, bottom: 8 }}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${label}: last ${p} ${p === 1 ? 'month' : 'months'}`}>
            <ThemedText style={[styles.periodBtnText, { color: active ? onPrimaryColor : textSecondaryColor }]}>
              {p}M
            </ThemedText>
          </TouchableOpacity>
        );
      })}
      <TouchableOpacity
        style={[styles.periodBtn, value === 'cr' && { backgroundColor: primaryColor }]}
        onPress={onCustom}
        hitSlop={{ top: 8, bottom: 8 }}
        accessibilityRole="button"
        accessibilityState={{ selected: value === 'cr' }}
        accessibilityLabel={`${label}: custom date range`}>
        <MaterialCommunityIcons
          name="calendar-range"
          size={14}
          color={value === 'cr' ? onPrimaryColor : textSecondaryColor}
        />
      </TouchableOpacity>
    </View>
  );

  const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {isLoading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={primaryColor} />
          <ThemedText style={[styles.loadingText, { color: textSecondaryColor }]}>
            Loading dashboard...
          </ThemedText>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.scrollContent, { paddingTop: insets.top + 12 }]}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={primaryColor} />
          }>
          {/* ── Header ─────────────────────────────────────────── */}
          <View style={styles.header}>
            <TouchableOpacity
              style={styles.headerProfile}
              onPress={() => router.push('/profile')}
              accessibilityRole="button"
              accessibilityLabel="Open profile">
              {user?.avatarUrl ? (
                <Image source={{ uri: user.avatarUrl }} style={styles.avatar} />
              ) : (
                <View style={[styles.avatar, { backgroundColor: primaryColor }]}>
                  <ThemedText style={[styles.avatarText, { color: onPrimaryColor }]}>{initials}</ThemedText>
                </View>
              )}
              <View style={{ flex: 1 }}>
                <ThemedText style={[styles.headerDate, { color: textSecondaryColor }]} numberOfLines={1}>
                  {todayLabel}
                </ThemedText>
                <ThemedText style={[styles.greeting, { color: textPrimaryColor }]} numberOfLines={1}>
                  Welcome back, {displayName}
                </ThemedText>
              </View>
            </TouchableOpacity>
            <NotificationBell
              count={sharedUnreadNotifications}
              onPress={() => router.push('/notifications' as any)}
              iconColor={textPrimaryColor}
              ringColor={bgColor}
              style={[styles.bellButton, { backgroundColor: cardBgColor, borderColor }]}
            />
          </View>

          {/* ── Chart carousel ─────────────────────────────────── */}
          <View style={{ marginBottom: 20 }}>
            <ScrollView
              ref={chartScrollRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              decelerationRate="fast"
              snapToInterval={SCREEN_WIDTH + 16}
              snapToAlignment="start"
              contentContainerStyle={{ paddingVertical: 2 }}
              onMomentumScrollEnd={(e: NativeSyntheticEvent<NativeScrollEvent>) => {
                const page = Math.round(e.nativeEvent.contentOffset.x / (SCREEN_WIDTH + 16));
                setChartPage(page);
              }}>
              {/* Slide 1: Rent collection */}
              <View style={[styles.chartCard, { backgroundColor: cardBgColor, borderColor, width: SCREEN_WIDTH }]}>
                <View style={styles.chartCardHeader}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <ThemedText style={[styles.cardTitle, { color: textPrimaryColor }]}>Rent collection</ThemedText>
                    <ThemedText style={[styles.chartSubtitle, { color: textSecondaryColor }]} numberOfLines={1}>
                      {rentPeriod === 'cr'
                        ? (rentCustomRange ? `${fmtShortDate(rentCustomRange.start)} – ${fmtShortDate(rentCustomRange.end)}` : 'Select range')
                        : rentPeriod === 1 ? `${rentCollection.month} ${rentCollection.year}` : `Last ${rentPeriod} months`}
                    </ThemedText>
                  </View>
                  {renderPeriodToggle(
                    rentPeriod,
                    (p) => setRentPeriod(p),
                    () => {
                      setRentPeriod('cr');
                      setCrDraftStart(rentCustomRange?.start ?? '');
                      setCrDraftEnd(rentCustomRange?.end ?? '');
                      setCrModalTarget('rent');
                    },
                    'Rent collection',
                  )}
                </View>

                <RentChart
                  received={rentCollection.collected}
                  due={rentCollection.total}
                  covered={rentCollection.covered}
                  overdue={rentCollection.overdue}
                />
                {rentCollection.total > 0 && rentCollection.paidInAdvance > 0 && (
                  <ThemedText style={[styles.rentNote, { color: textSecondaryColor }]}>
                    Includes {money(rentCollection.paidInAdvance)} paid in advance
                  </ThemedText>
                )}

                <View style={[styles.statRow, { borderTopColor: borderColor }]}>
                  <View style={styles.statCell}>
                    <View style={styles.statLabelRow}>
                      <View style={[styles.legendDot, { backgroundColor: '#34C759' }]} />
                      <ThemedText style={[styles.statLabel, { color: textSecondaryColor }]}>Paid</ThemedText>
                    </View>
                    <ThemedText style={[styles.statValue, { color: textPrimaryColor }]}>{money(rentCollection.collected)}</ThemedText>
                  </View>
                  <View style={[styles.statDivider, { backgroundColor: borderColor }]} />
                  <View style={styles.statCell}>
                    <View style={styles.statLabelRow}>
                      <View style={[styles.legendDot, { backgroundColor: '#FF3B30' }]} />
                      <ThemedText style={[styles.statLabel, { color: textSecondaryColor }]}>Overdue</ThemedText>
                    </View>
                    <ThemedText style={[styles.statValue, { color: rentCollection.overdue > 0 ? '#FF3B30' : textPrimaryColor }]}>
                      {money(rentCollection.overdue)}
                    </ThemedText>
                  </View>
                </View>
              </View>

              {/* Slide 2: Income vs expense */}
              <View style={[styles.chartCard, { backgroundColor: cardBgColor, borderColor, width: SCREEN_WIDTH, marginLeft: 16 }]}>
                <View style={styles.chartCardHeader}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <ThemedText style={[styles.cardTitle, { color: textPrimaryColor }]}>Income vs expense</ThemedText>
                    <ThemedText style={[styles.chartSubtitle, { color: textSecondaryColor }]} numberOfLines={1}>
                      {incomeExpensePeriod === 'cr'
                        ? (ieCustomRange ? `${fmtShortDate(ieCustomRange.start)} – ${fmtShortDate(ieCustomRange.end)}` : 'Select range')
                        : incomeExpensePeriod === 1 ? 'This month' : `Last ${incomeExpensePeriod} months`}
                    </ThemedText>
                  </View>
                  {renderPeriodToggle(
                    incomeExpensePeriod,
                    (p) => setIncomeExpensePeriod(p),
                    () => {
                      setIncomeExpensePeriod('cr');
                      setCrDraftStart(ieCustomRange?.start ?? '');
                      setCrDraftEnd(ieCustomRange?.end ?? '');
                      setCrModalTarget('ie');
                    },
                    'Income vs expense',
                  )}
                </View>

                {incomeExpenseData.length === 0 ? (
                  <View style={styles.barChartEmpty}>
                    <MaterialCommunityIcons name="chart-bar" size={40} color={textSecondaryColor} />
                    <ThemedText style={{ color: textSecondaryColor, fontSize: 13, marginTop: 8 }}>
                      No transaction data yet
                    </ThemedText>
                  </View>
                ) : (() => {
                  const maxVal = Math.max(...incomeExpenseData.flatMap((d) => [d.income, d.expense]), 1);
                  const BAR_H = 120;
                  return (
                    <View style={styles.barChartWrapper}>
                      {[1, 0.5, 0].map((frac) => (
                        <View
                          key={frac}
                          style={[
                            styles.barChartGuideLine,
                            { bottom: frac * BAR_H + 28, borderColor: isDark ? '#ffffff12' : '#00000010' },
                          ]}
                        />
                      ))}
                      {incomeExpenseData.map((d, i) => (
                        <View key={i} style={styles.barGroup}>
                          <View style={[styles.barsRow, { height: BAR_H }]}>
                            <View style={[styles.bar, { height: Math.max((d.income / maxVal) * BAR_H, 3), backgroundColor: '#34C759' }]} />
                            <View style={[styles.bar, { height: Math.max((d.expense / maxVal) * BAR_H, 3), backgroundColor: '#FF3B30' }]} />
                          </View>
                          <ThemedText style={[styles.barLabel, { color: textSecondaryColor }]}>{d.month}</ThemedText>
                        </View>
                      ))}
                    </View>
                  );
                })()}

                {(() => {
                  const totalIncome = incomeExpenseData.reduce((s, d) => s + d.income, 0);
                  const totalExpense = incomeExpenseData.reduce((s, d) => s + d.expense, 0);
                  return (
                    <View style={[styles.statRow, { borderTopColor: borderColor }]}>
                      <View style={styles.statCell}>
                        <View style={styles.statLabelRow}>
                          <View style={[styles.legendDot, { backgroundColor: '#34C759' }]} />
                          <ThemedText style={[styles.statLabel, { color: textSecondaryColor }]}>Income</ThemedText>
                        </View>
                        <ThemedText style={[styles.statValue, { color: textPrimaryColor }]}>{money(totalIncome)}</ThemedText>
                      </View>
                      <View style={[styles.statDivider, { backgroundColor: borderColor }]} />
                      <View style={styles.statCell}>
                        <View style={styles.statLabelRow}>
                          <View style={[styles.legendDot, { backgroundColor: '#FF3B30' }]} />
                          <ThemedText style={[styles.statLabel, { color: textSecondaryColor }]}>Expense</ThemedText>
                        </View>
                        <ThemedText style={[styles.statValue, { color: textPrimaryColor }]}>{money(totalExpense)}</ThemedText>
                      </View>
                    </View>
                  );
                })()}
              </View>
            </ScrollView>

            <View style={styles.paginationDots}>
              {[0, 1].map((i) => (
                <TouchableOpacity
                  key={i}
                  onPress={() => {
                    chartScrollRef.current?.scrollTo({ x: i * (SCREEN_WIDTH + 16), animated: true });
                    setChartPage(i);
                  }}
                  hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={i === 0 ? 'Show rent collection chart' : 'Show income vs expense chart'}
                  style={[
                    styles.dot,
                    {
                      backgroundColor: chartPage === i ? primaryColor : isDark ? '#26282C' : '#D9D9DE',
                      width: chartPage === i ? 20 : 8,
                    },
                  ]}
                />
              ))}
            </View>
          </View>

          {/* ── Manage (same seven shortcuts) ──────────────────── */}
          <ThemedText style={[styles.sectionHeading, { color: textPrimaryColor }]}>Manage</ThemedText>
          <View style={styles.tileGrid}>
            {dashboardTiles.map((item, idx) => {
              const meta = tileMeta[item.id] || { subtitle: item.subtitle, color: primaryColor };
              const isLastOdd = dashboardTiles.length % 2 === 1 && idx === dashboardTiles.length - 1;
              const badge = meta.badge && meta.badge > 0 ? meta.badge : 0;
              const a11yParts = [item.title, meta.subtitle, badge && meta.badgeLabel ? meta.badgeLabel : ''].filter(Boolean);
              // Avoid saying the same thing twice (e.g. Accounting subtitle already reads "2 to verify").
              const a11yLabel = Array.from(new Set(a11yParts)).join(', ');
              return (
                <TouchableOpacity
                  key={item.id}
                  style={[
                    styles.tile,
                    { backgroundColor: cardBgColor, borderColor },
                    isLastOdd && styles.tileWide,
                  ]}
                  onPress={() => router.push(item.route as Href)}
                  accessibilityRole="button"
                  accessibilityLabel={a11yLabel}>
                  <View style={[styles.tileIcon, { backgroundColor: iconBgColor }]}>
                    <MaterialCommunityIcons name={item.icon as any} size={22} color={textPrimaryColor} />
                  </View>
                  {badge > 0 && (
                    <View
                      style={[styles.tileBadge, { backgroundColor: textPrimaryColor }]}
                      importantForAccessibility="no-hide-descendants"
                      accessibilityElementsHidden>
                      <ThemedText style={[styles.tileBadgeText, { color: cardBgColor }]} allowFontScaling={false}>
                        {badge > 99 ? '99+' : badge}
                      </ThemedText>
                    </View>
                  )}
                  <View style={isLastOdd ? { flex: 1 } : undefined}>
                    <ThemedText style={[styles.tileName, { color: textPrimaryColor }]} numberOfLines={1}>
                      {item.title}
                    </ThemedText>
                    {/* Always reserve the subtitle line so every tile has the same height */}
                    <ThemedText style={[styles.tileSubtitle, { color: textSecondaryColor }]} numberOfLines={1}>
                      {meta.subtitle || ' '}
                    </ThemedText>
                  </View>
                  {isLastOdd && <MaterialCommunityIcons name="chevron-right" size={20} color={textSecondaryColor} />}
                </TouchableOpacity>
              );
            })}
          </View>

          {/* ── Recent activity ────────────────────────────────── */}
          <View style={styles.sectionHeaderRow}>
            <ThemedText style={[styles.sectionHeading, { color: textPrimaryColor, marginBottom: 0 }]}>
              Recent activity
            </ThemedText>
            {notifications.length > 0 && (
              <TouchableOpacity
                onPress={() => router.push('/notifications' as any)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityRole="button">
                <ThemedText style={[styles.viewAllText, { color: textSecondaryColor }]}>View all</ThemedText>
              </TouchableOpacity>
            )}
          </View>
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor, paddingVertical: 4 }]}>
            {notifications.length === 0 ? (
              <View style={styles.allClear}>
                <MaterialCommunityIcons name="bell-sleep-outline" size={20} color={textSecondaryColor} />
                <ThemedText style={[styles.allClearText, { color: textSecondaryColor }]}>No recent activity yet</ThemedText>
              </View>
            ) : (
              notifications.map((notif, idx) => {
                const iconInfo = getActivityIconInfo(notif.type);
                return (
                  <TouchableOpacity
                    key={notif.id}
                    style={[
                      styles.activityRow,
                      idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor },
                    ]}
                    onPress={() => handleActivityPress(notif)}
                    accessibilityRole="button"
                    accessibilityLabel={`${notif.is_read ? '' : 'Unread. '}${notif.title}`}>
                    <View style={[styles.activityIcon, { backgroundColor: iconBgColor }]}>
                      <MaterialCommunityIcons name={iconInfo.icon as any} size={18} color={textPrimaryColor} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={styles.activityTitleRow}>
                        <ThemedText
                          style={[styles.activityTitle, { color: textPrimaryColor, fontWeight: notif.is_read ? '500' : '700' }]}
                          numberOfLines={1}>
                          {notif.title}
                        </ThemedText>
                        <ThemedText style={[styles.activityTime, { color: textSecondaryColor }]}>
                          {relativeTime(notif.created_at)}
                        </ThemedText>
                      </View>
                      <ThemedText style={[styles.activityMessage, { color: textSecondaryColor }]} numberOfLines={2}>
                        {notif.message}
                      </ThemedText>
                    </View>
                    {!notif.is_read && <View style={[styles.unreadDot, { backgroundColor: primaryColor }]} />}
                  </TouchableOpacity>
                );
              })
            )}
          </View>

          <View style={{ height: 110 }} />
        </ScrollView>
      )}

      {/* Tap outside the add menu to close it */}
      {showAddMenu && (
        <TouchableOpacity
          style={[StyleSheet.absoluteFill, styles.menuBackdrop]}
          activeOpacity={1}
          onPress={() => setShowAddMenu(false)}
          accessibilityLabel="Close add menu"
        />
      )}

      {/* FAB + add menu (same three actions) */}
      <View style={styles.fabContainer}>
        {showAddMenu && (
          <View style={[styles.addMenu, { backgroundColor: cardBgColor, borderColor }]}>
            {[
              { label: 'Invite Applicant', icon: 'email-plus-outline', onPress: handleInviteApplicant },
              { label: 'Add Tenant', icon: 'account-plus-outline', onPress: handleAddTenant },
              { label: 'Add Property', icon: 'home-plus-outline', onPress: handleAddProperty },
            ].map((a, i) => (
              <TouchableOpacity
                key={a.label}
                style={[styles.addMenuItem, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor }]}
                onPress={a.onPress}
                accessibilityRole="button">
                <View style={[styles.addMenuIcon, { backgroundColor: isDark ? '#26282C' : '#F2F2F4' }]}>
                  <MaterialCommunityIcons name={a.icon as any} size={20} color={textPrimaryColor} />
                </View>
                <ThemedText style={[styles.addMenuText, { color: textPrimaryColor }]}>{a.label}</ThemedText>
              </TouchableOpacity>
            ))}
          </View>
        )}
        <TouchableOpacity
          style={[styles.fab, { backgroundColor: primaryColor }]}
          onPress={() => setShowAddMenu(!showAddMenu)}
          accessibilityRole="button"
          accessibilityLabel={showAddMenu ? 'Close add menu' : 'Add property, tenant or applicant'}>
          <MaterialCommunityIcons name={showAddMenu ? 'close' : 'plus'} size={28} color={onPrimaryColor} />
        </TouchableOpacity>
      </View>

      {/* Custom date range modal (unchanged behaviour) */}
      <Modal
        visible={crModalTarget !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setCrModalTarget(null)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setCrModalTarget(null)} />
          <View style={{ backgroundColor: cardBgColor, padding: 20, paddingBottom: insets.bottom + 20, borderTopLeftRadius: 20, borderTopRightRadius: 20 }}>
            <ThemedText style={{ fontSize: 17, fontWeight: '700', color: textPrimaryColor, marginBottom: 16 }}>
              Custom date range
            </ThemedText>

            <TouchableOpacity
              style={[styles.rangeField, { borderColor, backgroundColor: isDark ? '#141517' : '#F7F7F8' }]}
              onPress={() => { setShowCRStartPicker(true); setShowCREndPicker(false); }}>
              <MaterialCommunityIcons name="calendar-start" size={18} color={textSecondaryColor} />
              <ThemedText style={{ color: crDraftStart ? textPrimaryColor : textSecondaryColor }}>
                {crDraftStart ? fmtShortDate(crDraftStart) : 'Start date'}
              </ThemedText>
            </TouchableOpacity>
            <AppDatePicker
              visible={showCRStartPicker}
              value={crDraftStart}
              onConfirm={(date) => {
                setCrDraftStart(toISODateLocal(date));
                setShowCRStartPicker(false);
              }}
              onCancel={() => setShowCRStartPicker(false)}
              title="Start Date"
            />

            <TouchableOpacity
              style={[styles.rangeField, { borderColor, backgroundColor: isDark ? '#141517' : '#F7F7F8', marginBottom: 20 }]}
              onPress={() => { setShowCREndPicker(true); setShowCRStartPicker(false); }}>
              <MaterialCommunityIcons name="calendar-end" size={18} color={textSecondaryColor} />
              <ThemedText style={{ color: crDraftEnd ? textPrimaryColor : textSecondaryColor }}>
                {crDraftEnd ? fmtShortDate(crDraftEnd) : 'End date'}
              </ThemedText>
            </TouchableOpacity>
            <AppDatePicker
              visible={showCREndPicker}
              value={crDraftEnd}
              onConfirm={(date) => {
                setCrDraftEnd(toISODateLocal(date));
                setShowCREndPicker(false);
              }}
              onCancel={() => setShowCREndPicker(false)}
              title="End Date"
            />

            <View style={{ flexDirection: 'row', gap: 12 }}>
              <TouchableOpacity
                style={[styles.modalBtn, { borderWidth: 1, borderColor }]}
                onPress={() => setCrModalTarget(null)}>
                <ThemedText style={{ color: textPrimaryColor, fontWeight: '600' }}>Cancel</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: primaryColor }]}
                onPress={() => {
                  if (!crDraftStart || !crDraftEnd) {
                    Alert.alert('Select both start and end dates');
                    return;
                  }
                  if (crDraftStart > crDraftEnd) {
                    Alert.alert('End date must be after start date');
                    return;
                  }
                  const range = { start: crDraftStart, end: crDraftEnd };
                  if (crModalTarget === 'rent') setRentCustomRange(range);
                  else setIeCustomRange(range);
                  setCrModalTarget(null);
                }}>
                <ThemedText style={{ color: onPrimaryColor, fontWeight: '700' }}>Apply</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
  loadingText: { fontSize: 14 },
  scrollContent: { paddingHorizontal: 16, paddingBottom: 20 },

  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 20 },
  headerProfile: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 20, fontWeight: '700' },
  headerDate: { fontSize: 13, fontWeight: '500' },
  greeting: { fontSize: 22, fontWeight: '700', marginTop: 1 },
  bellButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  bellBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: '#EF4444',
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800', lineHeight: 12 },

  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginBottom: 20 },
  cardTitle: { fontSize: 17, fontWeight: '700' },

  chartCard: { padding: 16, borderRadius: 16, borderWidth: 1, minHeight: 330 },
  chartCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  chartSubtitle: { fontSize: 13, marginTop: 2 },
  periodToggle: { flexDirection: 'row', borderRadius: 10, padding: 3, gap: 2 },
  periodBtn: { minWidth: 34, height: 28, paddingHorizontal: 8, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  periodBtnText: { fontSize: 12, fontWeight: '700' },
  statRow: { flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, marginTop: 4 },
  rentNote: { fontSize: 13, textAlign: 'center', marginTop: -8, marginBottom: 12 },
  statCell: { flex: 1, alignItems: 'center', gap: 2 },
  statDivider: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch' },
  statLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statLabel: { fontSize: 12, fontWeight: '500' },
  statValue: { fontSize: 17, fontWeight: '700' },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  paginationDots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 12 },
  dot: { height: 8, borderRadius: 4 },

  barChartWrapper: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', height: 148, marginTop: 16, marginBottom: 12, position: 'relative' },
  barChartGuideLine: { position: 'absolute', left: 0, right: 0, height: 1, borderTopWidth: 1 },
  barChartEmpty: { height: 148, justifyContent: 'center', alignItems: 'center', marginTop: 16, marginBottom: 12 },
  barGroup: { flex: 1, alignItems: 'center' },
  barsRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, justifyContent: 'center' },
  bar: { width: 14, borderTopLeftRadius: 3, borderTopRightRadius: 3, minHeight: 3 },
  barLabel: { fontSize: 11, marginTop: 4, fontWeight: '500' },

  sectionHeading: { fontSize: 17, fontWeight: '700', marginBottom: 12 },
  sectionHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  viewAllText: { fontSize: 15, fontWeight: '600' },

  tileGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12, marginBottom: 24 },
  tile: { width: '48.5%', borderRadius: 16, borderWidth: 1, padding: 14, gap: 10, minHeight: 112 },
  tileWide: { width: '100%', flexDirection: 'row', alignItems: 'center', minHeight: 0 },
  tileIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  tileName: { fontSize: 15, fontWeight: '700' },
  tileSubtitle: { fontSize: 13, marginTop: 2 },
  tileBadge: {
    position: 'absolute',
    top: 12,
    right: 12,
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileBadgeText: { fontSize: 12, fontWeight: '800', lineHeight: 14 },
  allClear: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12 },
  allClearText: { fontSize: 15 },

  activityRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12 },
  activityIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  activityTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  activityTitle: { flex: 1, fontSize: 15 },
  activityTime: { fontSize: 12 },
  activityMessage: { fontSize: 13, lineHeight: 18, marginTop: 2 },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#8E8E93', marginTop: 6 },

  menuBackdrop: { backgroundColor: 'rgba(0,0,0,0.15)', zIndex: 10 },
  fabContainer: { position: 'absolute', bottom: 24, right: 16, alignItems: 'flex-end', zIndex: 20 },
  addMenu: {
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 12,
    overflow: 'hidden',
    minWidth: 210,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 8,
  },
  addMenuItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, minHeight: 52 },
  addMenuIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  addMenuText: { fontSize: 15, fontWeight: '600' },
  fab: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },

  rangeField: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, marginBottom: 10 },
  modalBtn: { flex: 1, minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
