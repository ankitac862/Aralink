/**
 * Tenant home: a Warning / Critical notice from the landlord or property manager.
 * Tap to expand the message; X hides it for this tenant (stored server-side).
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { NOTICE_SEVERITY_LABELS, type TenantNotice } from '@/lib/tenantNotices';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export function TenantNoticeBanner({ notice, onDismiss }: { notice: TenantNotice; onDismiss: (id: string) => void }) {
  const isDark = useColorScheme() === 'dark';
  const [expanded, setExpanded] = useState(false);
  const critical = notice.severity === 'critical';

  const bg = critical ? (isDark ? '#3B1215' : '#FEF2F2') : isDark ? '#3A2A0A' : '#FEF3C7';
  const border = critical ? (isDark ? '#7F1D1D' : '#FECACA') : isDark ? '#8A5A12' : '#FCD34D';
  const text = critical ? (isDark ? '#FECACA' : '#991B1B') : isDark ? '#FDE68A' : '#92400E';
  const iconBg = critical
    ? isDark ? 'rgba(248,113,113,0.15)' : 'rgba(220,38,38,0.1)'
    : isDark ? 'rgba(251,191,36,0.15)' : 'rgba(245,158,11,0.18)';
  const label = NOTICE_SEVERITY_LABELS[notice.severity];
  const meta = `From ${notice.author_name || 'your landlord'} · ${shortDate(notice.created_at)}`;

  return (
    <View style={[styles.banner, { backgroundColor: bg, borderColor: border }]}>
      <TouchableOpacity
        style={styles.main}
        onPress={() => setExpanded((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={`${label} notice: ${notice.title}. ${notice.body}. ${meta}`}
        accessibilityHint={expanded ? 'Collapses the message' : 'Shows the full message'}
      >
        <View style={[styles.icon, { backgroundColor: iconBg }]}>
          <MaterialCommunityIcons name={critical ? 'alert-octagon-outline' : 'alert-outline'} size={22} color={text} />
        </View>
        <View style={styles.body}>
          <ThemedText style={[styles.label, { color: text }]}>{label.toUpperCase()}</ThemedText>
          <ThemedText style={[styles.title, { color: text }]}>{notice.title}</ThemedText>
          <ThemedText style={[styles.message, { color: text }]} numberOfLines={expanded ? undefined : 3}>
            {notice.body}
          </ThemedText>
          <ThemedText style={[styles.meta, { color: text }]}>{meta}</ThemedText>
        </View>
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.close}
        onPress={() => onDismiss(notice.id)}
        accessibilityRole="button"
        accessibilityLabel={`Hide notice: ${notice.title}`}
      >
        <MaterialCommunityIcons name="close" size={20} color={text} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'flex-start', borderRadius: 16, borderWidth: 1, paddingLeft: 14, paddingVertical: 14, paddingRight: 2 },
  main: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  icon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0 },
  label: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  title: { fontSize: 15, fontWeight: '700', marginTop: 2 },
  message: { fontSize: 14, lineHeight: 20, marginTop: 4 },
  meta: { fontSize: 12, marginTop: 6, opacity: 0.85 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -10 },
});
