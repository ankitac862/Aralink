/**
 * Tenant home: the "needs attention" strip for rent (coming up, due today, overdue, or
 * reported and awaiting approval). Renders nothing when rent is paid or there's no active
 * lease. Tapping opens Pay rent. It can't be hidden; paying clears it.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import type { RentDue } from '@/lib/rentStatus';

type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

const money = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

const shortDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export function RentDueBanner({ status, onPress }: { status: RentDue | null; onPress: () => void }) {
  const isDark = useColorScheme() === 'dark';
  if (!status || !status.dueDate || status.state === 'none' || status.state === 'paid') return null;

  const overdue = status.state === 'overdue';
  const bg = overdue ? (isDark ? '#3B1215' : '#FEF2F2') : isDark ? '#1A1B1E' : '#FFFFFF';
  const border = overdue ? (isDark ? '#7F1D1D' : '#FECACA') : isDark ? '#26282C' : '#E5E5E7';
  const text = overdue ? (isDark ? '#FECACA' : '#991B1B') : isDark ? '#FFFFFF' : '#111315';
  const sub = overdue ? text : isDark ? '#9BA1A6' : '#5F6468';
  const iconBg = overdue ? (isDark ? 'rgba(248,113,113,0.15)' : 'rgba(220,38,38,0.1)') : isDark ? '#222428' : '#F2F2F4';

  const due = shortDate(status.dueDate);
  let icon: IconName;
  let title: string;
  let detail: string;
  switch (status.state) {
    case 'reported':
      icon = 'progress-clock';
      title = 'Payment reported';
      detail = "Awaiting your landlord's approval";
      break;
    case 'upcoming':
      icon = 'calendar-clock';
      title = `Rent due ${due}`;
      detail = `${money(status.left)} · in ${status.daysUntil} ${status.daysUntil === 1 ? 'day' : 'days'}`;
      break;
    case 'due_today':
      icon = 'calendar-alert';
      title = 'Rent due today';
      detail = `${money(status.left)} · Tap to pay`;
      break;
    default:
      icon = 'alert-circle-outline';
      title = 'Rent overdue';
      detail = `${money(status.left)} left · was due ${due}`;
  }

  return (
    <TouchableOpacity
      style={[styles.banner, { backgroundColor: bg, borderColor: border }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}. Opens Pay rent.`}
    >
      <View style={[styles.icon, { backgroundColor: iconBg }]}>
        <MaterialCommunityIcons name={icon} size={22} color={text} />
      </View>
      <View style={styles.body}>
        <ThemedText style={[styles.title, { color: text }]}>{title}</ThemedText>
        <ThemedText style={[styles.detail, { color: sub }]}>{detail}</ThemedText>
      </View>
      <MaterialCommunityIcons name="chevron-right" size={22} color={sub} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, borderWidth: 1, minHeight: 64 },
  icon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0 },
  title: { fontSize: 15, fontWeight: '700' },
  detail: { fontSize: 13, marginTop: 2 },
});
