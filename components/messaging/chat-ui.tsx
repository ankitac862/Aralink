import React from 'react';
import { Image, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';

/** Shared palette for every messaging screen (matches the app's monochrome theme). */
export function useChatColors() {
  const isDark = useColorScheme() === 'dark';
  return {
    isDark,
    bg: isDark ? '#0B0B0C' : '#F2F2F4',
    card: isDark ? '#1A1B1E' : '#FFFFFF',
    textPrimary: isDark ? '#FFFFFF' : '#111315',
    textSecondary: isDark ? '#9BA1A6' : '#5F6468',
    border: isDark ? '#26282C' : '#E5E5E7',
    primary: isDark ? '#FFFFFF' : '#111315',
    onPrimary: isDark ? '#0B0B0C' : '#FFFFFF',
    inputBg: isDark ? '#0B0B0C' : '#F2F2F4',
    avatarBg: isDark ? '#2A2C30' : '#E4E5E8',
    unread: '#2563EB',
    applicant: isDark ? '#FBBF24' : '#B45309',
    applicantBg: isDark ? '#3A2E12' : '#FEF3C7',
  };
}

export function initialsFor(name?: string) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

export function ChatAvatar({ name, uri, size = 48 }: { name?: string; uri?: string; size?: number }) {
  const c = useChatColors();
  const radius = size / 2;
  return (
    <View
      style={[styles.avatar, { width: size, height: size, borderRadius: radius, backgroundColor: c.avatarBg }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {uri ? (
        <Image source={{ uri }} style={{ width: size, height: size, borderRadius: radius }} />
      ) : (
        <ThemedText style={{ color: c.textPrimary, fontSize: size * 0.36, fontWeight: '700' }}>
          {initialsFor(name)}
        </ThemedText>
      )}
    </View>
  );
}

interface ChatHeaderProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  /** Large left-aligned title (tab root) vs. compact centered-left title (pushed screens). */
  large?: boolean;
  avatar?: { name?: string; uri?: string };
  right?: React.ReactNode;
}

/** Header that handles the top safe-area inset itself; use on screens without a native header. */
export function ChatHeader({ title, subtitle, onBack, large, avatar, right }: ChatHeaderProps) {
  const c = useChatColors();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.header,
        { paddingTop: insets.top + 8, backgroundColor: c.bg, borderBottomColor: c.border },
      ]}>
      {onBack && (
        <TouchableOpacity
          onPress={onBack}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={8}>
          <MaterialCommunityIcons name="chevron-left" size={30} color={c.textPrimary} />
        </TouchableOpacity>
      )}
      {avatar && <ChatAvatar name={avatar.name} uri={avatar.uri} size={36} />}
      <View style={styles.headerText}>
        <ThemedText
          numberOfLines={1}
          accessibilityRole="header"
          style={[large ? styles.titleLarge : styles.title, { color: c.textPrimary }]}>
          {title}
        </ThemedText>
        {!!subtitle && (
          <ThemedText numberOfLines={1} style={[styles.subtitle, { color: c.textSecondary }]}>
            {subtitle}
          </ThemedText>
        )}
      </View>
      {right ?? (onBack ? <View style={styles.iconButton} /> : null)}
    </View>
  );
}

export function HeaderIconButton({
  icon,
  onPress,
  label,
}: {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  onPress: () => void;
  label: string;
}) {
  const c = useChatColors();
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.roundButton, { backgroundColor: c.primary }]}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}>
      <MaterialCommunityIcons name={icon} size={22} color={c.onPrimary} />
    </TouchableOpacity>
  );
}

export function EmptyState({
  icon,
  title,
  message,
  actionLabel,
  onAction,
}: {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const c = useChatColors();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: c.card }]}>
        <MaterialCommunityIcons name={icon} size={36} color={c.textSecondary} />
      </View>
      <ThemedText style={[styles.emptyTitle, { color: c.textPrimary }]}>{title}</ThemedText>
      {!!message && (
        <ThemedText style={[styles.emptyMessage, { color: c.textSecondary }]}>{message}</ThemedText>
      )}
      {actionLabel && onAction && (
        <TouchableOpacity
          onPress={onAction}
          style={[styles.emptyAction, { backgroundColor: c.primary }]}
          accessibilityRole="button">
          <ThemedText style={[styles.emptyActionText, { color: c.onPrimary }]}>{actionLabel}</ThemedText>
        </TouchableOpacity>
      )}
    </View>
  );
}

/** "10:42 AM" today, "Yesterday", weekday within a week, otherwise "Dec 3". */
export function formatListTime(iso?: string) {
  if (!iso) return '';
  const date = new Date(iso);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const t = date.getTime();
  if (t >= startOfToday) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  if (t >= startOfToday - dayMs) return 'Yesterday';
  if (t >= startOfToday - 6 * dayMs) return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** Day separator label inside a conversation: "Today", "Yesterday", "Mon, Dec 8". */
export function formatDayLabel(iso: string) {
  const date = new Date(iso);
  const now = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(date, now)) return 'Today';
  if (sameDay(date, yesterday)) return 'Yesterday';
  return date.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: {
    flex: 1,
    paddingHorizontal: 4,
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
  },
  titleLarge: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    paddingLeft: 8,
  },
  subtitle: {
    fontSize: 13,
    marginTop: 1,
  },
  roundButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingVertical: 48,
  },
  emptyIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyMessage: {
    fontSize: 15,
    lineHeight: 21,
    marginTop: 6,
    textAlign: 'center',
  },
  emptyAction: {
    marginTop: 20,
    paddingHorizontal: 20,
    minHeight: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyActionText: {
    fontSize: 15,
    fontWeight: '600',
  },
});
