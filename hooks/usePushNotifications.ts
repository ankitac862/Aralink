import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { useRouter, useSegments } from 'expo-router';
import { useAuthStore } from '@/store/authStore';
import { savePushToken } from '@/lib/pushTokens';
import { navigationSettled, openPushNotification, type PushTap } from '@/utils/notificationRouting';

// A tap waits at most this long for sign-in to finish (cold start) before it's dropped.
const TAP_MAX_WAIT_MS = 60_000;

// Configure notification handler — show alert, play sound, set badge
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export function usePushNotifications() {
  const [expoPushToken, setExpoPushToken] = useState<string | undefined>();
  const [notification, setNotification] = useState<Notifications.Notification | undefined>();
  const notificationListener = useRef<Notifications.EventSubscription | null>(null);
  const responseListener = useRef<Notifications.EventSubscription | null>(null);
  const pendingTap = useRef<(PushTap & { at: number }) | null>(null);
  const [tapCount, setTapCount] = useState(0);
  const { user, isInitialized, isLoading } = useAuthStore();
  const router = useRouter();
  const segments = useSegments();

  useEffect(() => {
    registerForPushNotificationsAsync().then((token) => {
      setExpoPushToken(token);
      if (token && user?.id) {
        savePushToken(token, user.id);
      }
    });

    // ── Foreground: notification received while app is open ──────────────────
    notificationListener.current = Notifications.addNotificationReceivedListener((notif) => {
      console.log('📬 Notification received:', notif);
      setNotification(notif);
    });

    // ── User tapped a notification (background / killed / foreground) ─────────
    // Handled by the effect below, once we know who is signed in.
    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      const content = response.notification.request.content;
      const data = (content.data ?? {}) as Record<string, any>;
      console.log('👆 Notification tapped:', data);
      pendingTap.current = {
        type: typeof data.type === 'string' ? data.type : '',
        title: content.title ?? undefined,
        data,
        at: Date.now(),
      };
      setTapCount((n) => n + 1);
    });

    return () => {
      notificationListener.current?.remove();
      responseListener.current?.remove();
    };
  }, [user?.id]);

  // ── Open a tapped push ─────────────────────────────────────────────────────
  // The screen depends on the user's role, so wait until sign-in has finished and the
  // root layout has put them on their own dashboard (cold start); otherwise its redirect
  // would replace the screen we open.
  useEffect(() => {
    const tap = pendingTap.current;
    if (!tap) return;
    if (Date.now() - tap.at > TAP_MAX_WAIT_MS) {
      pendingTap.current = null;
      return;
    }
    if (!isInitialized || isLoading) return;
    if (!user) {
      // Signed out: the push was for an account that isn't signed in here.
      pendingTap.current = null;
      return;
    }
    if (user.role === 'ara_partner') {
      // AaraPartner accounts always stay in /ara-partner.
      pendingTap.current = null;
      return;
    }
    if (!navigationSettled(user.role, segments)) return;
    pendingTap.current = null;
    void openPushNotification(router, tap, user.role);
  }, [tapCount, user, isInitialized, isLoading, segments, router]);

  return { expoPushToken, notification };
}

async function registerForPushNotificationsAsync() {
  // Push notifications are not supported on web without VAPID keys — skip entirely
  if (Platform.OS === 'web') {
    console.log('ℹ️ Push notifications not supported on web');
    return undefined;
  }

  let token: string | undefined;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'default',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#4A90E2',
    });
  }

  if (Device.isDevice) {
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }

    if (finalStatus !== 'granted') {
      console.log('⚠️ Failed to get push token for push notification!');
      return;
    }

    try {
      token = (await Notifications.getExpoPushTokenAsync()).data;
      console.log('📱 Push token:', token);
    } catch (e: any) {
      console.warn('⚠️ Push token unavailable (Firebase not configured):', e?.message);
      return undefined;
    }
  } else {
    console.log('⚠️ Must use physical device for Push Notifications');
  }

  return token;
}
