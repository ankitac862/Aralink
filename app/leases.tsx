/**
 * Leases List Screen (landlord / manager)
 *
 * All leases, or one property's leases (?propertyId=). Each card shows who the lease is for,
 * where, rent and dates, the current stage in plain words, and the one action that moves it
 * forward (send, upload signed copy, convert to tenant). Less common actions live under "More".
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  View,
  ActivityIndicator,
  Linking,
  Alert,
  AppState,
  AppStateStatus,
  ActionSheetIOS,
  Platform,
  RefreshControl,
  TextInput,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { useFocusEffect, useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { PropertyGroupHeader } from '@/components/property-group-header';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useManagedProperties } from '@/hooks/use-managed-properties';
import { groupByProperty } from '@/lib/groupByProperty';
import { useAuthStore } from '@/store/authStore';
import { useTenantStore } from '@/store/tenantStore';
import {
  DbLease,
  fetchLeases,
  fetchLeasesByProperty,
  supabase,
  convertApplicantToTenant,
  leaseNeedsApplicantTenantConversion,
  deleteLeaseWithCleanup,
  replaceLeaseDocument,
  resolveLeaseRecipientEmail,
} from '@/lib/supabase';
import { sendLeaseToTenant } from '@/services/lease-generation-service';
import { LeaseManageDialog, LeaseManageAction } from '@/components/lease-manage-dialog';
import { usePropertyStore } from '@/store/propertyStore';
import { fmtDate } from '@/lib/dateUtils';

/** "Jan 1, 2027" — short enough for the three-column facts row. */
function shortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (isNaN(d.getTime())) return fmtDate(iso, '—');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
import { getLeaseStage, LeaseStageKey } from '@/utils/leaseStage';
import { startUploadSignedLease } from '@/utils/uploadSignedLease';

type FilterKey = 'all' | 'action' | 'waiting' | 'complete' | 'ended';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'action', label: 'Needs action' },
  { key: 'waiting', label: 'With tenant' },
  { key: 'complete', label: 'Signed' },
  { key: 'ended', label: 'Ended' },
];

// Which filter each stage belongs to, and list order (most urgent first).
const STAGE_GROUP: Record<LeaseStageKey, Exclude<FilterKey, 'all'>> = {
  not_sent: 'action',
  tenant_signed: 'action',
  rejected: 'action',
  with_tenant: 'waiting',
  complete: 'complete',
  active: 'complete',
  ended: 'ended',
};
const STAGE_ORDER: Record<LeaseStageKey, number> = {
  tenant_signed: 0,
  rejected: 1,
  not_sent: 2,
  with_tenant: 3,
  complete: 4,
  active: 5,
  ended: 6,
};

export default function LeasesScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ propertyId?: string }>();

  const { user } = useAuthStore();
  const { getPropertyById } = usePropertyStore();
  const { loadFromSupabase: loadTenants } = useTenantStore();

  const [leases, setLeases] = useState<DbLease[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyLeaseId, setBusyLeaseId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [query, setQuery] = useState('');
  const hasLoadedOnce = useRef(false);

  const [manageDialog, setManageDialog] = useState<{
    visible: boolean;
    action: LeaseManageAction;
    lease: DbLease | null;
    isLoading: boolean;
  }>({ visible: false, action: 'delete', lease: null, isLoading: false });
  const isPickingFileRef = useRef(false);

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const chipBg = isDark ? '#26282C' : '#E8E8EA';
  const inputBg = isDark ? '#1A1B1E' : '#FFFFFF';

  const property = params.propertyId ? getPropertyById(params.propertyId) : null;
  // Landlords, and property managers (whose list only has leases on properties they manage).
  const isLandlord = user?.role === 'landlord' || user?.role === 'manager';
  const groupForManager = user?.role === 'manager' && !params.propertyId;
  const { byId: managedInfo, labelOf } = useManagedProperties(groupForManager);

  // ---------- data ----------

  /** Tenant/applicant display name per lease: lease form → application → tenant record. */
  const loadNames = async (list: DbLease[]) => {
    const result: Record<string, string> = {};
    const appIds = new Set<string>();
    const tenantIds = new Set<string>();

    for (const l of list) {
      const fromForm = (l.form_data as any)?.tenantNames?.find((n: string) => n?.trim());
      if (fromForm) result[l.id] = fromForm.trim();
      else if (l.application_id) appIds.add(l.application_id);
      else if (l.tenant_id) tenantIds.add(l.tenant_id);
    }

    const [apps, tenants] = await Promise.all([
      appIds.size
        ? supabase.from('applications').select('id, applicant_name').in('id', [...appIds])
        : Promise.resolve({ data: [] as any[] }),
      tenantIds.size
        ? supabase.from('tenants').select('id, first_name, last_name').in('id', [...tenantIds])
        : Promise.resolve({ data: [] as any[] }),
    ]);
    const appName = new Map((apps.data || []).map((a: any) => [a.id, a.applicant_name]));
    const tenantName = new Map(
      (tenants.data || []).map((t: any) => [t.id, `${t.first_name || ''} ${t.last_name || ''}`.trim()]),
    );

    for (const l of list) {
      if (result[l.id]) continue;
      const n = (l.application_id && appName.get(l.application_id)) || (l.tenant_id && tenantName.get(l.tenant_id));
      if (n) result[l.id] = n;
    }
    setNames(result);
  };

  const loadLeases = useCallback(async () => {
    if (!user?.id) return;
    if (!hasLoadedOnce.current) setIsLoading(true);
    try {
      const data = params.propertyId ? await fetchLeasesByProperty(params.propertyId) : await fetchLeases(user.id);
      setLeases(data);
      await loadNames(data);
    } catch (error) {
      console.error('Error loading leases:', error);
    } finally {
      hasLoadedOnce.current = true;
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [user?.id, params.propertyId]);

  useFocusEffect(
    useCallback(() => {
      loadLeases();
    }, [loadLeases]),
  );

  useEffect(() => {
    let current = AppState.currentState;
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (current.match(/inactive|background/) && next === 'active') loadLeases();
      current = next;
    });
    return () => sub.remove();
  }, [loadLeases]);

  // ---------- derived ----------

  const rows = useMemo(
    () =>
      leases.map((lease) => {
        const name = names[lease.id] || null;
        const stage = getLeaseStage(lease, name);
        const prop = getPropertyById(lease.property_id);
        const address = prop ? `${prop.address1}, ${prop.city}` : 'Unknown property';
        const rent = Number((lease.form_data as any)?.baseRent);
        return {
          lease,
          name,
          stage,
          address,
          rent: Number.isFinite(rent) && rent > 0 ? rent : null,
          needsConvert: leaseNeedsApplicantTenantConversion(lease),
        };
      }),
    [leases, names, getPropertyById],
  );

  const counts = useMemo(() => {
    const c: Record<FilterKey, number> = { all: rows.length, action: 0, waiting: 0, complete: 0, ended: 0 };
    rows.forEach((r) => {
      c[STAGE_GROUP[r.stage.key]] += 1;
      // A signed lease whose applicant isn't a tenant yet still needs the landlord.
      if (r.needsConvert && STAGE_GROUP[r.stage.key] !== 'action') c.action += 1;
    });
    return c;
  }, [rows]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((r) => {
        if (filter !== 'all') {
          const inGroup = STAGE_GROUP[r.stage.key] === filter || (filter === 'action' && r.needsConvert);
          if (!inGroup) return false;
        }
        if (!q) return true;
        return (r.name || '').toLowerCase().includes(q) || r.address.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const byStage = STAGE_ORDER[a.stage.key] - STAGE_ORDER[b.stage.key];
        if (byStage !== 0) return byStage;
        return (b.lease.updated_at || '').localeCompare(a.lease.updated_at || '');
      });
  }, [rows, filter, query]);

  // ---------- actions ----------

  // Same rule as before: landlord only, not once the lease is fully signed or active.
  const canEditLease = (lease: DbLease) =>
    isLandlord && lease.status !== 'signed_pending_move_in' && lease.status !== 'active';

  const handleEditLease = (lease: DbLease) => {
    Alert.alert('Edit lease?', 'This resets signing progress. Generate a new PDF after you save your changes.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Continue',
        onPress: () => router.push({ pathname: '/lease-wizard/step1', params: { leaseId: lease.id, edit: '1' } }),
      },
    ]);
  };

  const handleSend = async (lease: DbLease) => {
    setBusyLeaseId(lease.id);
    const resolved = await resolveLeaseRecipientEmail(lease);
    setBusyLeaseId(null);
    if (!resolved.email) {
      Alert.alert(
        'No email for this lease',
        'Open the lease and add the tenant’s email, or link it to an application, then send it.',
      );
      return;
    }
    const isReminder = lease.status === 'sent';
    Alert.alert(
      isReminder ? 'Send reminder?' : 'Send lease?',
      isReminder
        ? `Email the lease to ${resolved.email} again?`
        : `Email this lease to ${resolved.email}? They sign it and email the signed copy back to you.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: isReminder ? 'Send reminder' : 'Send',
          onPress: async () => {
            setBusyLeaseId(lease.id);
            try {
              const result = await sendLeaseToTenant(lease.id, {
                tenantEmail: resolved.email!,
                recipientUserId: resolved.userId || undefined,
                propertyId: lease.property_id,
                applicationId: lease.application_id,
                tenantId: lease.tenant_id,
              });
              if (result.success) {
                Alert.alert(
                  'Lease sent',
                  result.emailSent
                    ? `Emailed to ${resolved.email}. When the signed copy comes back, tap "Upload Signed Lease".`
                    : `The tenant can see it in the app, but the email could not be delivered${result.emailWarning ? ` (${result.emailWarning})` : ''}.`,
                );
                await loadLeases();
              } else {
                Alert.alert('Could not send', result.error || 'Please try again.');
              }
            } finally {
              setBusyLeaseId(null);
            }
          },
        },
      ],
    );
  };

  const handleUploadSigned = (lease: DbLease) => {
    if (!user?.id) return;
    startUploadSignedLease({
      leaseId: lease.id,
      userId: user.id,
      setBusy: (busy) => setBusyLeaseId(busy ? lease.id : null),
      onDone: loadLeases,
    });
  };

  const handleConvert = (lease: DbLease, name: string | null) => {
    const who = name || 'this applicant';
    Alert.alert('Add as tenant?', `Add ${who} as a tenant of this property and link them to this lease?`, [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Add as tenant',
        onPress: async () => {
          setBusyLeaseId(lease.id);
          try {
            const result = await convertApplicantToTenant({
              applicationId: lease.application_id!,
              propertyId: lease.property_id,
              unitId: lease.unit_id || undefined,
              leaseId: lease.id,
              startDate: lease.effective_date || undefined,
              landlordFinalize: true,
            });
            if (result?.tenant) {
              if (user?.id) await loadTenants(user.id);
              await loadLeases();
              Alert.alert('Tenant added', `${who} is now a tenant on this lease.`);
            } else {
              Alert.alert('Not finished', 'Could not add the tenant. Open the lease and try again.');
            }
          } catch (e) {
            Alert.alert('Error', e instanceof Error ? e.message : 'Conversion failed');
          } finally {
            setBusyLeaseId(null);
          }
        },
      },
    ]);
  };

  const openPdf = (lease: DbLease) => {
    if (lease.document_url) Linking.openURL(lease.document_url);
    else Alert.alert('No document', 'This lease does not have a PDF yet.');
  };

  const openMore = (lease: DbLease) => {
    const options: { label: string; destructive?: boolean; run: () => void }[] = [
      { label: 'Open lease details', run: () => router.push(`/lease-detail?id=${lease.id}`) },
    ];
    if (lease.document_url) options.push({ label: 'View / download PDF', run: () => openPdf(lease) });
    if (lease.status === 'sent') options.push({ label: 'Send reminder email', run: () => handleSend(lease) });
    if (canEditLease(lease)) options.push({ label: 'Edit lease', run: () => handleEditLease(lease) });
    if (isLandlord && lease.status !== 'terminated') {
      options.push({ label: 'Replace document', run: () => setManageDialog({ visible: true, action: 'replace', lease, isLoading: false }) });
      options.push({ label: 'Delete lease', destructive: true, run: () => setManageDialog({ visible: true, action: 'delete', lease, isLoading: false }) });
    }

    if (Platform.OS === 'ios') {
      const destructiveButtonIndex = options.findIndex((o) => o.destructive);
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...options.map((o) => o.label), 'Cancel'],
          cancelButtonIndex: options.length,
          destructiveButtonIndex: destructiveButtonIndex >= 0 ? destructiveButtonIndex : undefined,
        },
        (i) => options[i]?.run(),
      );
    } else {
      Alert.alert('Lease options', undefined, [
        ...options.map((o) => ({ text: o.label, style: o.destructive ? ('destructive' as const) : ('default' as const), onPress: o.run })),
        { text: 'Cancel', style: 'cancel' as const },
      ]);
    }
  };

  const handleConfirmManage = async () => {
    const { action, lease } = manageDialog;
    if (!lease || !user?.id) return;

    if (action === 'delete') {
      setManageDialog((d) => ({ ...d, isLoading: true }));
      const result = await deleteLeaseWithCleanup(lease, user.id);
      setManageDialog((d) => ({ ...d, isLoading: false, visible: false }));
      if (result.success) await loadLeases();
      else Alert.alert('Delete failed', result.error ?? 'Something went wrong. Please try again.');
      return;
    }

    // replace — open picker while dialog is still visible (avoids modal dismiss animation race)
    if (isPickingFileRef.current) return;
    isPickingFileRef.current = true;
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
      if (picked.canceled) return;

      setManageDialog((d) => ({ ...d, isLoading: true }));
      try {
        const result = await replaceLeaseDocument(lease, picked.assets[0].uri, user.id);
        setManageDialog((d) => ({ ...d, isLoading: false, visible: false }));
        if (result.success) {
          await loadLeases();
          Alert.alert('Replaced', 'The lease document has been replaced.');
        } else {
          Alert.alert('Replace failed', result.error ?? 'Something went wrong. Please try again.');
        }
      } catch {
        setManageDialog((d) => ({ ...d, isLoading: false, visible: false }));
        Alert.alert('Replace failed', 'An unexpected error occurred. Please try again.');
      }
    } finally {
      isPickingFileRef.current = false;
    }
  };

  // ---------- render ----------

  const formatMoney = (n: number) => `$${n.toLocaleString('en-CA', { maximumFractionDigits: 2 })}`;

  const renderPrimaryAction = (r: (typeof rows)[number]) => {
    const { lease, stage } = r;
    const busy = busyLeaseId === lease.id;
    let label: string | null = null;
    let icon = 'send';
    let onPress: (() => void) | null = null;

    if (stage.needsSend && lease.document_url) {
      label = 'Send to Tenant';
      icon = 'send';
      onPress = () => handleSend(lease);
    } else if (stage.needsSend) {
      // Draft without a PDF yet — finish it on the lease screen (upload/generate) before sending.
      label = 'Finish Lease';
      icon = 'file-document-edit-outline';
      onPress = () => router.push(`/lease-detail?id=${lease.id}`);
    } else if (stage.canUploadSigned && isLandlord) {
      label = 'Upload Signed Lease';
      icon = 'file-upload-outline';
      onPress = () => handleUploadSigned(lease);
    } else if (r.needsConvert) {
      label = 'Add as Tenant';
      icon = 'account-plus-outline';
      onPress = () => handleConvert(lease, r.name);
    } else if (stage.key === 'rejected' && canEditLease(lease)) {
      label = 'Edit & Resend';
      icon = 'pencil-outline';
      onPress = () => handleEditLease(lease);
    }

    return (
      <View style={styles.actionsRow}>
        {label && onPress && (
          <TouchableOpacity
            style={[styles.primaryAction, { backgroundColor: primaryColor }]}
            onPress={onPress}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={`${label} for ${r.name || r.address}`}>
            {busy ? (
              <ActivityIndicator size="small" color={onPrimaryColor} />
            ) : (
              <>
                <MaterialCommunityIcons name={icon as any} size={18} color={onPrimaryColor} />
                <ThemedText style={[styles.primaryActionText, { color: onPrimaryColor }]}>{label}</ThemedText>
              </>
            )}
          </TouchableOpacity>
        )}
        {lease.document_url && (
          <TouchableOpacity
            style={[styles.secondaryAction, { borderColor }, !label && { flex: 1 }]}
            onPress={() => openPdf(lease)}
            accessibilityRole="button"
            accessibilityLabel="View lease PDF">
            <MaterialCommunityIcons name="file-pdf-box" size={18} color={textColor} />
            <ThemedText style={[styles.secondaryActionText, { color: textColor }]}>PDF</ThemedText>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={[styles.moreAction, { borderColor }]}
          onPress={() => openMore(lease)}
          accessibilityRole="button"
          accessibilityLabel="More lease options">
          <MaterialCommunityIcons name="dots-horizontal" size={20} color={textColor} />
        </TouchableOpacity>
      </View>
    );
  };

  const showNextStep = (key: LeaseStageKey) =>
    key === 'not_sent' || key === 'with_tenant' || key === 'tenant_signed' || key === 'rejected';

  const renderLeaseCard = (r: (typeof rows)[number]) => {
    const { lease, stage } = r;
    return (
      <TouchableOpacity
        key={lease.id}
        activeOpacity={0.85}
        onPress={() => router.push(`/lease-detail?id=${lease.id}`)}
        style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}
        accessibilityRole="button"
        accessibilityLabel={`Lease for ${r.name || 'unknown tenant'}, ${r.address}, ${stage.badge}`}>
        {/* Who + status */}
        <View style={styles.cardTop}>
          <View style={{ flex: 1 }}>
            <ThemedText style={[styles.name, { color: textColor }]} numberOfLines={1}>
              {r.name || 'Tenant not set'}
            </ThemedText>
            <View style={styles.addressRow}>
              <MaterialCommunityIcons name="map-marker-outline" size={14} color={secondaryTextColor} />
              <ThemedText style={[styles.address, { color: secondaryTextColor }]} numberOfLines={1}>
                {r.address}
              </ThemedText>
            </View>
          </View>
          <View style={[styles.badge, { backgroundColor: `${stage.color}1A` }]}>
            <View style={[styles.badgeDot, { backgroundColor: stage.color }]} />
            <ThemedText style={[styles.badgeText, { color: stage.color }]} numberOfLines={1}>
              {stage.badge}
            </ThemedText>
          </View>
        </View>

        {/* Key facts */}
        <View style={[styles.facts, { borderColor }]}>
          <View style={styles.fact}>
            <ThemedText style={[styles.factLabel, { color: secondaryTextColor }]}>Rent</ThemedText>
            <ThemedText style={[styles.factValue, { color: textColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {r.rent != null ? `${formatMoney(r.rent)}/mo` : '—'}
            </ThemedText>
          </View>
          <View style={[styles.factDivider, { backgroundColor: borderColor }]} />
          <View style={styles.fact}>
            <ThemedText style={[styles.factLabel, { color: secondaryTextColor }]}>Starts</ThemedText>
            <ThemedText style={[styles.factValue, { color: textColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {shortDate(lease.effective_date)}
            </ThemedText>
          </View>
          <View style={[styles.factDivider, { backgroundColor: borderColor }]} />
          <View style={styles.fact}>
            <ThemedText style={[styles.factLabel, { color: secondaryTextColor }]}>Ends</ThemedText>
            <ThemedText style={[styles.factValue, { color: textColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {lease.expiry_date ? shortDate(lease.expiry_date) : 'Month-to-month'}
            </ThemedText>
          </View>
        </View>

        {/* What happens next */}
        {(showNextStep(stage.key) || r.needsConvert) && (
          <View style={[styles.nextStep, { backgroundColor: `${stage.color}12` }]}>
            <MaterialCommunityIcons name={stage.icon as any} size={16} color={stage.color} />
            <ThemedText style={[styles.nextStepText, { color: textColor }]}>
              {r.needsConvert && !showNextStep(stage.key)
                ? `Signed. Add ${r.name || 'the applicant'} as a tenant to finish.`
                : stage.next}
            </ThemedText>
          </View>
        )}

        {renderPrimaryAction(r)}
      </TouchableOpacity>
    );
  };

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 8, borderBottomColor: borderColor }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.headerButton}
          accessibilityRole="button"
          accessibilityLabel="Go back">
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <View style={{ flex: 1, alignItems: 'center' }}>
          <ThemedText style={[styles.headerTitle, { color: textColor }]} numberOfLines={1}>
            {property ? 'Leases' : 'All Leases'}
          </ThemedText>
          {!!property && (
            <ThemedText style={[styles.headerSubtitle, { color: secondaryTextColor }]} numberOfLines={1}>
              {property.address1}
            </ThemedText>
          )}
        </View>
        <View style={styles.headerButton} />
      </View>

      {isLoading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={primaryColor} />
          <ThemedText style={{ color: secondaryTextColor, marginTop: 12 }}>Loading leases…</ThemedText>
        </View>
      ) : leases.length === 0 ? (
        <View style={styles.centered}>
          <View style={[styles.emptyIcon, { backgroundColor: chipBg }]}>
            <MaterialCommunityIcons name="file-document-outline" size={36} color={secondaryTextColor} />
          </View>
          <ThemedText style={[styles.emptyTitle, { color: textColor }]}>No leases yet</ThemedText>
          <ThemedText style={[styles.emptyText, { color: secondaryTextColor }]}>
            {params.propertyId
              ? 'Use Generate Lease or Upload Lease on the property page to add one.'
              : 'Create a lease from an approved application, or start one here.'}
          </ThemedText>
          {!params.propertyId && (
            <TouchableOpacity
              style={[styles.emptyButton, { backgroundColor: primaryColor }]}
              onPress={() => router.push('/lease-wizard' as any)}
              accessibilityRole="button">
              <MaterialCommunityIcons name="plus" size={20} color={onPrimaryColor} />
              <ThemedText style={[styles.emptyButtonText, { color: onPrimaryColor }]}>Create Lease</ThemedText>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 96 }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => {
                setIsRefreshing(true);
                loadLeases();
              }}
              tintColor={primaryColor}
            />
          }>
          {/* Search */}
          <View style={[styles.search, { backgroundColor: inputBg, borderColor }]}>
            <MaterialCommunityIcons name="magnify" size={20} color={secondaryTextColor} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search tenant or address"
              placeholderTextColor={secondaryTextColor}
              style={[styles.searchInput, { color: textColor }]}
              returnKeyType="search"
              autoCorrect={false}
              accessibilityLabel="Search leases"
            />
            {!!query && (
              <TouchableOpacity onPress={() => setQuery('')} accessibilityLabel="Clear search" hitSlop={10}>
                <MaterialCommunityIcons name="close-circle" size={18} color={secondaryTextColor} />
              </TouchableOpacity>
            )}
          </View>

          {/* Filters */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
            {FILTERS.map((f) => {
              const active = filter === f.key;
              const count = counts[f.key];
              if (f.key !== 'all' && count === 0 && !active) return null;
              return (
                <TouchableOpacity
                  key={f.key}
                  onPress={() => setFilter(f.key)}
                  style={[
                    styles.filterChip,
                    { backgroundColor: active ? primaryColor : cardBgColor, borderColor: active ? primaryColor : borderColor },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}>
                  <ThemedText style={[styles.filterText, { color: active ? onPrimaryColor : textColor }]}>
                    {f.label}
                  </ThemedText>
                  <View
                    style={[
                      styles.filterCount,
                      {
                        backgroundColor: active
                          ? `${onPrimaryColor}33`
                          : f.key === 'action'
                          ? '#D9770622'
                          : chipBg,
                      },
                    ]}>
                    <ThemedText
                      style={[
                        styles.filterCountText,
                        { color: active ? onPrimaryColor : f.key === 'action' ? '#D97706' : secondaryTextColor },
                      ]}>
                      {count}
                    </ThemedText>
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {visibleRows.length === 0 ? (
            <View style={styles.noResults}>
              <ThemedText style={{ color: secondaryTextColor, textAlign: 'center' }}>
                {query ? `No leases match “${query}”.` : 'No leases in this group.'}
              </ThemedText>
            </View>
          ) : groupForManager ? (
            groupByProperty(visibleRows, (r) => r.lease.property_id, labelOf).map((group, index) => {
              const landlordName = group.propertyId ? managedInfo[group.propertyId]?.landlordName : null;
              return (
                <View key={group.propertyId ?? 'other'}>
                  <PropertyGroupHeader
                    title={group.label}
                    subtitle={landlordName ? `Landlord: ${landlordName}` : null}
                    count={group.items.length}
                    countNoun={group.items.length === 1 ? 'lease' : 'leases'}
                    first={index === 0}
                    isOther={!group.propertyId}
                  />
                  {group.items.map(renderLeaseCard)}
                </View>
              );
            })
          ) : (
            visibleRows.map(renderLeaseCard)
          )}
        </ScrollView>
      )}

      {/* New lease — hidden when viewing one property (use the property page instead) */}
      {!params.propertyId && leases.length > 0 && (
        <TouchableOpacity
          style={[styles.fab, { backgroundColor: primaryColor, bottom: insets.bottom + 20 }]}
          onPress={() => router.push('/lease-wizard' as any)}
          accessibilityRole="button"
          accessibilityLabel="Create lease">
          <MaterialCommunityIcons name="plus" size={28} color={onPrimaryColor} />
        </TouchableOpacity>
      )}

      <LeaseManageDialog
        visible={manageDialog.visible}
        action={manageDialog.action}
        leaseStatus={manageDialog.lease?.status ?? ''}
        entityName={
          manageDialog.lease
            ? names[manageDialog.lease.id] || getPropertyById(manageDialog.lease.property_id)?.address1
            : undefined
        }
        isLoading={manageDialog.isLoading}
        onCancel={() => setManageDialog((d) => ({ ...d, visible: false }))}
        onConfirm={handleConfirmManage}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 18, fontWeight: '700' },
  headerSubtitle: { fontSize: 13, marginTop: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  emptyIcon: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  emptyTitle: { fontSize: 20, fontWeight: '700', marginBottom: 6 },
  emptyText: { fontSize: 15, lineHeight: 22, textAlign: 'center' },
  emptyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 24,
    borderRadius: 12,
    marginTop: 20,
  },
  emptyButtonText: { fontSize: 16, fontWeight: '600' },
  scrollContent: { padding: 16, gap: 12 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 10 },
  filters: { gap: 8, paddingVertical: 2 },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    borderWidth: 1,
  },
  filterText: { fontSize: 14, fontWeight: '600' },
  filterCount: { minWidth: 22, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  filterCountText: { fontSize: 12, fontWeight: '700' },
  noResults: { paddingVertical: 40 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  name: { fontSize: 17, fontWeight: '700' },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 },
  address: { fontSize: 14, flex: 1 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 999,
    maxWidth: 170,
  },
  badgeDot: { width: 7, height: 7, borderRadius: 4 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  facts: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
  },
  fact: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: 6 },
  factDivider: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch' },
  factLabel: { fontSize: 12, fontWeight: '500' },
  factValue: { fontSize: 14, fontWeight: '600' },
  nextStep: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 10, borderRadius: 10 },
  nextStepText: { flex: 1, fontSize: 13, lineHeight: 19 },
  actionsRow: { flexDirection: 'row', gap: 8 },
  primaryAction: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  primaryActionText: { fontSize: 15, fontWeight: '700' },
  secondaryAction: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  secondaryActionText: { fontSize: 15, fontWeight: '600' },
  moreAction: { width: 44, height: 44, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  fab: {
    position: 'absolute',
    right: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
  },
});
