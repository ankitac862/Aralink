import React, { useEffect, useRef } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text, View } from 'react-native';

interface TabBadgeIconProps {
  icon: React.ReactNode;
  count: number;
  /** Changes whenever a new item arrives; triggers the attention animation. */
  pulseKey?: number;
  badgeColor?: string;
  /** Outline around the badge so it separates from the icon; match the tab bar background. */
  ringColor?: string;
}

/** Tab bar icon with an unread-count badge that pops in and nudges the icon on new arrivals. */
export function TabBadgeIcon({
  icon,
  count,
  pulseKey = 0,
  badgeColor = '#EF4444',
  ringColor = '#FFFFFF',
}: TabBadgeIconProps) {
  const badgeScale = useRef(new Animated.Value(count > 0 ? 1 : 0)).current;
  const iconRotate = useRef(new Animated.Value(0)).current;
  const reduceMotion = useRef(false);
  const visible = count > 0;

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      reduceMotion.current = value;
    });
  }, []);

  // Show / hide the badge.
  useEffect(() => {
    if (reduceMotion.current) {
      badgeScale.setValue(visible ? 1 : 0);
      return;
    }
    Animated.spring(badgeScale, {
      toValue: visible ? 1 : 0,
      friction: 6,
      tension: 160,
      useNativeDriver: true,
    }).start();
  }, [visible, badgeScale]);

  // New message: pop the badge and wiggle the icon.
  useEffect(() => {
    if (!pulseKey || reduceMotion.current) return;
    badgeScale.setValue(1.45);
    Animated.parallel([
      Animated.spring(badgeScale, { toValue: 1, friction: 4, tension: 180, useNativeDriver: true }),
      Animated.sequence([
        Animated.timing(iconRotate, { toValue: 1, duration: 70, useNativeDriver: true }),
        Animated.timing(iconRotate, { toValue: -1, duration: 110, useNativeDriver: true }),
        Animated.timing(iconRotate, { toValue: 0.6, duration: 90, useNativeDriver: true }),
        Animated.timing(iconRotate, { toValue: 0, duration: 80, useNativeDriver: true }),
      ]),
    ]).start();
  }, [pulseKey, badgeScale, iconRotate]);

  const rotate = iconRotate.interpolate({ inputRange: [-1, 1], outputRange: ['-14deg', '14deg'] });
  const label = count > 99 ? '99+' : String(count);

  return (
    <View style={styles.wrap}>
      <Animated.View style={{ transform: [{ rotate }] }}>{icon}</Animated.View>
      <Animated.View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          styles.badge,
          label.length > 1 && styles.badgeWide,
          {
            backgroundColor: badgeColor,
            borderColor: ringColor,
            transform: [{ scale: badgeScale }],
            opacity: visible ? 1 : 0,
          },
        ]}>
        <Text style={styles.badgeText} allowFontScaling={false}>
          {label}
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: 36,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  badgeWide: {
    paddingHorizontal: 5,
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
    lineHeight: 13,
  },
});
