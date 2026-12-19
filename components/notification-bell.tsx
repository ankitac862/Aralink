import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useEffect, useRef } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  ViewStyle,
} from 'react-native';

type Props = {
  count: number;
  onPress: () => void;
  iconColor: string;
  /** Page background — used for the ring around the badge so it "cuts out" of the button. */
  ringColor: string;
  style?: StyleProp<ViewStyle>;
  /** Badge caps at this number ("9+", "99+"). */
  max?: number;
};

/**
 * Bell button with an unread-count badge.
 * - Badge pops in when unread notifications appear and bumps when the count changes.
 * - Bell gives a short swing when the count goes up.
 * Animations are skipped when the system "Reduce Motion" setting is on.
 */
export function NotificationBell({ count, onPress, iconColor, ringColor, style, max = 99 }: Props) {
  const badgeScale = useRef(new Animated.Value(count > 0 ? 1 : 0)).current;
  const swing = useRef(new Animated.Value(0)).current;
  const prevCount = useRef(count);
  const reduceMotion = useRef(false);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => {
        reduceMotion.current = v;
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const prev = prevCount.current;
    prevCount.current = count;
    if (prev === count) return;

    if (reduceMotion.current) {
      badgeScale.setValue(count > 0 ? 1 : 0);
      return;
    }

    if (count <= 0) {
      Animated.timing(badgeScale, { toValue: 0, duration: 150, useNativeDriver: true }).start();
      return;
    }

    // Pop in (from hidden) or bump (count changed).
    badgeScale.setValue(prev > 0 ? 0.7 : 0);
    Animated.spring(badgeScale, { toValue: 1, friction: 4, tension: 140, useNativeDriver: true }).start();

    if (count > prev) {
      swing.setValue(0);
      Animated.sequence([
        Animated.timing(swing, { toValue: 1, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(swing, { toValue: -1, duration: 140, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(swing, { toValue: 0.6, duration: 120, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(swing, { toValue: -0.3, duration: 100, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(swing, { toValue: 0, duration: 90, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      ]).start();
    }
  }, [count, badgeScale, swing]);

  const rotate = swing.interpolate({ inputRange: [-1, 1], outputRange: ['-18deg', '18deg'] });
  const label = count > max ? `${max}+` : String(count);

  return (
    <TouchableOpacity
      style={style}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={count > 0 ? `Notifications, ${count} unread` : 'Notifications'}>
      <Animated.View style={{ transform: [{ rotate }] }}>
        <MaterialCommunityIcons name="bell-outline" size={22} color={iconColor} />
      </Animated.View>
      {count > 0 && (
        <Animated.View style={[styles.badge, { borderColor: ringColor, transform: [{ scale: badgeScale }] }]}>
          <Text style={styles.badgeText} allowFontScaling={false}>
            {label}
          </Text>
        </Animated.View>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: 3,
    right: 1,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: '#EF4444',
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    lineHeight: 12,
  },
});
