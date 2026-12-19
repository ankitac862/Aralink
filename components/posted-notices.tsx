/**
 * Landlord / manager: notices that are still showing, with who hid them and a Remove action.
 * - Tenant Detail: <PostedNotices propertyId tenantRecordId reloadKey /> (hidden when empty)
 * - Property Detail: <PropertyNoticesCard propertyId /> (always shown, with "Post to all tenants")
 * Both hide themselves until the tenant-notices migration has been applied.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';

import { NoticeComposeSheet } from '@/components/notice-compose-sheet';
import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { fetchPostedNotices, NOTICE_SEVERITY_LABELS, removeNotice, type PostedNotice } from '@/lib/tenantNotices';

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

interface PostedNoticesProps {
  propertyId: string;
  /** tenants.id for one tenant's notices; null / omitted for property-wide notices. */
  tenantRecordId?: string | null;
  /** Bump to reload (e.g. after sending). */
  reloadKey?: number;
  /** Property mode: shows "Post to all tenants" and keeps the card visible when empty. */
  onCompose?: () => void;
  /** Tells the parent whether notices are available (migration applied). */
  onAvailabilityChange?: (available: boolean) => void;
  style?: StyleProp<ViewStyle>;
}

export function PostedNotices({
  propertyId,
  tenantRecordId = null,
  reloadKey = 0,
  onCompose,
  onAvailabilityChange,
  style,
}: PostedNoticesProps) {
  const isDark = useColorScheme() === 'dark';
  const [notices, setNotices] = useState<PostedNotice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notSetUp, setNotSetUp] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Keep the latest callback without making it a reload trigger.
  const availabilityRef = useRef(onAvailabilityChange);
  useEffect(() => {
    availabilityRef.current = onAvailabilityChange;
  });

  const load = useCallback(async () => {
    const result = await fetchPostedNotices(propertyId, tenantRecordId);
    setNotices(result.notices);
    setNotSetUp(result.notSetUp);
    setLoaded(true);
    availabilityRef.current?.(!result.notSetUp);
  }, [propertyId, tenantRecordId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  // Reload right after a send (the parent bumps reloadKey) without waiting for a focus change.
  useEffect(() => {
    if (reloadKey > 0) load();
  }, [reloadKey, load]);

  const cardBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondary = isDark ? '#9BA1A6' : '#6E7377';

  const confirmRemove = (n: PostedNotice) => {
    Alert.alert('Remove this notice?', "It disappears from tenants' home screens. Their bell entry stays.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          setBusyId(n.id);
          const { error } = await removeNotice(n.id);
          setBusyId(null);
          if (error) {
            Alert.alert('Could not remove', error);
            return;
          }
          setNotices((prev) => prev.filter((x) => x.id !== n.id));
        },
      },
    ]);
  };

  if (!loaded || notSetUp) return null;
  if (!onCompose && notices.length === 0) return null;

  const statusText = (n: PostedNotice) => {
    if (n.tenant_record_id) {
      const hidden = n.dismissals[0];
      return hidden ? `Hidden by tenant · ${shortDate(hidden.dismissed_at)}` : 'Showing';
    }
    return `Hidden by ${n.dismissals.length} of ${n.recipient_count}`;
  };

  return (
    <View style={[styles.card, { backgroundColor: cardBg, borderColor }, style]}>
      <ThemedText style={[styles.title, { color: textColor }]}>{onCompose ? 'Notices' : "Notices you've posted"}</ThemedText>

      {!!onCompose && (
        <>
          <ThemedText style={[styles.subtitle, { color: secondary }]}>
            Warnings and critical messages appear on every current tenant&apos;s home screen until they hide them.
          </ThemedText>
          <TouchableOpacity
            style={[styles.composeBtn, { borderColor }]}
            onPress={onCompose}
            accessibilityRole="button"
            accessibilityLabel="Post a notice to all tenants"
          >
            <MaterialCommunityIcons name="bullhorn-outline" size={18} color={textColor} />
            <ThemedText style={[styles.composeText, { color: textColor }]}>Post to all tenants</ThemedText>
          </TouchableOpacity>
        </>
      )}

      {notices.map((n, i) => {
        const critical = n.severity === 'critical';
        return (
          <View
            key={n.id}
            style={[styles.row, (i > 0 || !!onCompose) && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor }]}
          >
            <MaterialCommunityIcons name={critical ? 'alert-octagon-outline' : 'alert-outline'} size={20} color={textColor} />
            <View style={styles.rowBody}>
              <ThemedText style={[styles.rowTitle, { color: textColor }]} numberOfLines={1}>
                {n.title}
              </ThemedText>
              <ThemedText style={[styles.rowMeta, { color: secondary }]} numberOfLines={1}>
                {NOTICE_SEVERITY_LABELS[n.severity]} · {shortDate(n.created_at)} · {statusText(n)}
              </ThemedText>
            </View>
            <TouchableOpacity
              style={styles.removeBtn}
              onPress={() => confirmRemove(n)}
              disabled={busyId === n.id}
              accessibilityRole="button"
              accessibilityLabel={`Remove notice: ${n.title}`}
            >
              {busyId === n.id ? (
                <ActivityIndicator size="small" color={secondary} />
              ) : (
                <ThemedText style={[styles.removeText, { color: secondary }]}>Remove</ThemedText>
              )}
            </TouchableOpacity>
          </View>
        );
      })}

      {!!onCompose && notices.length === 0 && (
        <ThemedText style={[styles.empty, { color: secondary }]}>No notices showing right now.</ThemedText>
      )}
    </View>
  );
}

/** Property Detail: post to every current tenant + the list of property-wide notices. */
export function PropertyNoticesCard({ propertyId }: { propertyId: string }) {
  const [composeOpen, setComposeOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  return (
    <>
      <PostedNotices propertyId={propertyId} reloadKey={reloadKey} onCompose={() => setComposeOpen(true)} />
      <NoticeComposeSheet
        visible={composeOpen}
        onClose={() => setComposeOpen(false)}
        propertyId={propertyId}
        onSent={() => setReloadKey((k) => k + 1)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginVertical: 8, gap: 10 },
  title: { fontSize: 16, fontWeight: '700' },
  subtitle: { fontSize: 13, lineHeight: 18 },
  composeBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, borderRadius: 10, borderWidth: 1 },
  composeText: { fontSize: 15, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 10 },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, fontWeight: '600' },
  rowMeta: { fontSize: 12, marginTop: 2 },
  removeBtn: { minWidth: 72, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  removeText: { fontSize: 14, fontWeight: '600' },
  empty: { fontSize: 13 },
});
