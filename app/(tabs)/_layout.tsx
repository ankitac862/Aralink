import { Tabs, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { AppState, Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HapticTab } from '@/components/haptic-tab';
import { TabBadgeIcon } from '@/components/tab-badge-icon';
import { IconSymbol } from '@/components/ui/icon-symbol';
import { WebNavbar } from '@/components/web-navbar';
import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import { useUnreadMessagesStore } from '@/store/unreadMessagesStore';
import { useUnreadNotificationsStore } from '@/store/unreadNotificationsStore';

type UserRole = 'landlord' | 'manager' | 'tenant' | null;

export default function TabLayout() {
  const colorScheme = useColorScheme();
  const insets = useSafeAreaInsets();
  const { user, isInitialized } = useAuthStore();
  const router = useRouter();
  const userRole = (user?.role as UserRole) ?? 'tenant';

  const unreadMessages = useUnreadMessagesStore((s) => s.count);
  const lastIncomingMessageAt = useUnreadMessagesStore((s) => s.lastIncomingAt);
  const unreadNotifications = useUnreadNotificationsStore((s) => s.count);
  const lastIncomingNotificationAt = useUnreadNotificationsStore((s) => s.lastIncomingAt);

  useEffect(() => {
    if (isInitialized && user?.role === 'ara_partner') {
      router.replace('/ara-partner/dashboard' as any);
    }
  }, [isInitialized, user?.role]);

  // Live unread-notification count for the Notifications tab badge and dashboard bells.
  useEffect(() => {
    const { start, stop, refresh } = useUnreadNotificationsStore.getState();
    if (!user?.id) {
      stop();
      return;
    }
    start(user.id);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      sub.remove();
      stop();
    };
  }, [user?.id]);

  // Live unread-message count for the Messages tab badge.
  useEffect(() => {
    const { start, stop, refresh } = useUnreadMessagesStore.getState();
    if (!user?.id) {
      stop();
      return;
    }
    start(user.id);
    // Realtime events can be missed while backgrounded; recount on return.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      sub.remove();
      stop();
    };
  }, [user?.id]);

  if (!isInitialized) {
    return null;
  }

  if (user?.role === 'ara_partner') {
    return null;
  }

  const isLandlordOrManager = userRole === 'landlord' || userRole === 'manager' ? true : false;
  const isWeb = Platform.OS === 'web';
  const borderColor = colorScheme === 'dark' ? '#26282C' : '#E5E5E7';

  // Define navigation items based on user role
  const navItems = [
    {
      name: 'dashboard',
      label: 'Dashboard',
      icon: 'home',
      href: isLandlordOrManager ? 'landlord-dashboard' : 'tenant-dashboard',
    },
    {
      name: 'messages',
      label: 'Messages',
      icon: 'message',
      href: 'messages',
    },
    {
      name: 'alerts',
      label: 'Alerts',
      icon: 'bell',
      href: 'alerts',
    },
    {
      name: 'settings',
      label: 'Settings',
      icon: 'cog',
      href: 'settings',
    },
  ];

  const tabs = (
      <Tabs
        // Without this the navigator starts on the first declared screen (landlord-dashboard)
        // whenever it remounts, which briefly shows tenants the landlord dashboard.
        initialRouteName={isLandlordOrManager ? 'landlord-dashboard' : 'tenant-dashboard'}
        // Recount unread notifications whenever the user switches tabs (covers the case
        // where realtime isn't delivering, e.g. right after returning from background).
        screenListeners={{
          tabPress: () => {
            useUnreadNotificationsStore.getState().refresh();
          },
        }}
        screenOptions={{
          tabBarActiveTintColor: Colors[colorScheme ?? 'light'].tint,
          headerShown: false,
          tabBarButton: HapticTab,
          tabBarStyle: isWeb
            ? { display: 'none' }
            : {
                borderTopWidth: 0,
                borderBottomWidth: 1,
                borderBottomColor: borderColor,
                height: 60 + insets.bottom,
                paddingBottom: insets.bottom,
                paddingTop: 8,
              },
        }}>
        <Tabs.Screen
          name="landlord-dashboard"
          options={{
            title: 'Dashboard',
            tabBarIcon: ({ color }) => <IconSymbol size={28} name="house.fill" color={color} />,
            href: isLandlordOrManager ? undefined : null,
          }}
        />
        <Tabs.Screen
          name="tenant-dashboard"
          options={{
            title: 'Dashboard',
            tabBarIcon: ({ color }) => <IconSymbol size={28} name="house.fill" color={color} />,
            href: isLandlordOrManager ? null : undefined,
          }}
        />
        <Tabs.Screen
          name="messages"
          options={{
            title: 'Messages',
            tabBarAccessibilityLabel:
              unreadMessages > 0 ? `Messages, ${unreadMessages} unread` : 'Messages',
            tabBarIcon: ({ color }) => (
              <TabBadgeIcon
                icon={<IconSymbol size={28} name="message.fill" color={color} />}
                count={unreadMessages}
                pulseKey={lastIncomingMessageAt}
                ringColor={colorScheme === 'dark' ? 'rgb(18, 18, 18)' : '#FFFFFF'}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="alerts"
          options={{
            title: 'Notifications',
            tabBarAccessibilityLabel:
              unreadNotifications > 0 ? `Notifications, ${unreadNotifications} unread` : 'Notifications',
            tabBarIcon: ({ color }) => (
              <TabBadgeIcon
                icon={<IconSymbol size={28} name="bell.fill" color={color} />}
                count={unreadNotifications}
                pulseKey={lastIncomingNotificationAt}
                ringColor={colorScheme === 'dark' ? 'rgb(18, 18, 18)' : '#FFFFFF'}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: 'Settings',
            tabBarIcon: ({ color }) => <IconSymbol size={28} name="gear" color={color} />,
          }}
        />
      </Tabs>
  );

  // Expo Router requires <Tabs> at the layout root on mobile.
  // For web, wrap with the navbar; on mobile return <Tabs> directly.
  if (isWeb) {
    return (
      <View style={{ flex: 1 }}>
        <WebNavbar items={navItems} userRole={userRole!} />
        {tabs}
      </View>
    );
  }

  return tabs;
}
