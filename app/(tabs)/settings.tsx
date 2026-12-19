import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React from 'react';
import { Alert, Image, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';

interface SettingItem {
  icon: string;
  label: string;
  hint?: string;
  onPress: () => void;
}

const roleLabel = (role?: string) => {
  switch (role) {
    case 'landlord':
      return 'Property Owner';
    case 'manager':
      return 'Property Manager';
    case 'tenant':
      return 'Tenant';
    default:
      return 'User';
  }
};

export default function SettingsScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { signOut, user } = useAuthStore();

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const textPrimaryColor = isDark ? '#FFFFFF' : '#111315';
  const textSecondaryColor = isDark ? '#9BA1A6' : '#6E7377';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const iconBgColor = isDark ? '#26282C' : '#F2F2F4';
  const dangerColor = '#FF3B30';

  const initials =
    (user?.name || user?.email || 'U')
      .trim()
      .split(/\s+/)
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'U';

  const accountItems: SettingItem[] = [
    {
      icon: 'account-outline',
      label: 'Profile Information',
      hint: 'Name, phone and photo',
      onPress: () => router.push('/profile'),
    },
    {
      icon: 'lock-outline',
      label: 'Change Password',
      onPress: () => {
        Alert.alert('Coming Soon', 'Password change feature will be available soon.');
      },
    },
  ];

  const handleLogout = () => {
    Alert.alert(
      'Log Out',
      'Are you sure you want to log out?',
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Log Out',
          style: 'destructive',
          onPress: async () => {
            try {
              await signOut();
              router.replace('/(auth)');
            } catch (error) {
              console.error('Logout error:', error);
              Alert.alert('Error', 'Failed to log out. Please try again.');
            }
          },
        },
      ],
      { cancelable: true }
    );
  };

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel="Go back">
          <MaterialCommunityIcons name="arrow-left" size={24} color={textPrimaryColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textPrimaryColor }]}>Settings</ThemedText>
        <View style={styles.backButton} />
      </View>

      <ScrollView
        style={styles.content}
        contentContainerStyle={[styles.contentInner, { paddingBottom: insets.bottom + 32 }]}
        showsVerticalScrollIndicator={false}>
        {/* Profile card */}
        <TouchableOpacity
          style={[styles.profileCard, { backgroundColor: cardBgColor, borderColor }]}
          onPress={() => router.push('/profile')}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={`Open profile, ${user?.name || 'your account'}`}>
          {user?.avatarUrl ? (
            <Image source={{ uri: user.avatarUrl }} style={styles.avatar} key={user.avatarUrl} />
          ) : (
            <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: primaryColor }]}>
              <ThemedText style={[styles.avatarText, { color: onPrimaryColor }]}>{initials}</ThemedText>
            </View>
          )}
          <View style={styles.profileText}>
            <ThemedText style={[styles.profileName, { color: textPrimaryColor }]} numberOfLines={1}>
              {user?.name || 'Your name'}
            </ThemedText>
            {!!user?.email && (
              <ThemedText style={[styles.profileEmail, { color: textSecondaryColor }]} numberOfLines={1}>
                {user.email}
              </ThemedText>
            )}
            <View style={[styles.rolePill, { backgroundColor: iconBgColor }]}>
              <ThemedText style={[styles.rolePillText, { color: textPrimaryColor }]}>{roleLabel(user?.role)}</ThemedText>
            </View>
          </View>
          <MaterialCommunityIcons name="chevron-right" size={22} color={textSecondaryColor} />
        </TouchableOpacity>

        {/* Account */}
        <ThemedText style={[styles.sectionTitle, { color: textSecondaryColor }]}>Account</ThemedText>
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          {accountItems.map((item, index) => (
            <TouchableOpacity
              key={item.label}
              style={[
                styles.row,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor },
              ]}
              onPress={item.onPress}
              activeOpacity={0.6}
              accessibilityRole="button"
              accessibilityLabel={item.label}>
              <View style={[styles.rowIcon, { backgroundColor: iconBgColor }]}>
                <MaterialCommunityIcons name={item.icon as any} size={20} color={textPrimaryColor} />
              </View>
              <View style={styles.rowText}>
                <ThemedText style={[styles.rowLabel, { color: textPrimaryColor }]}>{item.label}</ThemedText>
                {!!item.hint && (
                  <ThemedText style={[styles.rowHint, { color: textSecondaryColor }]}>{item.hint}</ThemedText>
                )}
              </View>
              <MaterialCommunityIcons name="chevron-right" size={20} color={textSecondaryColor} />
            </TouchableOpacity>
          ))}
        </View>

        {/* Log out */}
        <View style={[styles.card, styles.logoutCard, { backgroundColor: cardBgColor, borderColor }]}>
          <TouchableOpacity
            style={styles.row}
            onPress={handleLogout}
            activeOpacity={0.6}
            accessibilityRole="button"
            accessibilityLabel="Log out">
            <View style={[styles.rowIcon, { backgroundColor: iconBgColor }]}>
              <MaterialCommunityIcons name="logout" size={20} color={dangerColor} />
            </View>
            <ThemedText style={[styles.rowLabel, styles.rowText, { color: dangerColor }]}>Log Out</ThemedText>
          </TouchableOpacity>
        </View>

        <ThemedText style={[styles.versionText, { color: textSecondaryColor }]}>Aaralink · Version 1.0.0</ThemedText>
      </ScrollView>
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
    paddingHorizontal: 8,
    paddingBottom: 8,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    flex: 1,
    textAlign: 'center',
  },
  content: {
    flex: 1,
  },
  contentInner: {
    paddingHorizontal: 16,
    paddingTop: 8,
  },

  // Profile card
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 28,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
  },
  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 28,
  },
  profileText: {
    flex: 1,
    gap: 2,
  },
  profileName: {
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 24,
  },
  profileEmail: {
    fontSize: 14,
    lineHeight: 20,
  },
  rolePill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    marginTop: 6,
  },
  rolePillText: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },

  // Sections
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    paddingHorizontal: 4,
    marginBottom: 8,
  },
  card: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 60,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 14,
  },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
  },
  rowLabel: {
    fontSize: 16,
    fontWeight: '500',
    lineHeight: 22,
  },
  rowHint: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 1,
  },
  logoutCard: {
    marginTop: 28,
  },
  versionText: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 24,
  },
});
