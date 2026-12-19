import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import AppDatePicker from '@/components/AppDatePicker';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTenantStore } from '@/store/tenantStore';
import { usePropertyStore } from '@/store/propertyStore';
import { useAuthStore } from '@/store/authStore';
import messageService from '@/services/messageService';
import {
  DbTransaction,
  DbLease,
  fetchTenantTransactions,
  fetchLeasesByProperty,
  createLease,
  updateLeaseInDb,
  uploadLeaseDocument,
  deleteLeaseWithCleanup,
  replaceLeaseDocument,
  isLeaseFullySigned,
  supabase,
} from '@/lib/supabase';
import * as DocumentPicker from 'expo-document-picker';
import { LeaseManageDialog, LeaseManageAction } from '@/components/lease-manage-dialog';
import { EndLeaseSheet } from '@/components/end-lease-sheet';
import { RentPaymentsToVerify } from '@/components/rent-payments-to-verify';
import { DocumentsCard } from '@/components/documents-card';
import { NoticeComposeSheet } from '@/components/notice-compose-sheet';
import { PostedNotices } from '@/components/posted-notices';
import { exportTransactionsToExcel } from '@/utils/excelExport';
import { fmtShortDate, fmtDate, toISODateLocal, isOpenEndedDate } from '@/lib/dateUtils';
import { resolveTenantLogin } from '@/lib/tenantLogin';

interface CoTenant {
  id: string;
  full_name: string;
  email?: string;
  phone?: string;
}

const PAYMENT_CATEGORIES = [
  { key: 'rent', label: 'Rent', color: '#8E959B', active: true },
  { key: 'maintenance', label: 'Maintenance', color: '#10b981', active: false },
  { key: 'utility', label: 'Utility', color: '#f59e0b', active: false },
  { key: 'other', label: 'Other', color: '#a855f7', active: false },
];

// Ledger filters. "Other" collects every category that isn't rent/maintenance/utility
// (garage, parking, other…) so nothing is hidden.
const LEDGER_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'rent', label: 'Rent' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'utility', label: 'Utility' },
  { key: 'other', label: 'Other' },
];
const LEDGER_CATEGORY_LABELS: Record<string, string> = {
  rent: 'Rent',
  maintenance: 'Maintenance',
  utility: 'Utility',
  garage: 'Garage',
  parking: 'Parking',
  other: 'Other',
};
const LEDGER_PREVIEW_COUNT = 8;

type TenantMaintenanceRow = {
  id: string;
  title: string | null;
  category: string | null;
  status: string;
  created_at: string;
};
const MAINTENANCE_PREVIEW_COUNT = 5;
const MAINTENANCE_OPEN_STATUSES = ['new', 'under_review', 'in_progress', 'waiting_vendor'];
const MAINTENANCE_STATUS_LABELS: Record<string, string> = {
  new: 'New',
  under_review: 'Under review',
  in_progress: 'In progress',
  waiting_vendor: 'Waiting on vendor',
  resolved: 'Resolved',
  cancelled: 'Cancelled',
};
const ledgerBucket = (category: string) =>
  category === 'rent' || category === 'maintenance' || category === 'utility' ? category : 'other';
/** Parse a YYYY-MM-DD date as a local date (new Date('2026-12-12') is UTC and shows a day early). */
const parseLedgerDate = (value: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
};
const formatMoney = (n: number) =>
  `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Compact display date for the hero stats: "Dec 12, 2026".
const displayDate = (value: string) => {
  const d = parseLedgerDate(value);
  return isNaN(d.getTime())
    ? value
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};
const initialsOf = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0]?.toUpperCase() || '')
    .join('') || '?';

export default function TenantDetailScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { getTenantById, deleteTenant } = useTenantStore();
  const { getPropertyById, getUnitById } = usePropertyStore();
  const { user } = useAuthStore();

  const [selectedCategory, setSelectedCategory] = useState('all');
  const [ledgerShowAll, setLedgerShowAll] = useState(false);
  const [maintenanceRequests, setMaintenanceRequests] = useState<TenantMaintenanceRow[]>([]);
  const [loadingMaintenance, setLoadingMaintenance] = useState(true);
  const [maintenanceShowAll, setMaintenanceShowAll] = useState(false);
  const [transactions, setTransactions] = useState<DbTransaction[]>([]);
  const [loadingTransactions, setLoadingTransactions] = useState(true);
  const [coTenants, setCoTenants] = useState<CoTenant[]>([]);
  const [linkData, setLinkData] = useState<{ unit_id?: string | null; sub_unit_id?: string | null } | null>(null);
  const [paymentPeriod, setPaymentPeriod] = useState<1 | 3 | 6 | 'cr'>(1);
  const [paymentCustomRange, setPaymentCustomRange] = useState<{ start: string; end: string } | null>(null);
  const [showCRModal, setShowCRModal] = useState(false);
  const [crDraftStart, setCrDraftStart] = useState('');
  const [crDraftEnd, setCrDraftEnd] = useState('');
  const [showCRStartPicker, setShowCRStartPicker] = useState(false);
  const [showCREndPicker, setShowCREndPicker] = useState(false);
  const [deleteDialogVisible, setDeleteDialogVisible] = useState(false);
  const [deleteDialogLoading, setDeleteDialogLoading] = useState(false);
  const [currentLease, setCurrentLease] = useState<DbLease | null>(null);
  const [leaseReloadKey, setLeaseReloadKey] = useState(0);
  const [showEndLeaseSheet, setShowEndLeaseSheet] = useState(false);
  const [openingChat, setOpeningChat] = useState(false);
  // Landlord notices: the hero "Notice" button only appears once the feature is set up.
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticesKey, setNoticesKey] = useState(0);
  const [noticesAvailable, setNoticesAvailable] = useState(false);
  const [leaseLoading, setLeaseLoading] = useState(false);
  const [leaseManageDialog, setLeaseManageDialog] = useState<{
    visible: boolean;
    action: LeaseManageAction;
    isLoading: boolean;
  }>({ visible: false, action: 'delete', isLoading: false });
  const isPickingFileRef = useRef(false);
  
  const tenantData = id ? getTenantById(id) : null;
  const property = tenantData ? getPropertyById(tenantData.propertyId) : null;

  // Load transactions for this tenant, refreshing whenever the screen regains focus
  // (e.g. after adding a transaction via /add-transaction)
  const loadTransactions = useCallback(async () => {
    if (!id) return;

    setLoadingTransactions(true);
    try {
      const data = await fetchTenantTransactions(id);
      setTransactions(data);
    } catch (error) {
      console.error('Error loading tenant transactions:', error);
    } finally {
      setLoadingTransactions(false);
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      loadTransactions();
    }, [loadTransactions])
  );

  // The tenant's login (auth user) id; tenants.user_id can't be trusted on its own (see
  // lib/tenantLogin). Shared with the New Message screen.
  const resolveTenantUserId = useCallback(async (): Promise<{ userId: string | null; propertyId: string | null }> => {
    if (!id) return { userId: null, propertyId: null };
    return resolveTenantLogin(id, user?.id);
  }, [id, user?.id]);

  // Maintenance requests raised by (or for) this tenant at their property.
  // maintenance_requests.tenant_id is the tenant's login id, not the tenants row id.
  const loadMaintenance = useCallback(async () => {
    if (!id) return;
    setLoadingMaintenance(true);
    try {
      const { userId: tenantUserId, propertyId: tenantPropertyId } = await resolveTenantUserId();
      if (!tenantUserId) {
        setMaintenanceRequests([]);
        return;
      }
      let query = supabase
        .from('maintenance_requests')
        .select('id, title, category, status, created_at')
        .eq('tenant_id', tenantUserId)
        .order('created_at', { ascending: false });
      if (tenantPropertyId) query = query.eq('property_id', tenantPropertyId);
      const { data, error } = await query;
      if (error) {
        console.error('Error loading tenant maintenance requests:', error);
        setMaintenanceRequests([]);
        return;
      }
      setMaintenanceRequests((data as TenantMaintenanceRow[]) || []);
    } catch (error) {
      console.error('Error loading tenant maintenance requests:', error);
      setMaintenanceRequests([]);
    } finally {
      setLoadingMaintenance(false);
    }
  }, [id, resolveTenantUserId]);

  // Open (or create) the in-app conversation with this tenant.
  const handleMessageTenant = async () => {
    if (!user?.id || !tenantData || openingChat) return;
    setOpeningChat(true);
    try {
      const { userId: tenantUserId, propertyId: tenantPropertyId } = await resolveTenantUserId();
      if (!tenantUserId) {
        Alert.alert(
          'Account not activated',
          "This tenant hasn't signed up yet. They need to create an account before you can message them."
        );
        return;
      }
      const conversation = await messageService.getOrCreateConversation(
        tenantPropertyId || tenantData.propertyId,
        tenantUserId,
        user.id,
        [tenantData.firstName, tenantData.lastName].filter(Boolean).join(' ').trim() || 'Tenant',
        user.name || 'Landlord'
      );
      router.push(`/chat/${conversation.id}`);
    } catch (error) {
      console.error('Error opening conversation:', error);
      Alert.alert('Could not open chat', 'Please try again.');
    } finally {
      setOpeningChat(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      loadMaintenance();
    }, [loadMaintenance])
  );

  useEffect(() => {
    const loadCoTenants = async () => {
      if (!id || !tenantData?.propertyId) {
        setCoTenants([]);
        return;
      }

      try {
        const { data: tenantLink, error: tenantLinkError } = await supabase
          .from('tenant_property_links')
          .select('id')
          .eq('tenant_id', id)
          .eq('property_id', tenantData.propertyId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (tenantLinkError) {
          console.error('Error loading tenant property link for co-tenants:', tenantLinkError);
          setCoTenants([]);
          return;
        }

        if (!tenantLink?.id) {
          setCoTenants([]);
          return;
        }

        const { data, error } = await supabase
          .from('co_tenants')
          .select('id, full_name, email, phone')
          .eq('tenant_id', tenantLink.id)
          .order('created_at', { ascending: true });

        if (error) {
          console.error('Error loading co-tenants for tenant detail:', error);
          setCoTenants([]);
          return;
        }

        setCoTenants(data || []);
      } catch (error) {
        console.error('Error fetching co-tenants for tenant detail:', error);
        setCoTenants([]);
      }
    };

    loadCoTenants();
  }, [id, tenantData?.propertyId]);

  // Load the current (non-terminated) lease for this tenant's property/unit scope
  useEffect(() => {
    const loadLease = async () => {
      if (!tenantData?.propertyId) return;
      setLeaseLoading(true);
      try {
        const leases = await fetchLeasesByProperty(tenantData.propertyId);
        const unitId = tenantData.unitId ?? null;
        // Prefer the lease that is actually assigned to this tenant; fall back to the
        // property/unit match for leases that were never linked to a tenant record.
        const match =
          leases.find(l => l.status !== 'terminated' && l.tenant_id === id) ??
          leases.find(l => {
            if (l.status === 'terminated') return false;
            if (unitId) return l.unit_id === unitId;
            return !l.unit_id;
          }) ??
          null;
        setCurrentLease(match);
      } catch {
        setCurrentLease(null);
      } finally {
        setLeaseLoading(false);
      }
    };
    loadLease();
  }, [id, tenantData?.propertyId, tenantData?.unitId, leaseReloadKey]);

  const handleUploadLease = async () => {
    if (!tenantData || !user?.id) return;
    const picked = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
    if (picked.canceled) return;

    setLeaseLoading(true);
    try {
      const today = new Date().toISOString().split('T')[0];
      // An uploaded lease is an already-executed document signed offline by
      // both tenant and landlord — land it at Fully Signed (v3), ready to
      // activate, not as an unsigned draft.
      const draft = await createLease({
        user_id: user.id,
        property_id: tenantData.propertyId,
        ...(tenantData.unitId ? { unit_id: tenantData.unitId } : {}),
        tenant_id: tenantData.id,
        status: 'signed_pending_move_in',
        version: 3,
        effective_date: today,
        signed_date: today,
      });
      if (!draft) { Alert.alert('Error', 'Failed to create lease record.'); return; }

      const uploadResult = await uploadLeaseDocument(picked.assets[0].uri, draft.id, user.id);
      if (!uploadResult.success) { Alert.alert('Error', uploadResult.error ?? 'Upload failed.'); return; }

      // The uploaded file carries both signatures, so it is both the lease
      // document and the signed PDF.
      await updateLeaseInDb(draft.id, {
        document_url: uploadResult.url,
        signed_pdf_url: uploadResult.url,
      });

      setCurrentLease({ ...draft, status: 'signed_pending_move_in', document_url: uploadResult.url, signed_pdf_url: uploadResult.url });
      Alert.alert('Uploaded', 'Lease uploaded and marked as fully signed by both parties. You can activate it from the lease detail screen.');
      router.push(`/lease-detail?id=${draft.id}` as any);
    } catch {
      Alert.alert('Error', 'Failed to upload lease.');
    } finally {
      setLeaseLoading(false);
    }
  };

  const handleConfirmLeaseManage = async () => {
    if (!currentLease || !user?.id) return;
    const { action } = leaseManageDialog;

    if (action === 'delete') {
      setLeaseManageDialog(d => ({ ...d, isLoading: true }));
      const result = await deleteLeaseWithCleanup(currentLease, user.id);
      setLeaseManageDialog(d => ({ ...d, isLoading: false, visible: false }));
      if (result.success) {
        setCurrentLease(null);
        Alert.alert('Deleted', isLeaseFullySigned(currentLease.status) ? 'Lease archived and deleted.' : 'Lease deleted.');
      } else {
        Alert.alert('Delete Failed', result.error ?? 'Something went wrong.');
      }
      return;
    }

    // replace — open picker while dialog is still visible (picker presents on top of modal,
    // avoiding the timing issue of dismissing the modal before the picker can present)
    if (isPickingFileRef.current) return;
    isPickingFileRef.current = true;
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
      if (picked.canceled) return;

      setLeaseManageDialog(d => ({ ...d, isLoading: true }));
      try {
        const result = await replaceLeaseDocument(currentLease, picked.assets[0].uri, user.id);
        setLeaseManageDialog(d => ({ ...d, isLoading: false, visible: false }));
        if (result.success) {
          const leases = await fetchLeasesByProperty(currentLease.property_id);
          const updated = leases.find(l => l.id === currentLease.id) ?? null;
          setCurrentLease(updated);
          Alert.alert('Replaced', 'Lease document replaced successfully.');
        } else {
          Alert.alert('Replace Failed', result.error ?? 'Something went wrong.');
        }
      } catch (e) {
        setLeaseManageDialog(d => ({ ...d, isLoading: false, visible: false }));
        Alert.alert('Replace Failed', 'An unexpected error occurred. Please try again.');
      }
    } finally {
      isPickingFileRef.current = false;
    }
  };

  // Load the active tenant_property_link to get authoritative unit_id + sub_unit_id
  useEffect(() => {
    if (!id || !tenantData?.propertyId) return;
    supabase
      .from('tenant_property_links')
      .select('unit_id, sub_unit_id')
      .eq('tenant_id', id)
      .eq('property_id', tenantData.propertyId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => { if (data) setLinkData(data); });
  }, [id, tenantData?.propertyId]);

  const periodFilteredTransactions = useMemo(() => {
    const today = new Date();
    let startStr: string;
    let endStr: string;
    if (paymentPeriod === 'cr') {
      if (!paymentCustomRange) return transactions;
      startStr = paymentCustomRange.start;
      endStr = paymentCustomRange.end;
    } else {
      const s = new Date(today.getFullYear(), today.getMonth() - (paymentPeriod - 1), 1);
      startStr = s.toISOString().split('T')[0];
      endStr = new Date(today.getFullYear(), today.getMonth() + 1, 0).toISOString().split('T')[0];
    }
    return transactions.filter(t => t.date >= startStr && t.date <= endStr);
  }, [transactions, paymentPeriod, paymentCustomRange]);

  const computedPayments = useMemo(() => {
    const summary: Record<string, { paid: number; total: number; overdue: number; percentage: number }> = {
      rent: { paid: 0, total: 0, overdue: 0, percentage: 0 },
      maintenance: { paid: 0, total: 0, overdue: 0, percentage: 0 },
      utility: { paid: 0, total: 0, overdue: 0, percentage: 0 },
      other: { paid: 0, total: 0, overdue: 0, percentage: 0 },
    };

    periodFilteredTransactions.forEach((t) => {
      const key = (['rent', 'maintenance', 'utility'] as const).includes(t.category as any)
        ? (t.category as 'rent' | 'maintenance' | 'utility')
        : 'other';

      summary[key].total += t.amount;
      if (t.status === 'paid') {
        summary[key].paid += t.amount;
      } else if (t.status === 'overdue') {
        summary[key].overdue += t.amount;
      }
    });

    Object.values(summary).forEach((cat) => {
      cat.percentage = cat.total > 0 ? Math.round((cat.paid / cat.total) * 100) : 0;
    });

    return summary;
  }, [periodFilteredTransactions]);

  // Ledger: rows for the selected filter (newest first), counts per filter and totals.
  const ledgerRows = useMemo(
    () =>
      transactions
        .filter(t => selectedCategory === 'all' || ledgerBucket(t.category) === selectedCategory)
        .slice()
        .sort(
          (a, b) =>
            (b.date || '').localeCompare(a.date || '') || (b.created_at || '').localeCompare(a.created_at || '')
        ),
    [transactions, selectedCategory]
  );

  const ledgerCounts = useMemo(() => {
    const counts: Record<string, number> = { all: transactions.length, rent: 0, maintenance: 0, utility: 0, other: 0 };
    transactions.forEach(t => {
      counts[ledgerBucket(t.category)] += 1;
    });
    return counts;
  }, [transactions]);

  const ledgerTotals = useMemo(() => {
    let received = 0;
    let spent = 0;
    let unpaid = 0;
    ledgerRows.forEach(t => {
      const amount = Number(t.amount) || 0;
      if (t.status !== 'paid') unpaid += amount;
      else if (t.type === 'income') received += amount;
      else spent += amount;
    });
    return { received, spent, unpaid };
  }, [ledgerRows]);

  const visibleLedgerRows = ledgerShowAll ? ledgerRows : ledgerRows.slice(0, LEDGER_PREVIEW_COUNT);

  // Resolve unit (apartment) and room (sub-unit) from authoritative link data
  const resolvedUnitId = linkData?.unit_id || tenantData?.unitId;
  const unitObj = resolvedUnitId ? getUnitById(resolvedUnitId) : null;
  // Hide the auto-created "Main Unit" placeholder and avoid "Unit Unit 5".
  const unitDisplayName = (() => {
    const n = (unitObj?.name || '').trim();
    if (!n || /^main unit$/i.test(n)) return null;
    return /^(unit|apt|apartment|suite)\b/i.test(n) ? n : `Unit ${n}`;
  })();

  const resolvedSubUnitId = linkData?.sub_unit_id;
  const subUnitObj = resolvedSubUnitId && unitObj
    ? unitObj.subUnits?.find(s => s.id === resolvedSubUnitId)
    : null;
  // Room: from the link, else the store, else the "Unit - Room" name saved on the tenant record.
  const roomName = (() => {
    const raw =
      subUnitObj?.name ||
      tenantData?.subUnitName ||
      (tenantData?.unitName && tenantData.unitName.includes(' - ')
        ? tenantData.unitName.split(' - ').slice(1).join(' - ')
        : null);
    if (!raw) return null;
    return /^room\b/i.test(raw.trim()) ? raw.trim() : `Room ${raw.trim()}`;
  })();

  // Format tenant data for display
  const tenant = tenantData ? {
    id: tenantData.id,
    name: [tenantData.firstName, tenantData.lastName].filter(Boolean).join(' ').trim() || 'Tenant',
    email: tenantData.email,
    phone: tenantData.phone,
    propertyName: property?.name || property?.address1 || 'Unknown Property',
    unitDisplayName,
    roomName,
    address: property ? `${property.address1}${property.address2 ? ', ' + property.address2 : ''}, ${property.city}, ${property.state}` : 'N/A',
    startDate: tenantData.startDate || null,
    endDate: tenantData.endDate || null,
    rentAmount: tenantData.rentAmount,
    idProof1: tenantData.idProof1,
    idProof2: tenantData.idProof2,
    profilePicture: tenantData.photo,
    payments: computedPayments,
  } : null;

  const leaseStatusColor = (status: string) => {
    switch (status) {
      case 'draft': return '#6b7280';
      case 'generated': return '#f59e0b';
      case 'uploaded': return '#3b82f6';
      case 'sent': return '#8b5cf6';
      case 'signed': return '#f59e0b';
      case 'signed_pending_move_in': return '#10b981';
      case 'active': return '#10b981';
      case 'terminated': return '#ef4444';
      default: return '#6b7280';
    }
  };

  const leaseStatusLabel = (status: string) => {
    switch (status) {
      case 'draft': return 'Draft';
      case 'generated': return 'Created (PDF ready)';
      case 'uploaded': return 'Uploaded';
      case 'sent': return 'Sent – awaiting signature';
      case 'signed': return 'Tenant signed – awaiting landlord';
      case 'signed_pending_move_in': return 'Fully signed (pending move-in)';
      case 'active': return 'Active';
      case 'terminated': return 'Terminated';
      default: return status || 'Unknown';
    }
  };

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const handleDelete = () => {
    if (!tenant || !tenantData) return;
    setDeleteDialogVisible(true);
  };

  const handleConfirmDelete = async () => {
    if (!tenantData || !user?.id) return;
    setDeleteDialogLoading(true);
    const result = await deleteTenant(tenantData.id, user.id);
    setDeleteDialogLoading(false);
    setDeleteDialogVisible(false);
    if (result.deleted) {
      router.back();
    } else {
      Alert.alert('Delete Failed', result.error || 'Something went wrong. Please try again.');
    }
  };

  const handleEdit = () => {
    if (!tenant) return;
    router.push(`/add-tenant?id=${tenant.id}`);
  };

  if (!tenant) {
    return (
      <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
        <View style={[styles.header, { paddingTop: insets.top + 4, borderBottomColor: borderColor }]}>
          <TouchableOpacity
            style={styles.headerIconBtn}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
          </TouchableOpacity>
          <ThemedText style={[styles.headerTitle, { color: textColor }]}>Tenant Details</ThemedText>
          <View style={styles.headerIconBtn} />
        </View>
        <View style={styles.loadingContainer}>
          <ThemedText style={[styles.loadingText, { color: secondaryTextColor }]}>
            Tenant not found
          </ThemedText>
        </View>
      </ThemedView>
    );
  }

  const heroInitials = initialsOf(tenant.name);
  const scheduledEndDate =
    currentLease?.termination_date && currentLease.status !== 'terminated' ? currentLease.termination_date : null;
  const startsInFuture =
    !!tenant.startDate &&
    /^\d{4}-\d{2}-\d{2}/.test(tenant.startDate) &&
    tenant.startDate.slice(0, 10) > toISODateLocal(new Date());
  const heroStatus =
    tenantData?.status === 'inactive'
      ? { label: 'Past tenant', color: '#9BA1A6' }
      : scheduledEndDate
        ? { label: `Ending ${displayDate(scheduledEndDate)}`, color: '#D97706' }
        : startsInFuture
          ? { label: `Moves in ${displayDate(tenant.startDate!)}`, color: '#2563EB' }
          : { label: 'Active', color: '#059669' };

  const detailRows: {
    icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
    label: string;
    value: string;
  }[] = [];
  if (tenant.phone) detailRows.push({ icon: 'phone-outline', label: 'Phone', value: tenant.phone });
  if (tenant.email) detailRows.push({ icon: 'email-outline', label: 'Email', value: tenant.email });
  if (property?.name && property.name.trim() !== (property.address1 || '').trim()) {
    detailRows.push({ icon: 'home-city-outline', label: 'Property', value: property.name });
  }
  if (tenant.unitDisplayName) detailRows.push({ icon: 'door', label: 'Unit', value: tenant.unitDisplayName });
  if (tenant.roomName) detailRows.push({ icon: 'bed-outline', label: 'Room', value: tenant.roomName });
  detailRows.push({ icon: 'map-marker-outline', label: 'Address', value: tenant.address });

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 4, borderBottomColor: borderColor }]}>
        <View style={styles.headerActions}>
          <TouchableOpacity
            style={styles.headerIconBtn}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
          </TouchableOpacity>
          {/* Spacer keeps the title centred against the two right-hand actions */}
          <View style={styles.headerIconBtn} />
        </View>
        <ThemedText style={[styles.headerTitle, { color: textColor }]} numberOfLines={1}>
          Tenant Details
        </ThemedText>
        <View style={styles.headerActions}>
          <TouchableOpacity
            style={styles.headerIconBtn}
            onPress={handleEdit}
            accessibilityRole="button"
            accessibilityLabel="Edit tenant"
          >
            <MaterialCommunityIcons name="pencil-outline" size={22} color={textColor} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.headerIconBtn}
            onPress={handleDelete}
            accessibilityRole="button"
            accessibilityLabel="Delete tenant"
          >
            <MaterialCommunityIcons name="trash-can-outline" size={22} color={textColor} />
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 24 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero Card */}
        <View style={[styles.heroCard, { backgroundColor: cardBgColor, borderColor }]}>
          <View style={styles.heroTop}>
            {tenant.profilePicture ? (
              <Image source={{ uri: tenant.profilePicture }} style={styles.heroAvatar} />
            ) : (
              <View style={[styles.heroAvatarPlaceholder, { backgroundColor: isDark ? '#222428' : '#EDEDEF' }]}>
                <ThemedText style={[styles.heroAvatarInitial, { color: textColor }]}>{heroInitials}</ThemedText>
              </View>
            )}
            <View style={styles.heroMeta}>
              <ThemedText style={[styles.heroName, { color: textColor }]} numberOfLines={1}>
                {tenant.name}
              </ThemedText>
              <View style={[styles.heroStatusPill, { backgroundColor: isDark ? '#222428' : '#F2F2F4' }]}>
                <View style={[styles.heroStatusDot, { backgroundColor: heroStatus.color }]} />
                <ThemedText style={[styles.heroStatusText, { color: textColor }]}>{heroStatus.label}</ThemedText>
              </View>
              <ThemedText style={[styles.heroLocation, { color: secondaryTextColor }]} numberOfLines={2}>
                {[property?.address1 || tenant.propertyName, tenant.unitDisplayName, tenant.roomName]
                  .filter(Boolean)
                  .join(' · ')}
              </ThemedText>
            </View>
          </View>

          {/* Quick contact: in-app message + email */}
          <View style={styles.heroActions}>
            <TouchableOpacity
              style={[styles.heroActionBtn, { borderColor, opacity: openingChat ? 0.6 : 1 }]}
              onPress={handleMessageTenant}
              disabled={openingChat}
              accessibilityRole="button"
              accessibilityLabel={`Message ${tenant.name}`}
              accessibilityState={{ busy: openingChat, disabled: openingChat }}
            >
              {openingChat ? (
                <ActivityIndicator size="small" color={textColor} />
              ) : (
                <MaterialCommunityIcons name="message-text-outline" size={18} color={textColor} />
              )}
              <ThemedText style={[styles.heroActionText, { color: textColor }]}>Message</ThemedText>
            </TouchableOpacity>
            {!!tenant.email && (
              <TouchableOpacity
                style={[styles.heroActionBtn, { borderColor }]}
                onPress={() => Linking.openURL(`mailto:${tenant.email}`)}
                accessibilityRole="button"
                accessibilityLabel={`Email ${tenant.name}`}
              >
                <MaterialCommunityIcons name="email-outline" size={18} color={textColor} />
                <ThemedText style={[styles.heroActionText, { color: textColor }]}>Email</ThemedText>
              </TouchableOpacity>
            )}
            {noticesAvailable && (
              <TouchableOpacity
                style={[styles.heroActionBtn, { borderColor }]}
                onPress={() => setNoticeOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={`Send a notice to ${tenant.name}`}
              >
                <MaterialCommunityIcons name="bell-alert-outline" size={18} color={textColor} />
                <ThemedText style={[styles.heroActionText, { color: textColor }]}>Notice</ThemedText>
              </TouchableOpacity>
            )}
          </View>

          {/* Key stats strip */}
          <View style={[styles.heroStats, { borderTopColor: borderColor }]}>
            <View style={styles.heroStat}>
              <ThemedText style={[styles.heroStatValue, { color: textColor }]} numberOfLines={1}>
                {tenant.rentAmount != null ? `$${Number(tenant.rentAmount).toLocaleString()}` : '—'}
              </ThemedText>
              <ThemedText style={[styles.heroStatLabel, { color: secondaryTextColor }]}>Rent / month</ThemedText>
            </View>
            <View style={[styles.heroStatDivider, { backgroundColor: borderColor }]} />
            <View style={styles.heroStat}>
              <ThemedText style={[styles.heroStatValue, { color: textColor }]} numberOfLines={1}>
                {tenant.startDate ? displayDate(tenant.startDate) : '—'}
              </ThemedText>
              <ThemedText style={[styles.heroStatLabel, { color: secondaryTextColor }]}>Lease start</ThemedText>
            </View>
            <View style={[styles.heroStatDivider, { backgroundColor: borderColor }]} />
            <View style={styles.heroStat}>
              <ThemedText style={[styles.heroStatValue, { color: textColor }]} numberOfLines={1}>
                {isOpenEndedDate(tenant.endDate) ? 'Monthly' : tenant.endDate ? displayDate(tenant.endDate) : '—'}
              </ThemedText>
              <ThemedText style={[styles.heroStatLabel, { color: secondaryTextColor }]}>Lease end</ThemedText>
            </View>
          </View>
        </View>

        {/* Notices posted to this tenant (+ the compose sheet behind the hero "Notice" button) */}
        {!!id && !!tenantData?.propertyId && (
          <>
            <PostedNotices
              propertyId={tenantData.propertyId}
              tenantRecordId={id}
              reloadKey={noticesKey}
              onAvailabilityChange={setNoticesAvailable}
              style={styles.noticesCard}
            />
            <NoticeComposeSheet
              visible={noticeOpen}
              onClose={() => setNoticeOpen(false)}
              propertyId={tenantData.propertyId}
              tenantRecordId={id}
              tenantName={tenant.name}
              rentAmount={tenant.rentAmount != null ? Number(tenant.rentAmount) : null}
              onSent={() => setNoticesKey((k) => k + 1)}
            />
            {/* Files shared with this tenant (and property-wide ones); hidden until set up */}
            <DocumentsCard
              propertyId={tenantData.propertyId}
              tenantRecordId={id}
              tenantName={tenant.name}
              style={styles.noticesCard}
            />
          </>
        )}

        {/* Details */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <ThemedText style={[styles.cardTitle, { color: textColor, marginBottom: 4 }]}>Details</ThemedText>
          <View style={styles.infoList}>
            {detailRows.map((row, index) => (
              <View
                key={row.label}
                style={[
                  styles.infoRow,
                  { borderBottomColor: borderColor },
                  index === detailRows.length - 1 && { borderBottomWidth: 0 },
                ]}
              >
                <View style={styles.infoRowLeft}>
                  <MaterialCommunityIcons name={row.icon} size={18} color={secondaryTextColor} />
                  <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>{row.label}</ThemedText>
                </View>
                <ThemedText style={[styles.infoValue, { color: textColor }]} numberOfLines={2} selectable>
                  {row.value}
                </ThemedText>
              </View>
            ))}
          </View>
        </View>

        {/* ID Proofs */}
        {(tenant.idProof1 || tenant.idProof2) && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
            <ThemedText style={[styles.cardTitle, { color: textColor }]}>ID Proofs</ThemedText>
            <View style={{ flexDirection: 'row', gap: 12, marginTop: 8 }}>
              {tenant.idProof1 && (
                <View style={{ flex: 1 }}>
                  <Image
                    source={{ uri: tenant.idProof1 }}
                    style={{ width: '100%', height: 120, borderRadius: 8, resizeMode: 'cover' }}
                  />
                  <ThemedText style={[styles.infoLabel, { color: secondaryTextColor, textAlign: 'center', marginTop: 4 }]}>ID Proof 1</ThemedText>
                </View>
              )}
              {tenant.idProof2 && (
                <View style={{ flex: 1 }}>
                  <Image
                    source={{ uri: tenant.idProof2 }}
                    style={{ width: '100%', height: 120, borderRadius: 8, resizeMode: 'cover' }}
                  />
                  <ThemedText style={[styles.infoLabel, { color: secondaryTextColor, textAlign: 'center', marginTop: 4 }]}>ID Proof 2</ThemedText>
                </View>
              )}
            </View>
          </View>
        )}

        {coTenants.length > 0 && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}> 
            <View style={styles.coTenantsHeader}>
              <MaterialCommunityIcons name="account-group" size={20} color="#137fec" />
              <ThemedText style={[styles.cardTitle, styles.coTenantsTitle, { color: textColor }]}> 
                Co-Tenants ({coTenants.length})
              </ThemedText>
            </View>
            <ThemedText style={[styles.coTenantsSubtitle, { color: secondaryTextColor }]}> 
              Co-applicants converted with this tenant
            </ThemedText>
            {coTenants.map((coTenant) => (
              <View key={coTenant.id} style={[styles.coTenantRow, { borderTopColor: borderColor }]}> 
                <View style={[styles.coTenantAvatar, { backgroundColor: isDark ? '#222428' : '#EDEDEF' }]}> 
                  <ThemedText style={[styles.coTenantAvatarText, { color: textColor }]}>
                    {coTenant.full_name?.charAt(0).toUpperCase() || '?'}
                  </ThemedText>
                </View>
                <View style={styles.coTenantContent}>
                  <ThemedText style={[styles.coTenantName, { color: textColor }]}> 
                    {coTenant.full_name}
                  </ThemedText>
                  {coTenant.email ? (
                    <ThemedText style={[styles.coTenantMeta, { color: secondaryTextColor }]}> 
                      {coTenant.email}
                    </ThemedText>
                  ) : null}
                  {coTenant.phone ? (
                    <ThemedText style={[styles.coTenantMeta, { color: secondaryTextColor }]}> 
                      {coTenant.phone}
                    </ThemedText>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        )}

        {/* Payment Overview */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <View style={styles.paymentOverviewHeader}>
            <ThemedText style={[styles.cardTitle, { color: textColor }]}>Payment Overview</ThemedText>
            <View style={[styles.periodToggle, { backgroundColor: isDark ? '#26282C' : '#E5E5E7' }]}>
              {([1, 3, 6] as const).map(p => (
                <TouchableOpacity
                  key={p}
                  style={[styles.periodBtn, paymentPeriod === p && { backgroundColor: primaryColor }]}
                  onPress={() => setPaymentPeriod(p)}
                >
                  <ThemedText style={[styles.periodBtnText, { color: paymentPeriod === p ? onPrimaryColor : secondaryTextColor }]}>
                    {p}M
                  </ThemedText>
                </TouchableOpacity>
              ))}
              <TouchableOpacity
                style={[styles.periodBtn, paymentPeriod === 'cr' && { backgroundColor: primaryColor }]}
                onPress={() => {
                  setPaymentPeriod('cr');
                  setCrDraftStart(paymentCustomRange?.start ?? '');
                  setCrDraftEnd(paymentCustomRange?.end ?? '');
                  setShowCRModal(true);
                }}
              >
                <ThemedText style={[styles.periodBtnText, { color: paymentPeriod === 'cr' ? onPrimaryColor : secondaryTextColor }]}>
                  CR
                </ThemedText>
              </TouchableOpacity>
            </View>
          </View>

          <ThemedText style={[styles.periodSubtitle, { color: secondaryTextColor }]}>
            {paymentPeriod === 'cr'
              ? (paymentCustomRange
                  ? `${fmtShortDate(paymentCustomRange.start)} – ${fmtShortDate(paymentCustomRange.end)}`
                  : 'Select a date range')
              : paymentPeriod === 1 ? 'This month' : `Last ${paymentPeriod} months`}
          </ThemedText>

          <View style={styles.paymentCells}>
            {PAYMENT_CATEGORIES.map((category) => {
              const payment = tenant.payments[category.key as keyof typeof tenant.payments];
              return (
                <View key={category.key} style={[styles.paymentCell, { backgroundColor: bgColor, borderColor }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <View style={[styles.categoryDot, { backgroundColor: category.color }]} />
                    <ThemedText style={[styles.paymentCellLabel, { color: secondaryTextColor }]}>
                      {category.label}
                    </ThemedText>
                  </View>
                  <ThemedText style={[styles.paymentCellValue, { color: category.color }]}>
                    ${payment.paid.toLocaleString()}
                  </ThemedText>
                  {payment.overdue > 0 && (
                    <View style={[styles.overdueBadge, { marginTop: 4 }]}>
                      <ThemedText style={styles.overdueBadgeText}>
                        ${payment.overdue.toLocaleString()} overdue
                      </ThemedText>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        </View>

        {/* Ledger */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <View style={styles.lgHeader}>
            <View style={{ flex: 1 }}>
              <ThemedText style={[styles.cardTitle, { color: textColor, marginBottom: 2 }]}>Ledger</ThemedText>
              <ThemedText style={[styles.lgSubtitle, { color: secondaryTextColor }]}>
                {transactions.length} {transactions.length === 1 ? 'transaction' : 'transactions'}
              </ThemedText>
            </View>
            <TouchableOpacity
              style={[styles.lgIconButton, { borderColor }]}
              onPress={() => {
                if (!tenant || transactions.length === 0) {
                  Alert.alert('No Data', 'No transactions to export');
                  return;
                }
                exportTransactionsToExcel(transactions, tenant.name);
              }}
              accessibilityRole="button"
              accessibilityLabel="Export ledger to Excel"
            >
              <MaterialCommunityIcons name="tray-arrow-down" size={20} color={textColor} />
            </TouchableOpacity>
          </View>

          {/* Rent this tenant reported paying, waiting for approval (hidden when none) */}
          {!!id && <RentPaymentsToVerify tenantRecordId={id} onReviewed={loadTransactions} embedded />}

          {/* Actions */}
          <View style={styles.lgActions}>
            <TouchableOpacity
              style={[styles.lgPrimaryBtn, { backgroundColor: primaryColor }]}
              onPress={() => {
                if (!tenant || !property) return;
                router.push({
                  pathname: '/add-transaction',
                  params: {
                    type: 'income',
                    category: 'rent',
                    propertyId: tenantData?.propertyId,
                    unitId: resolvedUnitId || undefined,
                    subunitId: resolvedSubUnitId || undefined,
                    tenantId: tenant.id,
                    leaseId: currentLease?.id || undefined,
                  },
                });
              }}
              accessibilityRole="button"
            >
              <MaterialCommunityIcons name="cash-plus" size={18} color={onPrimaryColor} />
              <ThemedText style={[styles.lgBtnText, { color: onPrimaryColor }]}>Record rent</ThemedText>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.lgSecondaryBtn, { borderColor }]}
              onPress={() => {
                if (!tenant) return;
                router.push({
                  pathname: '/add-transaction',
                  params: {
                    propertyId: tenantData?.propertyId,
                    unitId: resolvedUnitId || undefined,
                    subunitId: resolvedSubUnitId || undefined,
                    tenantId: tenant.id,
                    leaseId: currentLease?.id || undefined,
                  },
                });
              }}
              accessibilityRole="button"
            >
              <MaterialCommunityIcons name="plus" size={18} color={textColor} />
              <ThemedText style={[styles.lgBtnText, { color: textColor }]}>Add transaction</ThemedText>
            </TouchableOpacity>
          </View>

          {/* Filters */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.lgChips}>
            {LEDGER_FILTERS.map((f) => {
              const selected = selectedCategory === f.key;
              return (
                <TouchableOpacity
                  key={f.key}
                  style={[
                    styles.lgChip,
                    {
                      backgroundColor: selected ? primaryColor : 'transparent',
                      borderColor: selected ? primaryColor : borderColor,
                    },
                  ]}
                  onPress={() => {
                    setSelectedCategory(f.key);
                    setLedgerShowAll(false);
                  }}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                >
                  <ThemedText style={[styles.lgChipText, { color: selected ? onPrimaryColor : textColor }]}>
                    {f.label}
                  </ThemedText>
                  <ThemedText style={[styles.lgChipCount, { color: selected ? onPrimaryColor : secondaryTextColor }]}>
                    {ledgerCounts[f.key] ?? 0}
                  </ThemedText>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Totals for the current filter */}
          {!loadingTransactions && ledgerRows.length > 0 && (
            <View style={[styles.lgTotals, { backgroundColor: bgColor }]}>
              <View style={styles.lgTotal}>
                <ThemedText style={[styles.lgTotalLabel, { color: secondaryTextColor }]}>Received</ThemedText>
                <ThemedText style={[styles.lgTotalValue, { color: textColor }]}>{formatMoney(ledgerTotals.received)}</ThemedText>
              </View>
              <View style={[styles.lgTotalDivider, { backgroundColor: borderColor }]} />
              <View style={styles.lgTotal}>
                <ThemedText style={[styles.lgTotalLabel, { color: secondaryTextColor }]}>Spent</ThemedText>
                <ThemedText style={[styles.lgTotalValue, { color: textColor }]}>{formatMoney(ledgerTotals.spent)}</ThemedText>
              </View>
              <View style={[styles.lgTotalDivider, { backgroundColor: borderColor }]} />
              <View style={styles.lgTotal}>
                <ThemedText style={[styles.lgTotalLabel, { color: secondaryTextColor }]}>Unpaid</ThemedText>
                <ThemedText
                  style={[
                    styles.lgTotalValue,
                    { color: ledgerTotals.unpaid > 0 ? (isDark ? '#F87171' : '#DC2626') : textColor },
                  ]}
                >
                  {formatMoney(ledgerTotals.unpaid)}
                </ThemedText>
              </View>
            </View>
          )}

          {/* List */}
          {loadingTransactions ? (
            <View style={styles.lgEmpty}>
              <ActivityIndicator size="small" color={secondaryTextColor} />
              <ThemedText style={[styles.lgEmptyText, { color: secondaryTextColor }]}>Loading transactions…</ThemedText>
            </View>
          ) : ledgerRows.length === 0 ? (
            <View style={styles.lgEmpty}>
              <View style={[styles.lgEmptyIcon, { backgroundColor: bgColor }]}>
                <MaterialCommunityIcons name="receipt-text-outline" size={24} color={secondaryTextColor} />
              </View>
              <ThemedText style={[styles.lgEmptyTitle, { color: textColor }]}>
                {selectedCategory === 'all'
                  ? 'No transactions yet'
                  : selectedCategory === 'rent'
                  ? 'No rent payments yet'
                  : `No ${(LEDGER_FILTERS.find(f => f.key === selectedCategory)?.label || '').toLowerCase()} transactions`}
              </ThemedText>
              <ThemedText style={[styles.lgEmptyText, { color: secondaryTextColor }]}>
                {selectedCategory === 'all' || selectedCategory === 'rent'
                  ? 'Use Record rent when this tenant pays, or Add transaction for anything else.'
                  : selectedCategory === 'maintenance'
                  ? 'Maintenance costs show here once recorded. Requests are listed under Maintenance below.'
                  : 'Transactions in this category will show up here.'}
              </ThemedText>
            </View>
          ) : (
            <View>
              {visibleLedgerRows.map((t, index) => {
                const isIncome = t.type === 'income';
                const d = parseLedgerDate(t.date);
                const monthKey = `${d.getFullYear()}-${d.getMonth()}`;
                const prev = index > 0 ? parseLedgerDate(visibleLedgerRows[index - 1].date) : null;
                const showMonth = !prev || `${prev.getFullYear()}-${prev.getMonth()}` !== monthKey;
                const amount = Number(t.amount) || 0;
                const categoryLabel = LEDGER_CATEGORY_LABELS[t.category] || 'Other';
                const title =
                  t.description?.trim() ||
                  (t.category === 'rent' && isIncome ? 'Rent payment' : `${categoryLabel} ${isIncome ? 'income' : 'expense'}`);
                const meta = [
                  d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
                  selectedCategory === 'all' ? categoryLabel : null,
                  t.vendor || null,
                ].filter(Boolean).join(' · ');
                const overRent =
                  t.category === 'rent' && isIncome && !!tenantData?.rentAmount && amount > tenantData.rentAmount
                    ? amount - tenantData.rentAmount
                    : 0;

                return (
                  <View key={t.id}>
                    {showMonth && (
                      <ThemedText style={[styles.lgMonth, { color: secondaryTextColor }]}>
                        {d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase()}
                      </ThemedText>
                    )}
                    <TouchableOpacity
                      style={[styles.lgRow, { borderTopColor: borderColor }, showMonth && { borderTopWidth: 0 }]}
                      onPress={() => router.push(`/transaction-detail?id=${t.id}` as any)}
                      accessibilityRole="button"
                      accessibilityLabel={`${title}, ${isIncome ? 'received' : 'spent'} ${formatMoney(amount)}, ${meta}${t.status !== 'paid' ? `, ${t.status}` : ''}`}
                    >
                      <View style={[styles.lgRowIcon, { backgroundColor: bgColor }]}>
                        <MaterialCommunityIcons
                          name={isIncome ? 'arrow-bottom-left' : 'arrow-top-right'}
                          size={18}
                          color={textColor}
                        />
                      </View>
                      <View style={styles.lgRowMain}>
                        <ThemedText style={[styles.lgRowTitle, { color: textColor }]} numberOfLines={1}>
                          {title}
                        </ThemedText>
                        <ThemedText style={[styles.lgRowMeta, { color: secondaryTextColor }]} numberOfLines={1}>
                          {meta}
                        </ThemedText>
                      </View>
                      <View style={styles.lgRowRight}>
                        <ThemedText
                          style={[styles.lgAmount, { color: isIncome ? (isDark ? '#34D399' : '#059669') : textColor }]}
                        >
                          {isIncome ? '+' : '−'}{formatMoney(amount)}
                        </ThemedText>
                        {t.status !== 'paid' ? (
                          <ThemedText
                            style={[
                              styles.lgStatus,
                              {
                                color:
                                  t.status === 'overdue'
                                    ? (isDark ? '#F87171' : '#DC2626')
                                    : (isDark ? '#FBBF24' : '#B45309'),
                              },
                            ]}
                          >
                            {t.status === 'overdue' ? 'Overdue' : 'Pending'}
                          </ThemedText>
                        ) : overRent > 0 ? (
                          <ThemedText style={[styles.lgStatus, { color: secondaryTextColor }]}>
                            {formatMoney(overRent)} over rent
                          </ThemedText>
                        ) : null}
                      </View>
                    </TouchableOpacity>
                  </View>
                );
              })}

              {ledgerRows.length > LEDGER_PREVIEW_COUNT && (
                <TouchableOpacity
                  style={[styles.lgShowAll, { borderColor }]}
                  onPress={() => setLedgerShowAll(v => !v)}
                  accessibilityRole="button"
                >
                  <ThemedText style={[styles.lgShowAllText, { color: textColor }]}>
                    {ledgerShowAll ? 'Show less' : `Show all ${ledgerRows.length}`}
                  </ThemedText>
                  <MaterialCommunityIcons
                    name={ledgerShowAll ? 'chevron-up' : 'chevron-down'}
                    size={18}
                    color={textColor}
                  />
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>

        {/* Maintenance requests */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <ThemedText style={[styles.cardTitle, { color: textColor, marginBottom: 2 }]}>Maintenance</ThemedText>
          <ThemedText style={[styles.lgSubtitle, { color: secondaryTextColor }]}>
            {(() => {
              const open = maintenanceRequests.filter(r => MAINTENANCE_OPEN_STATUSES.includes(r.status)).length;
              const total = maintenanceRequests.length;
              if (total === 0) return 'Requests from this tenant';
              return `${open} open · ${total} total`;
            })()}
          </ThemedText>

          {loadingMaintenance ? (
            <View style={styles.lgEmpty}>
              <ActivityIndicator size="small" color={secondaryTextColor} />
            </View>
          ) : maintenanceRequests.length === 0 ? (
            <View style={styles.lgEmpty}>
              <View style={[styles.lgEmptyIcon, { backgroundColor: bgColor }]}>
                <MaterialCommunityIcons name="wrench-outline" size={22} color={secondaryTextColor} />
              </View>
              <ThemedText style={[styles.lgEmptyText, { color: secondaryTextColor }]}>
                No maintenance requests from this tenant.
              </ThemedText>
            </View>
          ) : (
            <View style={{ marginTop: 8 }}>
              {(maintenanceShowAll
                ? maintenanceRequests
                : maintenanceRequests.slice(0, MAINTENANCE_PREVIEW_COUNT)
              ).map((r, index) => {
                const isOpen = MAINTENANCE_OPEN_STATUSES.includes(r.status);
                const meta = [
                  r.category ? r.category.charAt(0).toUpperCase() + r.category.slice(1) : null,
                  new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                ].filter(Boolean).join(' · ');
                const statusLabel = MAINTENANCE_STATUS_LABELS[r.status] || r.status;
                return (
                  <TouchableOpacity
                    key={r.id}
                    style={[styles.lgRow, { borderTopColor: borderColor }, index === 0 && { borderTopWidth: 0 }]}
                    onPress={() => router.push({ pathname: '/landlord-maintenance-detail', params: { id: r.id } })}
                    accessibilityRole="button"
                    accessibilityLabel={`${r.title || 'Maintenance request'}, ${statusLabel}, ${meta}`}
                  >
                    <View style={[styles.lgRowIcon, { backgroundColor: bgColor }]}>
                      <MaterialCommunityIcons
                        name={isOpen ? 'wrench-outline' : 'check'}
                        size={18}
                        color={isOpen ? textColor : secondaryTextColor}
                      />
                    </View>
                    <View style={styles.lgRowMain}>
                      <ThemedText style={[styles.lgRowTitle, { color: textColor }]} numberOfLines={1}>
                        {r.title?.trim() || 'Maintenance request'}
                      </ThemedText>
                      <ThemedText style={[styles.lgRowMeta, { color: secondaryTextColor }]} numberOfLines={1}>
                        {meta}
                      </ThemedText>
                    </View>
                    <View style={[styles.mxStatus, { backgroundColor: bgColor }]}>
                      {isOpen && (
                        <View style={[styles.mxStatusDot, { backgroundColor: isDark ? '#FBBF24' : '#D97706' }]} />
                      )}
                      <ThemedText
                        style={[styles.mxStatusText, { color: isOpen ? textColor : secondaryTextColor }]}
                        numberOfLines={1}
                      >
                        {statusLabel}
                      </ThemedText>
                    </View>
                    <MaterialCommunityIcons name="chevron-right" size={18} color={secondaryTextColor} />
                  </TouchableOpacity>
                );
              })}

              {maintenanceRequests.length > MAINTENANCE_PREVIEW_COUNT && (
                <TouchableOpacity
                  style={[styles.lgShowAll, { borderColor }]}
                  onPress={() => setMaintenanceShowAll(v => !v)}
                  accessibilityRole="button"
                >
                  <ThemedText style={[styles.lgShowAllText, { color: textColor }]}>
                    {maintenanceShowAll ? 'Show less' : `Show all ${maintenanceRequests.length}`}
                  </ThemedText>
                  <MaterialCommunityIcons
                    name={maintenanceShowAll ? 'chevron-up' : 'chevron-down'}
                    size={18}
                    color={textColor}
                  />
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>

        {/* Lease Section (landlord, or the manager of this tenant's property) */}
        {(user?.role === 'landlord' || user?.role === 'manager') && (
          <View style={[styles.section, { backgroundColor: cardBgColor, borderColor }]}>
            <View style={styles.sectionHeader}>
              <MaterialCommunityIcons name="file-document-outline" size={18} color={primaryColor} />
              <ThemedText style={[styles.sectionTitle, { color: textColor }]}>Lease</ThemedText>
            </View>

            {leaseLoading ? (
              <ActivityIndicator size="small" color={primaryColor} style={{ marginVertical: 16 }} />
            ) : currentLease ? (
              <>
                {/* Status badge */}
                <View style={[styles.leaseBadgeRow]}>
                  <View style={[styles.leaseBadge, { backgroundColor: leaseStatusColor(currentLease.status) + '20' }]}>
                    <View style={[styles.leaseBadgeDot, { backgroundColor: leaseStatusColor(currentLease.status) }]} />
                    <ThemedText style={[styles.leaseBadgeText, { color: leaseStatusColor(currentLease.status) }]}>
                      {leaseStatusLabel(currentLease.status)}
                    </ThemedText>
                  </View>
                </View>

                {/* Actions row */}
                <View style={styles.leaseActionsRow}>
                  <TouchableOpacity
                    style={[styles.leaseActionBtn, { backgroundColor: primaryColor + '18' }]}
                    onPress={() => router.push(`/lease-detail?id=${currentLease.id}` as any)}
                  >
                    <MaterialCommunityIcons name="eye-outline" size={16} color={primaryColor} />
                    <ThemedText style={[styles.leaseActionText, { color: primaryColor }]}>View</ThemedText>
                  </TouchableOpacity>

                  {currentLease.status !== 'terminated' && (
                    <TouchableOpacity
                      style={[styles.leaseActionBtn, { backgroundColor: '#f59e0b18' }]}
                      onPress={() => setLeaseManageDialog({ visible: true, action: 'replace', isLoading: false })}
                    >
                      <MaterialCommunityIcons name="file-replace-outline" size={16} color="#f59e0b" />
                      <ThemedText style={[styles.leaseActionText, { color: '#f59e0b' }]}>Replace</ThemedText>
                    </TouchableOpacity>
                  )}

                  {currentLease.status !== 'terminated' && (
                    <TouchableOpacity
                      style={[styles.leaseActionBtn, { backgroundColor: '#ef444418' }]}
                      onPress={() => setLeaseManageDialog({ visible: true, action: 'delete', isLoading: false })}
                    >
                      <MaterialCommunityIcons name="trash-can-outline" size={16} color="#ef4444" />
                      <ThemedText style={[styles.leaseActionText, { color: '#ef4444' }]}>Delete</ThemedText>
                    </TouchableOpacity>
                  )}
                </View>

                {/* End lease early / scheduled end */}
                {['active', 'signed_pending_move_in'].includes(currentLease.status) && (
                  currentLease.termination_date ? (
                    <TouchableOpacity
                      style={[styles.endLeaseNote, { borderColor }]}
                      onPress={() => router.push(`/lease-detail?id=${currentLease.id}` as any)}
                      accessibilityRole="button"
                    >
                      <MaterialCommunityIcons name="calendar-remove-outline" size={18} color={textColor} />
                      <ThemedText style={[styles.endLeaseNoteText, { color: textColor }]}>
                        Ending early on {fmtDate(currentLease.termination_date)}
                      </ThemedText>
                      <MaterialCommunityIcons name="chevron-right" size={18} color={secondaryTextColor} />
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[styles.endLeaseBtn, { borderColor: isDark ? '#F87171' : '#DC2626' }]}
                      onPress={() => setShowEndLeaseSheet(true)}
                      accessibilityRole="button"
                      accessibilityLabel="End lease early"
                    >
                      <MaterialCommunityIcons name="calendar-remove-outline" size={18} color={isDark ? '#F87171' : '#DC2626'} />
                      <ThemedText style={[styles.endLeaseBtnText, { color: isDark ? '#F87171' : '#DC2626' }]}>
                        End lease early
                      </ThemedText>
                    </TouchableOpacity>
                  )
                )}

                <EndLeaseSheet
                  visible={showEndLeaseSheet}
                  leaseId={currentLease.id}
                  tenantName={tenantData ? `${tenantData.firstName} ${tenantData.lastName}`.trim() : undefined}
                  propertyLabel={currentLease.form_data?.unitAddress
                    ? `${currentLease.form_data.unitAddress.streetNumber} ${currentLease.form_data.unitAddress.streetName}`.trim()
                    : undefined}
                  leaseStartDate={currentLease.effective_date}
                  leaseEndDate={currentLease.expiry_date}
                  onClose={() => setShowEndLeaseSheet(false)}
                  onDone={(result) => {
                    setShowEndLeaseSheet(false);
                    setLeaseReloadKey(k => k + 1);
                    if (user?.id) useTenantStore.getState().loadFromSupabase(user.id);
                    Alert.alert(
                      result === 'ended' ? 'Lease ended' : 'Lease end scheduled',
                      result === 'ended'
                        ? 'The tenant no longer has access to this home. The lease stays in your records.'
                        : 'The lease will end automatically on the date you chose. The tenant has been notified.',
                      result === 'ended' ? [{ text: 'OK', onPress: () => router.back() }] : undefined
                    );
                  }}
                />
              </>
            ) : (
              <TouchableOpacity
                style={[styles.uploadLeaseBtn, { borderColor: primaryColor + '60' }]}
                onPress={handleUploadLease}
                disabled={leaseLoading}
              >
                <MaterialCommunityIcons name="upload" size={20} color={primaryColor} />
                <ThemedText style={[styles.uploadLeaseBtnText, { color: primaryColor }]}>Upload Lease</ThemedText>
              </TouchableOpacity>
            )}
          </View>
        )}
      </ScrollView>

      {/* Custom Range modal */}
      <Modal
        visible={showCRModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowCRModal(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setShowCRModal(false)} />
          <View style={{ backgroundColor: cardBgColor, padding: 20, borderTopLeftRadius: 20, borderTopRightRadius: 20 }}>
            <ThemedText style={{ fontSize: 17, fontWeight: '700', color: textColor, marginBottom: 16 }}>
              Custom Date Range
            </ThemedText>

            <TouchableOpacity
              style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor, marginBottom: 10, backgroundColor: isDark ? '#141517' : '#F7F7F8' }}
              onPress={() => { setShowCRStartPicker(true); setShowCREndPicker(false); }}
            >
              <ThemedText style={{ color: crDraftStart ? textColor : secondaryTextColor }}>
                {crDraftStart ? fmtShortDate(crDraftStart) : 'Start Date'}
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
              style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor, marginBottom: 20, backgroundColor: isDark ? '#141517' : '#F7F7F8' }}
              onPress={() => { setShowCREndPicker(true); setShowCRStartPicker(false); }}
            >
              <ThemedText style={{ color: crDraftEnd ? textColor : secondaryTextColor }}>
                {crDraftEnd ? fmtShortDate(crDraftEnd) : 'End Date'}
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
                style={{ flex: 1, padding: 14, borderRadius: 10, borderWidth: 1, borderColor, alignItems: 'center' }}
                onPress={() => setShowCRModal(false)}
              >
                <ThemedText style={{ color: textColor }}>Cancel</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, backgroundColor: primaryColor, alignItems: 'center' }}
                onPress={() => {
                  if (!crDraftStart || !crDraftEnd) {
                    Alert.alert('Select both start and end dates');
                    return;
                  }
                  if (crDraftStart > crDraftEnd) {
                    Alert.alert('End date must be after start date');
                    return;
                  }
                  setPaymentCustomRange({ start: crDraftStart, end: crDraftEnd });
                  setShowCRModal(false);
                }}
              >
                <ThemedText style={{ color: onPrimaryColor, fontWeight: '700' }}>Apply</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <DeleteConfirmDialog
        visible={deleteDialogVisible}
        entityType="tenant"
        entityName={tenantData ? `${tenantData.firstName} ${tenantData.lastName}` : undefined}
        hasTenant={false}
        isLoading={deleteDialogLoading}
        onCancel={() => setDeleteDialogVisible(false)}
        onConfirm={handleConfirmDelete}
      />

      <LeaseManageDialog
        visible={leaseManageDialog.visible}
        action={leaseManageDialog.action}
        leaseStatus={currentLease?.status ?? ''}
        entityName={tenantData ? `${tenantData.firstName} ${tenantData.lastName}` : undefined}
        isLoading={leaseManageDialog.isLoading}
        onCancel={() => setLeaseManageDialog(d => ({ ...d, visible: false }))}
        onConfirm={handleConfirmLeaseManage}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    flex: 1,
    textAlign: 'center',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerIconBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  heroCard: {
    borderRadius: 16,
    marginBottom: 16,
    borderWidth: 1,
    overflow: 'hidden',
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 14,
  },
  heroAvatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
  },
  heroAvatarPlaceholder: {
    width: 64,
    height: 64,
    borderRadius: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  heroAvatarInitial: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  heroMeta: {
    flex: 1,
    gap: 6,
  },
  heroName: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
  },
  heroStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  heroStatusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  heroStatusText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  heroLocation: {
    fontSize: 14,
    lineHeight: 20,
  },
  heroActions: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  heroActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
  },
  heroActionText: {
    fontSize: 15,
    fontWeight: '600',
  },
  noticesCard: {
    borderRadius: 12,
    marginTop: 0,
    marginBottom: 16,
  },
  heroStats: {
    flexDirection: 'row',
    borderTopWidth: 1,
  },
  heroStat: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 4,
    gap: 2,
  },
  heroStatValue: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
  },
  heroStatLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  heroStatDivider: {
    width: 1,
    marginVertical: 12,
  },
  infoRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  card: {
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 16,
  },
  infoList: {
    gap: 0,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 48,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  infoLabel: {
    fontSize: 14,
  },
  infoValue: {
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'right',
    flex: 1,
    marginLeft: 16,
  },
  coTenantsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  coTenantsTitle: {
    marginBottom: 0,
  },
  coTenantsSubtitle: {
    fontSize: 13,
    marginBottom: 12,
  },
  coTenantRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingTop: 12,
    marginTop: 12,
    borderTopWidth: 1,
  },
  coTenantAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coTenantAvatarText: {
    fontSize: 16,
    fontWeight: '700',
  },
  coTenantContent: {
    flex: 1,
    gap: 2,
  },
  coTenantName: {
    fontSize: 15,
    fontWeight: '600',
  },
  coTenantMeta: {
    fontSize: 13,
  },
  paymentOverviewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  periodToggle: {
    flexDirection: 'row',
    borderRadius: 8,
    padding: 2,
    gap: 2,
  },
  periodBtn: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 6,
  },
  periodBtnText: {
    fontSize: 11,
    fontWeight: '700',
  },
  periodSubtitle: {
    fontSize: 12,
    marginBottom: 12,
  },
  paymentCells: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  paymentCell: {
    width: '47.5%',
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  categoryDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  paymentCellLabel: {
    fontSize: 14,
    fontWeight: '500',
  },
  paymentCellValue: {
    fontSize: 18,
    fontWeight: '700',
  },
  paymentCellTotal: {
    fontSize: 12,
  },
  overdueBadge: {
    marginTop: 2,
    backgroundColor: '#fef2f2',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  overdueBadgeText: {
    fontSize: 11,
    color: '#ef4444',
    fontWeight: '600',
  },
  ledgerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  ledgerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  ledgerActionButton: {
    width: 32,
    height: 32,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  categoryScroll: {
    marginBottom: 16,
  },
  categoryContainer: {
    flexDirection: 'row',
    gap: 8,
    paddingBottom: 8,
  },
  categoryButton: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
  },
  categoryButtonText: {
    fontSize: 14,
  },
  emptyLedger: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 8,
  },
  emptyLedgerTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  emptyLedgerSubtitle: {
    fontSize: 14,
    textAlign: 'center',
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  loadingText: {
    fontSize: 16,
  },
  transactionsList: {
    gap: 0,
  },
  transactionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  transactionLeft: {
    flex: 1,
  },
  transactionDate: {
    fontSize: 14,
    fontWeight: '600',
  },
  transactionDesc: {
    fontSize: 12,
    marginTop: 2,
  },
  transactionRight: {
    alignItems: 'flex-end',
    gap: 4,
  },
  transactionAmount: {
    fontSize: 16,
    fontWeight: '700',
  },
  overpaidNote: {
    fontSize: 11,
    fontWeight: '600',
    color: '#10b981',
  },
  transactionStatus: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
  },
  transactionStatusText: {
    fontSize: 10,
    fontWeight: '600',
    textTransform: 'capitalize',
  },
  section: {
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 16,
    overflow: 'hidden',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  leaseBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 6,
  },
  leaseBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  leaseBadgeDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  leaseBadgeText: {
    fontSize: 13,
    fontWeight: '600',
  },
  mxStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    maxWidth: 130,
  },
  mxStatusDot: { width: 6, height: 6, borderRadius: 3 },
  mxStatusText: { fontSize: 12, fontWeight: '600' },
  lgHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  lgSubtitle: { fontSize: 13, marginTop: 2 },
  lgIconButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lgActions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  lgPrimaryBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  lgSecondaryBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  lgBtnText: { fontSize: 15, fontWeight: '600' },
  lgChips: { gap: 8, paddingTop: 14, paddingBottom: 4 },
  lgChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    borderWidth: 1,
  },
  lgChipText: { fontSize: 14, fontWeight: '600' },
  lgChipCount: { fontSize: 13, fontWeight: '500' },
  lgTotals: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingVertical: 12, marginTop: 12 },
  lgTotal: { flex: 1, alignItems: 'center' },
  lgTotalLabel: { fontSize: 12, fontWeight: '500' },
  lgTotalValue: { fontSize: 15, fontWeight: '700', marginTop: 2 },
  lgTotalDivider: { width: 1, height: 28 },
  lgMonth: { fontSize: 12, fontWeight: '600', letterSpacing: 0.6, marginTop: 18, marginBottom: 4 },
  lgRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  lgRowIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  lgRowMain: { flex: 1, minWidth: 0 },
  lgRowTitle: { fontSize: 15, fontWeight: '500' },
  lgRowMeta: { fontSize: 13, marginTop: 2 },
  lgRowRight: { alignItems: 'flex-end', maxWidth: '45%' },
  lgAmount: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
  lgStatus: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  lgShowAll: {
    marginTop: 8,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  lgShowAllText: { fontSize: 14, fontWeight: '600' },
  lgEmpty: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 12, gap: 8 },
  lgEmptyIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  lgEmptyTitle: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
  lgEmptyText: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  endLeaseBtn: {
    marginHorizontal: 16,
    marginBottom: 16,
    minHeight: 44,
    borderWidth: 1.5,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  endLeaseBtnText: { fontSize: 15, fontWeight: '600' },
  endLeaseNote: {
    marginHorizontal: 16,
    marginBottom: 16,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  endLeaseNoteText: { flex: 1, fontSize: 14, fontWeight: '500' },
  leaseActionsRow: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 16,
    flexWrap: 'wrap',
  },
  leaseActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  leaseActionText: {
    fontSize: 13,
    fontWeight: '600',
  },
  uploadLeaseBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginVertical: 16,
    paddingVertical: 11,
    borderRadius: 10,
    justifyContent: 'center',
  },
  uploadLeaseBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#fff',
  },
});
