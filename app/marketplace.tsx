import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { fetchVendors } from '@/services/vendorService';
import type { Vendor } from '@/constants/vendors';
import { useAppTheme } from '@/hooks/use-app-theme';

type Theme = ReturnType<typeof useAppTheme>;

const CATEGORY_ICONS: Record<string, string> = {
  Plumbing: 'water-pump',
  Electrical: 'flash',
  HVAC: 'air-conditioner',
  Cleaning: 'broom',
  'Appliance Repair': 'fridge',
  Painting: 'brush',
  Carpentry: 'hammer',
  Landscaping: 'tree',
  'Pest Control': 'bug',
  'General Repair': 'wrench',
};

const iconFor = (category: string) => (CATEGORY_ICONS[category] || 'wrench') as any;

// ── Contact actions ──────────────────────────────────────────────────────────
async function openLink(url: string, what: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(`Can't open ${what}`, 'No app on this phone can open it.');
  }
}

const callVendor = (phone: string) => openLink(`tel:${phone.replace(/[^\d+]/g, '')}`, 'the phone app');
const emailVendor = (email: string) => openLink(`mailto:${email}`, 'email');
const openWebsite = (site: string) => openLink(/^https?:\/\//i.test(site) ? site : `https://${site}`, 'the website');
const openMap = (address: string, city: string) => {
  const q = encodeURIComponent([address, city].filter(Boolean).join(', '));
  return openLink(Platform.OS === 'ios' ? `http://maps.apple.com/?q=${q}` : `geo:0,0?q=${q}`, 'maps');
};

// ── Vendor card ──────────────────────────────────────────────────────────────
function ActionButton({
  icon,
  label,
  onPress,
  primary,
  t,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  primary?: boolean;
  t: Theme;
}) {
  const fg = primary ? t.onAccent : t.text;
  return (
    <TouchableOpacity
      style={[
        styles.action,
        primary ? { backgroundColor: t.accent, borderColor: t.accent } : { backgroundColor: t.subtle, borderColor: t.border },
      ]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}>
      <MaterialCommunityIcons name={icon as any} size={17} color={fg} />
      <Text style={[styles.actionText, { color: fg }]}>{label}</Text>
    </TouchableOpacity>
  );
}

function VendorCard({ vendor, t }: { vendor: Vendor; t: Theme }) {
  const hasPhone = !!vendor.phone.trim();
  const hasEmail = !!vendor.email.trim();
  const hasSite = !!vendor.website?.trim();

  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.border }]}>
      <View style={styles.cardHeader}>
        <View style={[styles.iconCircle, { backgroundColor: t.chip }]}>
          <MaterialCommunityIcons name={iconFor(vendor.category)} size={22} color={t.text} />
        </View>
        <View style={styles.cardTitleBlock}>
          <View style={styles.nameRow}>
            <Text style={[styles.vendorName, { color: t.text }]} numberOfLines={1}>
              {vendor.name}
            </Text>
            {vendor.isSponsored && (
              <View style={[styles.sponsored, { borderColor: t.border }]}>
                <MaterialCommunityIcons name="star-outline" size={11} color={t.textSecondary} />
                <Text style={[styles.sponsoredText, { color: t.textSecondary }]}>Sponsored</Text>
              </View>
            )}
          </View>
          <Text style={[styles.metaText, { color: t.textSecondary }]} numberOfLines={1}>
            {vendor.category} · {vendor.city}
          </Text>
        </View>
      </View>

      {!!vendor.address.trim() && (
        <TouchableOpacity
          style={[styles.addressRow, { backgroundColor: t.subtle }]}
          onPress={() => openMap(vendor.address, vendor.city)}
          accessibilityRole="link"
          accessibilityLabel={`Open ${vendor.address} in maps`}>
          <MaterialCommunityIcons name="map-marker-outline" size={16} color={t.textSecondary} />
          <Text style={[styles.addressText, { color: t.text }]} numberOfLines={2}>
            {vendor.address}
          </Text>
          <MaterialCommunityIcons name="chevron-right" size={18} color={t.textSecondary} />
        </TouchableOpacity>
      )}

      {(hasPhone || hasEmail || hasSite) && (
        <View style={styles.actions}>
          {hasPhone && <ActionButton icon="phone-outline" label="Call" primary onPress={() => callVendor(vendor.phone)} t={t} />}
          {hasEmail && <ActionButton icon="email-outline" label="Email" onPress={() => emailVendor(vendor.email)} t={t} />}
          {hasSite && <ActionButton icon="web" label="Website" onPress={() => openWebsite(vendor.website!)} t={t} />}
        </View>
      )}
    </View>
  );
}

// ── Picker (bottom sheet) for city and category ─────────────────────────────
interface SheetOption {
  value: string | null;
  label: string;
  icon: string;
}

function PickerSheet({
  visible,
  title,
  options,
  value,
  onSelect,
  onClose,
  t,
}: {
  visible: boolean;
  title: string;
  options: SheetOption[];
  value: string | null;
  onSelect: (value: string | null) => void;
  onClose: () => void;
  t: Theme;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.sheetOverlay}>
        <Pressable style={styles.sheetBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 12 }]}>
          <View style={styles.handleWrap}>
            <View style={[styles.handle, { backgroundColor: t.border }]} />
          </View>
          <Text style={[styles.sheetTitle, { color: t.text }]}>{title}</Text>
          <ScrollView>
            {options.map((opt) => {
              const active = value === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value ?? '__all'}
                  style={[styles.sheetRow, { borderBottomColor: t.border }]}
                  onPress={() => { onSelect(opt.value); onClose(); }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}>
                  <MaterialCommunityIcons name={opt.icon as any} size={20} color={t.textSecondary} />
                  <Text style={[styles.sheetRowText, { color: t.text }, active && { fontWeight: '700' }]}>
                    {opt.label}
                  </Text>
                  {active && <MaterialCommunityIcons name="check" size={20} color={t.accent} />}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function FilterButton({
  icon,
  label,
  active,
  onPress,
  a11yLabel,
  t,
}: {
  icon: string;
  label: string;
  active: boolean;
  onPress: () => void;
  a11yLabel: string;
  t: Theme;
}) {
  const fg = active ? t.onAccent : t.text;
  return (
    <TouchableOpacity
      style={[
        styles.filterBtn,
        active ? { backgroundColor: t.accent, borderColor: t.accent } : { backgroundColor: t.subtle, borderColor: t.border },
      ]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}>
      <MaterialCommunityIcons name={icon as any} size={17} color={fg} />
      <Text style={[styles.filterBtnText, { color: fg }]} numberOfLines={1}>
        {label}
      </Text>
      <MaterialCommunityIcons name="chevron-down" size={18} color={active ? t.onAccent : t.textSecondary} />
    </TouchableOpacity>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────
export default function MarketplaceScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useAppTheme();

  const [allVendors, setAllVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [search, setSearch] = useState('');
  const [filterCity, setFilterCity] = useState<string | null>(null);
  const [filterCategory, setFilterCategory] = useState<string | null>(null);
  const [openSheet, setOpenSheet] = useState<'city' | 'category' | null>(null);

  const load = useCallback(async () => {
    const data = await fetchVendors();
    setAllVendors(data);
  }, []);

  useEffect(() => {
    load().finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  const availableCities = useMemo(() => [...new Set(allVendors.map((v) => v.city))].sort(), [allVendors]);

  const availableCategories = useMemo(() => {
    const base = filterCity ? allVendors.filter((v) => v.city === filterCity) : allVendors;
    return [...new Set(base.map((v) => v.category))].sort();
  }, [allVendors, filterCity]);

  const selectCity = (city: string | null) => {
    setFilterCity(city);
    // Keep the category if that city has it.
    if (filterCategory && city && !allVendors.some((v) => v.city === city && v.category === filterCategory)) {
      setFilterCategory(null);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allVendors.filter((v) => {
      if (filterCity && v.city !== filterCity) return false;
      if (filterCategory && v.category !== filterCategory) return false;
      if (!q) return true;
      return [v.name, v.category, v.city, v.address].some((s) => s.toLowerCase().includes(q));
    });
  }, [allVendors, filterCity, filterCategory, search]);

  const hasFilters = !!(filterCity || filterCategory || search.trim());
  const clearFilters = () => {
    setFilterCity(null);
    setFilterCategory(null);
    setSearch('');
  };

  const cityOptions: SheetOption[] = [
    { value: null, label: 'All cities', icon: 'earth' },
    ...availableCities.map((c) => ({ value: c, label: c, icon: 'map-marker-outline' })),
  ];
  const categoryOptions: SheetOption[] = [
    { value: null, label: 'All categories', icon: 'view-grid-outline' },
    ...availableCategories.map((c) => ({ value: c, label: c, icon: iconFor(c) as string })),
  ];

  // Stays put above the list: search, then city and category side by side.
  const filterBar = (
    <View style={[styles.filterBar, { backgroundColor: t.card, borderBottomColor: t.border }]}>
      <View style={[styles.search, { backgroundColor: t.subtle, borderColor: t.border }]}>
        <MaterialCommunityIcons name="magnify" size={20} color={t.textSecondary} />
        <TextInput
          style={[styles.searchInput, { color: t.text }]}
          placeholder="Search vendors"
          placeholderTextColor={t.textSecondary}
          value={search}
          onChangeText={setSearch}
          returnKeyType="search"
          autoCorrect={false}
          accessibilityLabel="Search vendors"
        />
        {!!search && (
          <TouchableOpacity
            onPress={() => setSearch('')}
            style={styles.searchClear}
            accessibilityRole="button"
            accessibilityLabel="Clear search">
            <MaterialCommunityIcons name="close-circle" size={18} color={t.textSecondary} />
          </TouchableOpacity>
        )}
      </View>
      <View style={styles.filterRow}>
        <FilterButton
          icon="map-marker-outline"
          label={filterCity ?? 'All cities'}
          active={!!filterCity}
          onPress={() => setOpenSheet('city')}
          a11yLabel={`City: ${filterCity ?? 'All cities'}`}
          t={t}
        />
        <FilterButton
          icon={filterCategory ? iconFor(filterCategory) : 'view-grid-outline'}
          label={filterCategory ?? 'All categories'}
          active={!!filterCategory}
          onPress={() => setOpenSheet('category')}
          a11yLabel={`Category: ${filterCategory ?? 'All categories'}`}
          t={t}
        />
      </View>
    </View>
  );

  const listHeader = (
    <View style={styles.resultsRow}>
      <Text style={[styles.resultsLabel, { color: t.textSecondary }]}>
        {filtered.length} vendor{filtered.length !== 1 ? 's' : ''}
      </Text>
      {hasFilters && (
        <TouchableOpacity onPress={clearFilters} hitSlop={12} accessibilityRole="button">
          <Text style={[styles.clearText, { color: t.text }]}>Clear filters</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      {/* App bar */}
      <View style={[styles.appBar, { paddingTop: insets.top + 4, backgroundColor: t.card }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Back">
          <MaterialCommunityIcons name="arrow-left" size={22} color={t.text} />
        </TouchableOpacity>
        <View style={styles.titleBlock}>
          <Text style={[styles.appBarTitle, { color: t.text }]}>Marketplace</Text>
          <Text style={[styles.appBarSub, { color: t.textSecondary }]}>Local vendors for your properties</Text>
        </View>
        <View style={styles.iconBtn} />
      </View>

      {filterBar}

      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={t.text} />
          <Text style={[styles.loadingText, { color: t.textSecondary }]}>Loading vendors…</Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <VendorCard vendor={item} t={t} />}
          ListHeaderComponent={listHeader}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
          ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.text} />}
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <View style={[styles.emptyIcon, { backgroundColor: t.chip }]}>
                <MaterialCommunityIcons name="store-search-outline" size={30} color={t.textSecondary} />
              </View>
              <Text style={[styles.emptyTitle, { color: t.text }]}>
                {allVendors.length ? 'No vendors found' : 'No vendors yet'}
              </Text>
              <Text style={[styles.emptyText, { color: t.textSecondary }]}>
                {allVendors.length
                  ? 'Try another city, category or search.'
                  : 'Pull down to refresh, or check back soon.'}
              </Text>
              {hasFilters && (
                <TouchableOpacity
                  style={[styles.emptyBtn, { borderColor: t.border, backgroundColor: t.card }]}
                  onPress={clearFilters}
                  accessibilityRole="button">
                  <Text style={[styles.emptyBtnText, { color: t.text }]}>Clear filters</Text>
                </TouchableOpacity>
              )}
            </View>
          }
        />
      )}

      <PickerSheet
        visible={openSheet === 'city'}
        title="City"
        options={cityOptions}
        value={filterCity}
        onSelect={selectCity}
        onClose={() => setOpenSheet(null)}
        t={t}
      />
      <PickerSheet
        visible={openSheet === 'category'}
        title="Category"
        options={categoryOptions}
        value={filterCategory}
        onSelect={setFilterCategory}
        onClose={() => setOpenSheet(null)}
        t={t}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },

  // App bar
  appBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingBottom: 4,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  titleBlock: { flex: 1, alignItems: 'center' },
  appBarTitle: { fontSize: 18, fontWeight: '700' },
  appBarSub: { fontSize: 12, marginTop: 1 },

  list: { padding: 16 },

  // Filter bar (pinned)
  filterBar: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 12,
    height: 44,
  },
  searchInput: { flex: 1, fontSize: 16, height: '100%' },
  searchClear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  filterRow: { flexDirection: 'row', gap: 10 },
  filterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 44,
  },
  filterBtnText: { flex: 1, fontSize: 14, fontWeight: '600' },
  resultsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  resultsLabel: { fontSize: 13, fontWeight: '600' },
  clearText: { fontSize: 13, fontWeight: '600', textDecorationLine: 'underline' },

  // Loading / empty
  loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { fontSize: 14 },
  emptyState: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 8 },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
  emptyText: { fontSize: 14, textAlign: 'center' },
  emptyBtn: {
    marginTop: 10,
    height: 44,
    paddingHorizontal: 20,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBtnText: { fontSize: 14, fontWeight: '600' },

  // Card
  card: { borderRadius: 16, padding: 14, borderWidth: 1, gap: 12 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconCircle: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  cardTitleBlock: { flex: 1, gap: 3 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  vendorName: { fontSize: 16, fontWeight: '700', flexShrink: 1 },
  metaText: { fontSize: 13 },
  sponsored: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  sponsoredText: { fontSize: 10, fontWeight: '700', letterSpacing: 0.3, textTransform: 'uppercase' },
  addressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 44,
    paddingVertical: 8,
  },
  addressText: { flex: 1, fontSize: 13 },
  actions: { flexDirection: 'row', gap: 8 },
  action: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
  },
  actionText: { fontSize: 14, fontWeight: '600' },

  // City sheet
  sheetOverlay: { flex: 1, justifyContent: 'flex-end' },
  sheetBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '70%' },
  handleWrap: { alignItems: 'center', paddingVertical: 10 },
  handle: { width: 40, height: 5, borderRadius: 3 },
  sheetTitle: { fontSize: 18, fontWeight: '700', paddingHorizontal: 20, paddingBottom: 8 },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 20,
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetRowText: { flex: 1, fontSize: 16 },
});
