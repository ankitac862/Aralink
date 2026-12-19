/**
 * Section header for the property-manager layout of Tenants, Leases, Maintenance and
 * Accounting: the property, who it's managed for, and how many rows are in the section.
 * Landlord screens don't use it.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useAppTheme } from '@/hooks/use-app-theme';

interface Props {
  title: string;
  /** e.g. "Landlord: Jane Smith". */
  subtitle?: string | null;
  count: number;
  /** Read out with the count, e.g. count 3 + "tenants" → "3 tenants". */
  countNoun: string;
  /** No top margin (first section). */
  first?: boolean;
  /** The "Other" section (rows without a property). */
  isOther?: boolean;
  /** Margin overrides, e.g. inside a list that already spaces its rows. */
  style?: StyleProp<ViewStyle>;
}

export function PropertyGroupHeader({ title, subtitle, count, countNoun, first, isOther, style }: Props) {
  const t = useAppTheme();
  return (
    <View
      style={[styles.row, { borderBottomColor: t.border }, first && styles.first, style]}
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${title}${subtitle ? `, ${subtitle}` : ''}, ${count} ${countNoun}`}
    >
      <View style={[styles.icon, { backgroundColor: t.chip }]}>
        <MaterialCommunityIcons
          name={isOther ? 'folder-outline' : 'home-city-outline'}
          size={18}
          color={t.text}
        />
      </View>
      <View style={styles.text}>
        <ThemedText style={[styles.title, { color: t.text }]} numberOfLines={1}>
          {title}
        </ThemedText>
        {subtitle ? (
          <ThemedText style={[styles.subtitle, { color: t.textSecondary }]} numberOfLines={1}>
            {subtitle}
          </ThemedText>
        ) : null}
      </View>
      <View style={[styles.count, { backgroundColor: t.chip }]}>
        <ThemedText style={[styles.countText, { color: t.text }]}>{count}</ThemedText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 44,
    paddingVertical: 10,
    marginTop: 20,
    marginBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  first: { marginTop: 4 },
  icon: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0 },
  title: { fontSize: 16, fontWeight: '700', lineHeight: 21 },
  subtitle: { fontSize: 13, lineHeight: 18, marginTop: 1 },
  count: { minWidth: 28, height: 24, paddingHorizontal: 8, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  countText: { fontSize: 13, fontWeight: '600', lineHeight: 17 },
});
