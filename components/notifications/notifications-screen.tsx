import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  StyleSheet,
  TouchableOpacity,
  View,
  ActivityIndicator,
  RefreshControl,
  AppState,
  AppStateStatus,
  SectionList,
} from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import {
  fetchTenantNotifications,
  fetchLandlordNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  clearAllNotifications,
  deleteNotification,
} from '@/lib/supabase';
import { getNotificationIconInfo } from '@/utils/activityIcon';
import { openNotification, parseNotificationData } from '@/utils/notificationRouting';

interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  data?: any;
  is_read: boolean;
  created_at: string;
  read_at?: string;
}

type Filter = 'all' | 'unread';

function groupNotifications(notifications: Notification[]) {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86400000;
  const weekStart = todayStart - 6 * 86400000;

  const buckets: Record<string, Notification[]> = { Today: [], Yesterday: [], 'This Week': [], Earlier: [] };
  for (const n of notifications) {
    const t = new Date(n.created_at).getTime();
    if (t >= todayStart) buckets.Today.push(n);
    else if (t >= yesterdayStart) buckets.Yesterday.push(n);
    else if (t >= weekStart) buckets['This Week'].push(n);
    else buckets.Earlier.push(n);
  }
  return Object.entries(buckets)
    .filter(([, items]) => items.length > 0)
    .map(([title, data]) => ({ title, data }));
}

function formatTime(dateString: string) {
  const date = new Date(dateString);
  const diffMs = Date.now() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Full notification list. Used by the Notifications tab and by "View All" on the
 * dashboards (with `showBack`), so both look and behave identically.
 */
export default function NotificationsScreen({ showBack = false }: { showBack?: boolean }) {
  const isDark = useColorScheme() === 'dark';
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const opening = useRef(false);

  const bg = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const unreadCardBg = isDark ? '#1F2126' : '#FFFFFF';
  const border = isDark ? '#26282C' : '#E5E5E7';
  const textPri = isDark ? '#FFFFFF' : '#111315';
  const textSec = isDark ? '#9BA1A6' : '#5F6468';
  const primary = isDark ? '#FFFFFF' : '#111315';
  const onPrimary = isDark ? '#0B0B0C' : '#FFFFFF';
  const segmentBg = isDark ? '#1A1B1E' : '#E4E5E8';

  const loadNotifications = useCallback(async () => {
    if (!user?.id) return;
    const isLM = user.role === 'landlord' || user.role === 'manager';
    const data = isLM ? await fetchLandlordNotifications(user.id) : await fetchTenantNotifications(user.id);
    setNotifications(data);
    setIsLoading(false);
  }, [user?.id, user?.role]);

  useFocusEffect(
    useCallback(() => {
      loadNotifications();
    }, [loadNotifications])
  );

  useEffect(() => {
    let current = AppState.currentState;
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (current.match(/inactive|background/) && next === 'active') loadNotifications();
      current = next;
    });
    return () => sub.remove();
  }, [loadNotifications]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await loadNotifications();
    setIsRefreshing(false);
  };

  const handleMarkAllAsRead = async () => {
    if (!user?.id) return;
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    await markAllNotificationsAsRead(user.id);
  };

  const handleClearAll = () => {
    if (!user?.id) return;
    Alert.alert('Clear all notifications?', 'This permanently deletes all your notifications.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Clear All',
        style: 'destructive',
        onPress: async () => {
          await clearAllNotifications(user.id);
          setNotifications([]);
        },
      },
    ]);
  };

  const handleDelete = (id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    deleteNotification(id);
  };

  const handlePress = async (notif: Notification) => {
    if (opening.current) return;
    opening.current = true;
    try {
      if (!notif.is_read) {
        markNotificationAsRead(notif.id);
        setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, is_read: true } : n)));
      }
      const opened = await openNotification(router, notif, user?.role);
      if (!opened) {
        Alert.alert('Nothing to open', "This notification isn't linked to a property, lease or request.");
      }
    } finally {
      opening.current = false;
    }
  };

  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const sections = useMemo(
    () => groupNotifications(filter === 'unread' ? notifications.filter((n) => !n.is_read) : notifications),
    [notifications, filter]
  );

  const renderItem = ({ item: notif }: { item: Notification }) => {
    const nData = parseNotificationData(notif.data);
    const icon = getNotificationIconInfo(notif.type, nData);
    const accent = isDark ? icon.colorDark : icon.colorLight;
    const unread = !notif.is_read;
    const needsResign =
      nData.lease_updated_resign === true ||
      (notif.type === 'lease_received' && (notif.title || '').toLowerCase().includes('lease updated'));

    return (
      <ReanimatedSwipeable
        overshootRight={false}
        renderRightActions={() => (
          <TouchableOpacity
            style={styles.deleteAction}
            onPress={() => handleDelete(notif.id)}
            accessibilityRole="button"
            accessibilityLabel="Delete notification">
            <MaterialCommunityIcons name="trash-can-outline" size={22} color="#fff" />
            <ThemedText style={styles.deleteText}>Delete</ThemedText>
          </TouchableOpacity>
        )}>
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={() => handlePress(notif)}
          accessibilityRole="button"
          accessibilityLabel={`${unread ? 'Unread. ' : ''}${notif.title}. ${notif.message}. ${formatTime(notif.created_at)}`}
          style={[
            styles.card,
            { backgroundColor: unread ? unreadCardBg : cardBg, borderColor: unread ? accent : border },
            unread && styles.cardUnread,
          ]}>
          <View style={[styles.iconCircle, { backgroundColor: isDark ? icon.bgDark : icon.bgLight }]}>
            <MaterialCommunityIcons name={icon.icon as any} size={22} color={accent} />
          </View>

          <View style={styles.cardBody}>
            <View style={styles.cardTop}>
              <ThemedText
                numberOfLines={2}
                style={[styles.cardTitle, { color: textPri, fontWeight: unread ? '700' : '600' }]}>
                {notif.title}
              </ThemedText>
              <ThemedText style={[styles.time, { color: unread ? accent : textSec }]}>
                {formatTime(notif.created_at)}
              </ThemedText>
            </View>
            <ThemedText numberOfLines={3} style={[styles.cardMsg, { color: textSec }]}>
              {notif.message}
            </ThemedText>
            {needsResign && (
              <View style={[styles.tag, { backgroundColor: isDark ? '#3a2408' : '#fef3c7' }]}>
                <ThemedText style={[styles.tagText, { color: isDark ? '#fde68a' : '#92400e' }]}>Sign again</ThemedText>
              </View>
            )}
          </View>

          <View style={styles.trailing}>
            {unread && <View style={[styles.unreadDot, { backgroundColor: accent }]} />}
            <MaterialCommunityIcons name="chevron-right" size={20} color={textSec} />
          </View>
        </TouchableOpacity>
      </ReanimatedSwipeable>
    );
  };

  const FilterButton = ({ value, label }: { value: Filter; label: string }) => {
    const active = filter === value;
    return (
      <TouchableOpacity
        onPress={() => setFilter(value)}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        style={[styles.segment, active && { backgroundColor: cardBg }]}>
        <ThemedText style={[styles.segmentText, { color: active ? textPri : textSec }]}>{label}</ThemedText>
      </TouchableOpacity>
    );
  };

  return (
    <GestureHandlerRootView style={styles.flex}>
      <ThemedView style={[styles.flex, { backgroundColor: bg }]}>
        {/* Header */}
        <View style={[styles.header, { paddingTop: insets.top + 8, borderBottomColor: border }]}>
          <View style={styles.headerRow}>
            {showBack && (
              <TouchableOpacity
                onPress={() => router.back()}
                style={styles.iconButton}
                accessibilityRole="button"
                accessibilityLabel="Go back"
                hitSlop={8}>
                <MaterialCommunityIcons name="chevron-left" size={30} color={textPri} />
              </TouchableOpacity>
            )}
            <View style={[styles.headerTitleWrap, !showBack && styles.headerTitleWrapRoot]}>
              <ThemedText accessibilityRole="header" style={[styles.headerTitle, { color: textPri }]}>
                Notifications
              </ThemedText>
              {unreadCount > 0 && (
                <View style={[styles.badge, { backgroundColor: primary }]}>
                  <ThemedText style={[styles.badgeText, { color: onPrimary }]}>
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </ThemedText>
                </View>
              )}
            </View>
            {notifications.length > 0 && (
              <TouchableOpacity
                onPress={handleClearAll}
                style={styles.iconButton}
                accessibilityRole="button"
                accessibilityLabel="Clear all notifications">
                <MaterialCommunityIcons name="trash-can-outline" size={22} color={textSec} />
              </TouchableOpacity>
            )}
          </View>

          {notifications.length > 0 && (
            <View style={styles.toolbar}>
              <View style={[styles.segmented, { backgroundColor: segmentBg }]}>
                <FilterButton value="all" label="All" />
                <FilterButton value="unread" label={unreadCount > 0 ? `Unread (${unreadCount})` : 'Unread'} />
              </View>
              {unreadCount > 0 && (
                <TouchableOpacity
                  onPress={handleMarkAllAsRead}
                  style={styles.markAll}
                  accessibilityRole="button"
                  hitSlop={6}>
                  <MaterialCommunityIcons name="check-all" size={18} color={textPri} />
                  <ThemedText style={[styles.markAllText, { color: textPri }]}>Mark all read</ThemedText>
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>

        {isLoading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={primary} />
          </View>
        ) : (
          <SectionList
            sections={sections}
            keyExtractor={(item) => item.id}
            renderItem={renderItem}
            renderSectionHeader={({ section }) => (
              <ThemedText style={[styles.groupLabel, { color: textSec }]}>{section.title}</ThemedText>
            )}
            stickySectionHeadersEnabled={false}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[
              sections.length === 0 ? styles.scrollEmpty : styles.scroll,
              { paddingBottom: insets.bottom + 24 },
            ]}
            refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={primary} />}
            ListEmptyComponent={
              <View style={styles.empty}>
                <View style={[styles.emptyIcon, { backgroundColor: cardBg }]}>
                  <MaterialCommunityIcons
                    name={filter === 'unread' ? 'check-circle-outline' : 'bell-sleep-outline'}
                    size={40}
                    color={textSec}
                  />
                </View>
                <ThemedText style={[styles.emptyTitle, { color: textPri }]}>
                  {filter === 'unread' ? 'No unread notifications' : 'All caught up'}
                </ThemedText>
                <ThemedText style={[styles.emptyMsg, { color: textSec }]}>
                  {filter === 'unread'
                    ? "You've read everything."
                    : 'You have no notifications right now.\nPull down to refresh.'}
                </ThemedText>
              </View>
            }
          />
        )}
      </ThemedView>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },

  // Header
  header: {
    paddingHorizontal: 8,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitleWrapRoot: {
    paddingLeft: 12,
  },
  headerTitle: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    minWidth: 22,
    alignItems: 'center',
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingHorizontal: 8,
    gap: 12,
  },
  segmented: {
    flexDirection: 'row',
    borderRadius: 10,
    padding: 3,
  },
  segment: {
    paddingHorizontal: 14,
    minHeight: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    fontSize: 14,
    fontWeight: '600',
  },
  markAll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 40,
  },
  markAllText: {
    fontSize: 14,
    fontWeight: '600',
  },

  // List
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  scroll: { paddingHorizontal: 16 },
  scrollEmpty: { flexGrow: 1 },
  groupLabel: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginTop: 20,
    marginBottom: 8,
    marginLeft: 4,
  },

  // Card
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    marginBottom: 10,
    gap: 12,
  },
  cardUnread: {
    borderWidth: 1,
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: { flex: 1, gap: 4 },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  cardTitle: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
  },
  time: {
    fontSize: 12,
    marginTop: 2,
  },
  cardMsg: {
    fontSize: 14,
    lineHeight: 20,
  },
  tag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    marginTop: 2,
  },
  tagText: {
    fontSize: 11,
    fontWeight: '700',
  },
  trailing: {
    alignSelf: 'center',
    alignItems: 'center',
    gap: 6,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  deleteAction: {
    backgroundColor: '#DC2626',
    borderRadius: 14,
    marginBottom: 10,
    marginLeft: 8,
    width: 80,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  deleteText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
  },

  // Empty
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 64, paddingHorizontal: 32, gap: 10 },
  emptyIcon: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  emptyTitle: { fontSize: 18, fontWeight: '700' },
  emptyMsg: { fontSize: 15, textAlign: 'center', lineHeight: 21 },
});
