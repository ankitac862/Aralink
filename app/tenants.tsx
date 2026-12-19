import React, { useMemo, useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';

import { PropertyGroupHeader } from '@/components/property-group-header';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useManagedProperties } from '@/hooks/use-managed-properties';
import { isOpenEndedDate, toValidDate } from '@/lib/dateUtils';
import { groupByProperty } from '@/lib/groupByProperty';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/store/authStore';
import { useTenantStore } from '@/store/tenantStore';
import { usePropertyStore, Property } from '@/store/propertyStore';

type StatusKind = 'active' | 'moving_in' | 'ending' | 'ended';
type Segment = 'all' | 'current' | 'moving_in' | 'ended';

interface DisplayTenant {
  id: string;
  propertyId: string;
  name: string;
  initials: string;
  email: string;
  photo?: string;
  location: string;
  rentLabel?: string;
  termLabel?: string;
  status: StatusKind;
  statusLabel: string;
}

type Palette = {
  bgColor: string;
  cardBgColor: string;
  borderColor: string;
  textColor: string;
  secondaryTextColor: string;
  primaryColor: string;
  onPrimaryColor: string;
  subtleBg: string;
};

const shortDate = (value?: string | null) =>
  value ? toValidDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';

const startOfToday = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};

/** Unit label for display: hides the auto-created "Main Unit" and avoids "Unit Unit 5". */
const unitLabel = (name?: string | null) => {
  const n = (name || '').trim();
  if (!n || /^main unit$/i.test(n)) return '';
  return /^(unit|apt|apartment|suite)\b/i.test(n) ? n : `Unit ${n}`;
};

export default function TenantsScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();
  const { propertyId } = useLocalSearchParams<{ propertyId?: string }>();
  const { tenants, loadFromSupabase } = useTenantStore();
  const { properties, getPropertyById, getUnitById, loadFromSupabase: loadProperties } = usePropertyStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [segment, setSegment] = useState<Segment>('all');
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [selectedPropertyIds, setSelectedPropertyIds] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  // tenant_id → scheduled early-end date (lease still active)
  const [scheduledEnds, setScheduledEnds] = useState<Record<string, string>>({});
  // Property managers see the full list grouped by property; landlords keep the flat list.
  const groupForManager = user?.role === 'manager' && !propertyId;
  const { byId: managedInfo, labelOf } = useManagedProperties(groupForManager);

  const loadAll = React.useCallback(async () => {
    if (!user?.id) return;
    await Promise.all([loadFromSupabase(user.id), loadProperties(user.id)]);
    // Leases with a scheduled early end. Ignore errors (e.g. column not migrated yet).
    const { data, error } = await supabase
      .from('leases')
      .select('tenant_id, termination_date')
      .in('status', ['active', 'signed_pending_move_in'])
      .not('termination_date', 'is', null);
    if (!error && data) {
      const map: Record<string, string> = {};
      data.forEach((l: any) => {
        if (l.tenant_id && l.termination_date) map[l.tenant_id] = l.termination_date;
      });
      setScheduledEnds(map);
    }
  }, [user?.id, loadFromSupabase, loadProperties]);

  useFocusEffect(
    React.useCallback(() => {
      loadAll();
    }, [loadAll])
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadAll();
    setRefreshing(false);
  };

  const isDark = colorScheme === 'dark';
  const colors: Palette = {
    bgColor: isDark ? '#0B0B0C' : '#F2F2F4',
    cardBgColor: isDark ? '#1A1B1E' : '#FFFFFF',
    borderColor: isDark ? '#26282C' : '#E5E5E7',
    textColor: isDark ? '#FFFFFF' : '#111315',
    secondaryTextColor: isDark ? '#9BA1A6' : '#6E7377',
    primaryColor: isDark ? '#FFFFFF' : '#111315',
    onPrimaryColor: isDark ? '#0B0B0C' : '#FFFFFF',
    subtleBg: isDark ? '#26282C' : '#F2F2F4',
  };
  const { bgColor, cardBgColor, borderColor, textColor, secondaryTextColor, primaryColor, onPrimaryColor } = colors;

  // Properties that at least one tenant is linked to, for the filter list
  const propertiesWithTenants = properties.filter(p =>
    tenants.some(t => String(t.propertyId) === String(p.id))
  );

  // When opened from a property, only show tenants linked to that property
  const scopedTenants = propertyId
    ? tenants.filter(t => String(t.propertyId) === String(propertyId))
    : tenants;

  const displayTenants: DisplayTenant[] = useMemo(() => {
    const today = startOfToday();
    return scopedTenants.map(tenant => {
      const property = getPropertyById(tenant.propertyId);
      const unit = tenant.unitId ? getUnitById(tenant.unitId) : null;

      const parts: string[] = [];
      if (property) {
        parts.push(property.address1 || property.name || 'Property');
        if (property.propertyType === 'multi_unit' && unit) {
          const u = unitLabel(unit.name);
          if (u) parts.push(u);
        }
        if (tenant.subUnitName) parts.push(`Room ${tenant.subUnitName}`);
      }

      const fullName = `${tenant.firstName || ''} ${tenant.lastName || ''}`.trim() || tenant.email;
      const initials = fullName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map(p => p[0]?.toUpperCase())
        .join('') || '?';

      const scheduledEnd = scheduledEnds[tenant.id];
      let status: StatusKind = 'active';
      let statusLabel = 'Active';
      const ended =
        tenant.status === 'inactive' &&
        !!tenant.endDate &&
        !isOpenEndedDate(tenant.endDate) &&
        toValidDate(tenant.endDate) <= today;
      if (ended) {
        status = 'ended';
        statusLabel = 'Ended';
      } else if (tenant.status === 'inactive') {
        status = 'moving_in';
        const start = tenant.startDate ? toValidDate(tenant.startDate) : null;
        statusLabel = start && start > today ? `Moves in ${shortDate(tenant.startDate)}` : 'Moving in';
      } else if (scheduledEnd) {
        status = 'ending';
        statusLabel = `Ends ${shortDate(scheduledEnd)}`;
      }

      const rent = Number(tenant.rentAmount);
      const rentLabel = Number.isFinite(rent) && rent > 0
        ? `$${rent.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}/mo`
        : undefined;

      let termLabel: string | undefined;
      if (tenant.endDate && isOpenEndedDate(tenant.endDate)) termLabel = 'Month-to-month';
      else if (tenant.endDate) termLabel = `Lease to ${shortDate(tenant.endDate)}`;

      return {
        id: tenant.id,
        propertyId: tenant.propertyId,
        name: fullName,
        initials,
        email: tenant.email,
        photo: tenant.photo && /^https?:\/\//.test(tenant.photo) ? tenant.photo : undefined,
        location: parts.join(' · ') || 'No property',
        rentLabel,
        termLabel,
        status,
        statusLabel,
      };
    });
  }, [scopedTenants, getPropertyById, getUnitById, scheduledEnds]);

  const searchedTenants = displayTenants.filter((t) => {
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch = !q ||
      t.name.toLowerCase().includes(q) ||
      (t.email || '').toLowerCase().includes(q) ||
      t.location.toLowerCase().includes(q);
    const matchesAddressFilter = selectedPropertyIds.length === 0 ||
      selectedPropertyIds.includes(t.propertyId);
    return matchesSearch && matchesAddressFilter;
  });

  const inSegment = (t: DisplayTenant, s: Segment) =>
    s === 'all' ||
    (s === 'current' && (t.status === 'active' || t.status === 'ending')) ||
    (s === 'moving_in' && t.status === 'moving_in') ||
    (s === 'ended' && t.status === 'ended');

  const counts: Record<Segment, number> = {
    all: searchedTenants.length,
    current: searchedTenants.filter(t => inSegment(t, 'current')).length,
    moving_in: searchedTenants.filter(t => inSegment(t, 'moving_in')).length,
    ended: searchedTenants.filter(t => inSegment(t, 'ended')).length,
  };

  const filteredTenants = searchedTenants
    .filter(t => inSegment(t, segment))
    .sort((a, b) => a.name.localeCompare(b.name));

  const hasFilters = !!searchQuery.trim() || selectedPropertyIds.length > 0 || segment !== 'all';

  const statusDotColor = (s: StatusKind) =>
    s === 'active'
      ? (isDark ? '#34D399' : '#059669')
      : s === 'ending'
      ? (isDark ? '#F87171' : '#DC2626')
      : s === 'moving_in'
      ? (isDark ? '#FBBF24' : '#D97706')
      : secondaryTextColor;

  const segments: { key: Segment; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'current', label: 'Current' },
    { key: 'moving_in', label: 'Moving in' },
    // Only offer "Ended" when there's something to show.
    ...(counts.ended > 0 || segment === 'ended' ? [{ key: 'ended' as Segment, label: 'Ended' }] : []),
  ];

  const renderTenantCard = (tenant: DisplayTenant) => (
    <TouchableOpacity
      key={tenant.id}
      style={[styles.tenantCard, { backgroundColor: cardBgColor, borderColor }]}
      onPress={() => router.push(`/tenant-detail?id=${tenant.id}`)}
      accessibilityRole="button"
      accessibilityLabel={`${tenant.name}, ${tenant.statusLabel}, ${tenant.location}`}
    >
      <View style={styles.cardTop}>
        {tenant.photo ? (
          <Image source={{ uri: tenant.photo }} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, { backgroundColor: colors.subtleBg }]}>
            <ThemedText style={[styles.avatarText, { color: textColor }]}>{tenant.initials}</ThemedText>
          </View>
        )}
        <View style={styles.cardInfo}>
          <View style={styles.nameRow}>
            <ThemedText style={[styles.tenantName, { color: textColor }]} numberOfLines={1}>
              {tenant.name}
            </ThemedText>
            <View style={[styles.statusPill, { backgroundColor: colors.subtleBg }]}>
              <View style={[styles.statusDot, { backgroundColor: statusDotColor(tenant.status) }]} />
              <ThemedText style={[styles.statusText, { color: textColor }]} numberOfLines={1}>
                {tenant.statusLabel}
              </ThemedText>
            </View>
          </View>
          <ThemedText style={[styles.location, { color: secondaryTextColor }]} numberOfLines={1}>
            {tenant.location}
          </ThemedText>
        </View>
        <MaterialCommunityIcons name="chevron-right" size={20} color={secondaryTextColor} />
      </View>

      {(!!tenant.rentLabel || !!tenant.termLabel) && (
        <View style={[styles.cardBottom, { borderTopColor: borderColor }]}>
          {!!tenant.rentLabel && (
            <ThemedText style={[styles.metaStrong, { color: textColor }]}>{tenant.rentLabel}</ThemedText>
          )}
          {!!tenant.rentLabel && !!tenant.termLabel && (
            <View style={[styles.metaDivider, { backgroundColor: borderColor }]} />
          )}
          {!!tenant.termLabel && (
            <ThemedText style={[styles.meta, { color: secondaryTextColor }]} numberOfLines={1}>
              {tenant.termLabel}
            </ThemedText>
          )}
        </View>
      )}
    </TouchableOpacity>
  );

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Top App Bar */}
      <View style={[styles.topBar, { borderBottomColor: borderColor, paddingTop: insets.top }]}>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <ThemedText style={[styles.headerTitle, { color: textColor }]}>
            {propertyId ? 'Property Tenants' : 'Manage Tenants'}
          </ThemedText>
          <ThemedText style={[styles.headerSubtitle, { color: secondaryTextColor }]}>
            {displayTenants.length} {displayTenants.length === 1 ? 'tenant' : 'tenants'}
          </ThemedText>
        </View>
        <View style={styles.iconButton} />
      </View>

      {/* Search + filter */}
      <View style={styles.searchContainer}>
        <View style={[styles.searchBar, { backgroundColor: cardBgColor, borderColor }]}>
          <MaterialCommunityIcons name="magnify" size={20} color={secondaryTextColor} style={styles.searchIcon} />
          <TextInput
            style={[styles.searchInput, { color: textColor }]}
            placeholder="Search name, email or address"
            placeholderTextColor={secondaryTextColor}
            value={searchQuery}
            onChangeText={setSearchQuery}
            returnKeyType="search"
            autoCorrect={false}
            accessibilityLabel="Search tenants"
          />
          {!!searchQuery && (
            <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={10} accessibilityLabel="Clear search">
              <MaterialCommunityIcons name="close-circle" size={18} color={secondaryTextColor} />
            </TouchableOpacity>
          )}
        </View>
        {!propertyId && (
          <TouchableOpacity
            style={[
              styles.filterButton,
              { backgroundColor: cardBgColor, borderColor: selectedPropertyIds.length > 0 ? primaryColor : borderColor },
            ]}
            onPress={() => setShowFilterModal(true)}
            accessibilityRole="button"
            accessibilityLabel={
              selectedPropertyIds.length > 0
                ? `Filter by property, ${selectedPropertyIds.length} selected`
                : 'Filter by property'
            }
          >
            <MaterialCommunityIcons
              name="filter-variant"
              size={22}
              color={selectedPropertyIds.length > 0 ? primaryColor : secondaryTextColor}
            />
            {selectedPropertyIds.length > 0 && (
              <View style={[styles.filterBadge, { backgroundColor: primaryColor }]}>
                <ThemedText style={[styles.filterBadgeText, { color: onPrimaryColor }]}>
                  {selectedPropertyIds.length}
                </ThemedText>
              </View>
            )}
          </TouchableOpacity>
        )}
      </View>

      {/* Segments */}
      <View style={styles.segmentRow}>
        {segments.map(s => {
          const selected = segment === s.key;
          return (
            <TouchableOpacity
              key={s.key}
              style={[
                styles.segment,
                { backgroundColor: selected ? primaryColor : cardBgColor, borderColor: selected ? primaryColor : borderColor },
              ]}
              onPress={() => setSegment(s.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
            >
              <ThemedText style={[styles.segmentText, { color: selected ? onPrimaryColor : textColor }]}>
                {s.label}
              </ThemedText>
              <ThemedText style={[styles.segmentCount, { color: selected ? onPrimaryColor : secondaryTextColor }]}>
                {counts[s.key]}
              </ThemedText>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Active filters indicator */}
      {!propertyId && selectedPropertyIds.length > 0 && (
        <View style={styles.activeFiltersContainer}>
          <ThemedText style={[styles.activeFiltersText, { color: secondaryTextColor }]}>
            Filtered by {selectedPropertyIds.length} {selectedPropertyIds.length === 1 ? 'property' : 'properties'}
          </ThemedText>
          <TouchableOpacity onPress={() => setSelectedPropertyIds([])} hitSlop={8}>
            <ThemedText style={[styles.clearFiltersText, { color: primaryColor }]}>Clear</ThemedText>
          </TouchableOpacity>
        </View>
      )}

      {!propertyId && (
        <FilterModal
          visible={showFilterModal}
          properties={propertiesWithTenants}
          selectedIds={selectedPropertyIds}
          colors={colors}
          isDark={isDark}
          onApply={(ids) => {
            setSelectedPropertyIds(ids);
            setShowFilterModal(false);
          }}
          onClose={() => setShowFilterModal(false)}
        />
      )}

      {/* Tenants list */}
      <ScrollView
        style={styles.listContainer}
        contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
      >
        {filteredTenants.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={[styles.emptyIcon, { backgroundColor: cardBgColor, borderColor }]}>
              <MaterialCommunityIcons name="account-group-outline" size={32} color={secondaryTextColor} />
            </View>
            <ThemedText style={[styles.emptyTitle, { color: textColor }]}>
              {hasFilters ? 'No matching tenants' : 'No tenants yet'}
            </ThemedText>
            <ThemedText style={[styles.emptySubtitle, { color: secondaryTextColor }]}>
              {hasFilters
                ? 'Try a different search or filter.'
                : propertyId
                ? 'No tenants are assigned to this property yet.'
                : 'Add your first tenant to get started.'}
            </ThemedText>
            {!hasFilters && (
              <TouchableOpacity
                style={[styles.emptyButton, { backgroundColor: primaryColor }]}
                onPress={() => router.push('/add-tenant')}
                accessibilityRole="button"
              >
                <MaterialCommunityIcons name="plus" size={18} color={onPrimaryColor} />
                <ThemedText style={[styles.emptyButtonText, { color: onPrimaryColor }]}>Add tenant</ThemedText>
              </TouchableOpacity>
            )}
          </View>
        ) : groupForManager ? (
          groupByProperty(filteredTenants, (t) => t.propertyId, labelOf).map((group, index) => {
            const landlordName = group.propertyId ? managedInfo[group.propertyId]?.landlordName : null;
            return (
              <View key={group.propertyId ?? 'other'}>
                <PropertyGroupHeader
                  title={group.label}
                  subtitle={landlordName ? `Landlord: ${landlordName}` : null}
                  count={group.items.length}
                  countNoun={group.items.length === 1 ? 'tenant' : 'tenants'}
                  first={index === 0}
                  isOther={!group.propertyId}
                />
                {group.items.map(renderTenantCard)}
              </View>
            );
          })
        ) : (
          filteredTenants.map(renderTenantCard)
        )}
      </ScrollView>

      {/* Add tenant */}
      <TouchableOpacity
        style={[styles.fab, { backgroundColor: primaryColor, bottom: insets.bottom + 24 }]}
        onPress={() => router.push('/add-tenant')}
        accessibilityRole="button"
        accessibilityLabel="Add tenant"
      >
        <MaterialCommunityIcons name="plus" size={28} color={onPrimaryColor} />
      </TouchableOpacity>
    </ThemedView>
  );
}

/** Bottom sheet to filter tenants by property (module level so its state survives re-renders). */
function FilterModal({
  visible,
  properties,
  selectedIds,
  colors,
  isDark,
  onApply,
  onClose,
}: {
  visible: boolean;
  properties: Property[];
  selectedIds: string[];
  colors: Palette;
  isDark: boolean;
  onApply: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [tempSelectedIds, setTempSelectedIds] = useState<string[]>(selectedIds);

  React.useEffect(() => {
    if (visible) setTempSelectedIds(selectedIds);
  }, [visible, selectedIds]);

  const toggle = (id: string) =>
    setTempSelectedIds(prev => (prev.includes(id) ? prev.filter(pid => pid !== id) : [...prev, id]));

  const { cardBgColor, borderColor, textColor, secondaryTextColor, primaryColor, onPrimaryColor } = colors;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <Pressable style={styles.modalBackdrop} onPress={onClose} />
        <View style={[styles.modalContent, { backgroundColor: cardBgColor }]}>
          <View style={styles.modalHandleContainer}>
            <View style={[styles.modalHandle, { backgroundColor: isDark ? '#26282C' : '#E5E5E7' }]} />
          </View>

          <View style={[styles.modalHeader, { borderBottomColor: borderColor }]}>
            <ThemedText style={[styles.modalTitle, { color: textColor }]}>Filter by property</ThemedText>
            <TouchableOpacity
              style={[styles.closeButton, { backgroundColor: isDark ? '#26282C' : '#E8E8EA' }]}
              onPress={onClose}
              accessibilityLabel="Close"
            >
              <MaterialCommunityIcons name="close" size={18} color={textColor} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.modalList}>
            {properties.length === 0 && (
              <ThemedText style={[styles.modalEmpty, { color: secondaryTextColor }]}>
                No properties with tenants yet.
              </ThemedText>
            )}
            {properties.map((property) => {
              const selected = tempSelectedIds.includes(property.id);
              return (
                <TouchableOpacity
                  key={property.id}
                  style={styles.filterItem}
                  onPress={() => toggle(property.id)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected }}
                >
                  <View style={{ flex: 1 }}>
                    <ThemedText style={[styles.filterItemText, { color: textColor }]} numberOfLines={1}>
                      {property.address1 || property.name || 'Property'}
                    </ThemedText>
                    {!!property.city && (
                      <ThemedText style={[styles.filterItemSub, { color: secondaryTextColor }]} numberOfLines={1}>
                        {property.city}
                      </ThemedText>
                    )}
                  </View>
                  <View
                    style={[
                      styles.checkbox,
                      { borderColor: selected ? primaryColor : borderColor, backgroundColor: selected ? primaryColor : 'transparent' },
                    ]}
                  >
                    {selected && <MaterialCommunityIcons name="check" size={14} color={onPrimaryColor} />}
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          <View style={[styles.modalFooter, { borderTopColor: borderColor }]}>
            <TouchableOpacity
              style={[styles.footerButton, styles.resetButton, { borderColor }]}
              onPress={() => setTempSelectedIds([])}
            >
              <ThemedText style={[styles.resetButtonText, { color: textColor }]}>Reset</ThemedText>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.footerButton, { backgroundColor: primaryColor }]}
              onPress={() => onApply(tempSelectedIds)}
            >
              <ThemedText style={[styles.applyButtonText, { color: onPrimaryColor }]}>Apply</ThemedText>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderBottomWidth: 1,
  },
  iconButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  headerCenter: { flex: 1, alignItems: 'center' },
  headerTitle: { fontSize: 18, fontWeight: '700' },
  headerSubtitle: { fontSize: 13, marginTop: 1 },
  searchContainer: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10 },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 46,
    gap: 8,
  },
  searchIcon: {},
  searchInput: { flex: 1, fontSize: 15 },
  filterButton: {
    width: 46,
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterBadgeText: { fontSize: 10, fontWeight: '700' },
  segmentRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 12 },
  segment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    borderWidth: 1,
  },
  segmentText: { fontSize: 14, fontWeight: '600' },
  segmentCount: { fontSize: 13, fontWeight: '500' },
  activeFiltersContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  activeFiltersText: { fontSize: 13 },
  clearFiltersText: { fontSize: 13, fontWeight: '600' },
  listContainer: { flex: 1, paddingHorizontal: 16 },
  tenantCard: { borderRadius: 14, borderWidth: 1, marginBottom: 10, overflow: 'hidden' },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 15, fontWeight: '700' },
  cardInfo: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tenantName: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    flexShrink: 0,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 12, fontWeight: '500' },
  location: { fontSize: 14, marginTop: 3 },
  cardBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  metaStrong: { fontSize: 14, fontWeight: '600' },
  metaDivider: { width: 1, height: 14 },
  meta: { fontSize: 14, flexShrink: 1 },
  emptyState: { alignItems: 'center', paddingTop: 72, paddingHorizontal: 24, gap: 10 },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 17, fontWeight: '600' },
  emptySubtitle: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  emptyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
    marginTop: 8,
  },
  emptyButtonText: { fontSize: 15, fontWeight: '600' },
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
    shadowOpacity: 0.2,
    shadowRadius: 4,
  },
  modalOverlay: { flex: 1, justifyContent: 'flex-end' },
  modalBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0, 0, 0, 0.5)' },
  modalContent: { borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '70%' },
  modalHandleContainer: { paddingVertical: 10, alignItems: 'center' },
  modalHandle: { width: 40, height: 5, borderRadius: 3 },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 16,
    paddingTop: 8,
    borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 18, fontWeight: '700' },
  closeButton: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  modalList: { paddingHorizontal: 16, paddingVertical: 8 },
  modalEmpty: { fontSize: 14, paddingVertical: 16, textAlign: 'center' },
  filterItem: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 8 },
  filterItemText: { fontSize: 15, fontWeight: '500' },
  filterItemSub: { fontSize: 13, marginTop: 2 },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalFooter: { flexDirection: 'row', gap: 12, padding: 16, borderTopWidth: 1 },
  footerButton: { flex: 1, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  resetButton: { borderWidth: 1 },
  resetButtonText: { fontSize: 15, fontWeight: '700' },
  applyButtonText: { fontSize: 15, fontWeight: '700' },
});
