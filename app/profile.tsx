import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  View,
  Image,
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import { supabase } from '@/lib/supabase';
import { fetchMyManagedProperties, type ManagedProperty } from '@/lib/propertyManagers';

type RowColors = { border: string; iconBg: string; textColor: string; subText: string };

/**
 * Property managers: "Properties I manage" — each property with its landlord. Tapping a row
 * opens the property. Hidden until the property-managers migration has been applied.
 */
function ManagedPropertiesSection({ colors, cardBg }: { colors: RowColors; cardBg: string }) {
  const router = useRouter();
  const [items, setItems] = useState<ManagedProperty[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notSetUp, setNotSetUp] = useState(false);

  useFocusEffect(
    React.useCallback(() => {
      let active = true;
      fetchMyManagedProperties().then((result) => {
        if (!active) return;
        setItems(result.properties);
        setNotSetUp(result.notSetUp);
        setLoaded(true);
      });
      return () => {
        active = false;
      };
    }, [])
  );

  if (!loaded || notSetUp) return null;

  return (
    <>
      <ThemedText style={[styles.sectionTitle, { color: colors.subText }]}>Properties I manage</ThemedText>
      <View style={[styles.card, styles.sectionGap, { backgroundColor: cardBg, borderColor: colors.border }]}>
        {items.length === 0 ? (
          <View style={styles.row}>
            <ThemedText style={[styles.fieldLabel, { color: colors.subText }]}>
              No properties yet. When a landlord assigns you, or you add a property for a landlord, it shows here.
            </ThemedText>
          </View>
        ) : (
          items.map((item, index) => (
            <TouchableOpacity
              key={item.propertyId}
              style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}
              onPress={() => router.push(`/property-detail?id=${item.propertyId}` as any)}
              accessibilityRole="button"
              accessibilityLabel={`${item.label}, landlord ${item.landlordName || 'unknown'}`}
            >
              <View style={[styles.rowIcon, { backgroundColor: colors.iconBg }]}>
                <MaterialCommunityIcons name="home-outline" size={18} color={colors.textColor} />
              </View>
              <View style={styles.rowBody}>
                <ThemedText style={[styles.fieldValue, { color: colors.textColor }]} numberOfLines={1}>
                  {item.label}
                </ThemedText>
                <ThemedText style={[styles.fieldLabel, { color: colors.subText }]} numberOfLines={1}>
                  {[`Landlord: ${item.landlordName || item.landlordEmail || 'Unknown'}`, item.area].filter(Boolean).join(' · ')}
                </ThemedText>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={20} color={colors.subText} />
            </TouchableOpacity>
          ))
        )}
      </View>
    </>
  );
}

/** One labelled row: icon · label/value (or input). Module-level so inputs keep focus while typing. */
function Row({
  icon,
  label,
  children,
  first,
  colors,
}: {
  icon: string;
  label: string;
  children: React.ReactNode;
  first?: boolean;
  colors: RowColors;
}) {
  return (
    <View
      style={[styles.row, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
      <View style={[styles.rowIcon, { backgroundColor: colors.iconBg }]}>
        <MaterialCommunityIcons name={icon as any} size={18} color={colors.textColor} />
      </View>
      <View style={styles.rowBody}>
        <ThemedText style={[styles.fieldLabel, { color: colors.subText }]}>{label}</ThemedText>
        {children}
      </View>
    </View>
  );
}

export default function ProfileScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, updateAvatar, updateProfile } = useAuthStore();

  const [isEditMode, setIsEditMode] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const border = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const subText = isDark ? '#9BA1A6' : '#6E7377';
  const primary = isDark ? '#FFFFFF' : '#111315';
  const onPrimary = isDark ? '#0B0B0C' : '#FFFFFF';
  const inputBg = isDark ? '#141517' : '#F7F7F8';
  const iconBg = isDark ? '#26282C' : '#F2F2F4';

  // Split stored full name into first/last on mount
  useEffect(() => {
    if (user) {
      const parts = (user.name || '').trim().split(' ');
      setFirstName(parts[0] || '');
      setLastName(parts.slice(1).join(' ') || '');
      setPhone(user.phone || '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getRoleLabel = (role: string) => {
    switch (role) {
      case 'landlord': return 'Property Owner';
      case 'tenant': return 'Tenant';
      case 'manager': return 'Property Manager';
      default: return 'User';
    }
  };

  const getInitials = () =>
    (user?.name || 'U')
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);

  const handlePickAvatar = async () => {
    if (!user) return;
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission Required', 'Please allow access to your photo library.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (result.canceled || !result.assets[0]) return;
    setIsUploadingAvatar(true);
    try {
      const uri = result.assets[0].uri;
      const response = await fetch(uri);
      const blob = await response.blob();
      const base64: string = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      const binaryString = atob(base64);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
      const storagePath = `user-${user.id}/avatar.jpg`;
      const { data, error } = await supabase.storage
        .from('avatars')
        .upload(storagePath, bytes, { contentType: 'image/jpeg', upsert: true });
      if (error) { Alert.alert('Error', error.message || 'Failed to upload image.'); return; }
      const { data: urlData } = supabase.storage.from('avatars').getPublicUrl(data.path);
      const publicUrl = `${urlData.publicUrl}?t=${Date.now()}`;
      const res = await updateAvatar(publicUrl);
      if (!res.success) Alert.alert('Error', res.error || 'Failed to save profile picture.');
    } catch {
      Alert.alert('Error', 'Failed to upload image. Please try again.');
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const stripDigits = (text: string) => text.replace(/[0-9]/g, '');

  const handlePhoneChange = (text: string) => {
    const stripped = text.replace(/[^\d+]/g, '');
    setPhone(
      stripped.startsWith('+')
        ? '+' + stripped.slice(1).replace(/\+/g, '')
        : stripped.replace(/\+/g, '')
    );
  };

  const handleSave = async () => {
    if (!firstName.trim()) {
      Alert.alert('Validation', 'First name cannot be empty.');
      return;
    }
    const fullName = [firstName.trim(), lastName.trim()].filter(Boolean).join(' ');
    if (/[0-9]/.test(fullName)) {
      Alert.alert('Validation', 'Name must not contain numbers.');
      return;
    }
    if (phone.trim()) {
      const digitsOnly = phone.replace(/\D/g, '');
      if (digitsOnly.length !== 10 && digitsOnly.length !== 11) {
        Alert.alert('Validation', 'Phone number must be 10 digits or 11 digits with country code.');
        return;
      }
    }
    setIsSaving(true);
    const res = await updateProfile({ name: fullName, phone: phone.trim() });
    setIsSaving(false);
    if (res.success) {
      setIsEditMode(false);
    } else {
      Alert.alert('Error', res.error || 'Failed to update profile.');
    }
  };

  const handleCancel = () => {
    const { user: currentUser } = useAuthStore.getState();
    const parts = (currentUser?.name || '').trim().split(' ');
    setFirstName(parts[0] || '');
    setLastName(parts.slice(1).join(' ') || '');
    setPhone(currentUser?.phone || '');
    setIsEditMode(false);
  };

  if (!user) return null;

  const loginMethod = user.isSocialLogin
    ? `${user.socialProvider ? user.socialProvider.charAt(0).toUpperCase() + user.socialProvider.slice(1) : 'Social'} Login`
    : 'Email & Password';

  const rowColors = { border, iconBg, textColor, subText };

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.headerBtn}
          accessibilityRole="button"
          accessibilityLabel="Go back">
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>Profile</ThemedText>
        {isEditMode ? (
          <TouchableOpacity
            onPress={handleCancel}
            style={styles.headerBtn}
            disabled={isSaving}
            accessibilityRole="button"
            accessibilityLabel="Cancel editing">
            <ThemedText style={[styles.headerAction, { color: subText }]}>Cancel</ThemedText>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            onPress={() => setIsEditMode(true)}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="Edit profile">
            <ThemedText style={[styles.headerAction, { color: primary }]}>Edit</ThemedText>
          </TouchableOpacity>
        )}
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}>
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + (isEditMode ? 24 : 40) }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}>
          {/* Avatar block */}
          <View style={styles.avatarBlock}>
            <TouchableOpacity
              style={styles.avatarWrap}
              onPress={handlePickAvatar}
              disabled={isUploadingAvatar}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Change profile photo">
              {user.avatarUrl ? (
                <Image source={{ uri: user.avatarUrl }} style={styles.avatar} key={user.avatarUrl} />
              ) : (
                <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: primary }]}>
                  <ThemedText style={[styles.initials, { color: onPrimary }]}>{getInitials()}</ThemedText>
                </View>
              )}
              <View style={[styles.cameraBtn, { backgroundColor: primary, borderColor: bgColor }]}>
                {isUploadingAvatar ? (
                  <ActivityIndicator size="small" color={onPrimary} />
                ) : (
                  <MaterialCommunityIcons name="camera-outline" size={16} color={onPrimary} />
                )}
              </View>
            </TouchableOpacity>
            <ThemedText style={[styles.displayName, { color: textColor }]} numberOfLines={1}>
              {user.name || 'Your Name'}
            </ThemedText>
            <View style={[styles.roleBadge, { backgroundColor: iconBg }]}>
              <ThemedText style={[styles.roleText, { color: textColor }]}>{getRoleLabel(user.role)}</ThemedText>
            </View>
          </View>

          {/* Personal details */}
          <ThemedText style={[styles.sectionTitle, { color: subText }]}>Personal details</ThemedText>
          <View style={[styles.card, { backgroundColor: cardBg, borderColor: border }]}>
            <Row colors={rowColors} icon="account-outline" label="First name" first>
              {isEditMode ? (
                <TextInput
                  style={[styles.input, { backgroundColor: inputBg, borderColor: border, color: textColor }]}
                  value={firstName}
                  onChangeText={(t) => setFirstName(stripDigits(t))}
                  placeholder="Enter first name"
                  placeholderTextColor={subText}
                  autoCapitalize="words"
                  textContentType="givenName"
                  returnKeyType="next"
                />
              ) : (
                <ThemedText style={[styles.fieldValue, { color: firstName ? textColor : subText }]}>
                  {firstName || 'Not set'}
                </ThemedText>
              )}
            </Row>

            <Row colors={rowColors} icon="account-outline" label="Last name">
              {isEditMode ? (
                <TextInput
                  style={[styles.input, { backgroundColor: inputBg, borderColor: border, color: textColor }]}
                  value={lastName}
                  onChangeText={(t) => setLastName(stripDigits(t))}
                  placeholder="Enter last name"
                  placeholderTextColor={subText}
                  autoCapitalize="words"
                  textContentType="familyName"
                  returnKeyType="next"
                />
              ) : (
                <ThemedText style={[styles.fieldValue, { color: lastName ? textColor : subText }]}>
                  {lastName || 'Not set'}
                </ThemedText>
              )}
            </Row>

            <Row colors={rowColors} icon="phone-outline" label="Phone number">
              {isEditMode ? (
                <TextInput
                  style={[styles.input, { backgroundColor: inputBg, borderColor: border, color: textColor }]}
                  value={phone}
                  onChangeText={handlePhoneChange}
                  placeholder="e.g. 4165551234 or +14165551234"
                  placeholderTextColor={subText}
                  keyboardType="phone-pad"
                  textContentType="telephoneNumber"
                />
              ) : (
                <ThemedText style={[styles.fieldValue, { color: user.phone ? textColor : subText }]}>
                  {user.phone || 'Not set'}
                </ThemedText>
              )}
            </Row>

            {/* Email — always locked */}
            <Row colors={rowColors} icon="email-outline" label="Email address">
              <View style={styles.lockedRow}>
                <ThemedText style={[styles.fieldValue, styles.flex, { color: textColor }]} numberOfLines={1}>
                  {user.email}
                </ThemedText>
                <MaterialCommunityIcons name="lock-outline" size={16} color={subText} accessibilityLabel="Cannot change" />
              </View>
            </Row>
          </View>
          <ThemedText style={[styles.footnote, { color: subText }]}>
            {isEditMode
              ? 'Email address cannot be changed. Contact support at support@aaralink.com or +1 (800) 000-0000.'
              : 'Your email address is used to sign in and cannot be changed.'}
          </ThemedText>

          {/* Property managers: their properties and landlords */}
          {user.role === 'manager' && <ManagedPropertiesSection colors={rowColors} cardBg={cardBg} />}

          {/* Account */}
          <ThemedText style={[styles.sectionTitle, { color: subText }]}>Account</ThemedText>
          <View style={[styles.card, { backgroundColor: cardBg, borderColor: border }]}>
            <Row colors={rowColors} icon="shield-account-outline" label="Account type" first>
              <ThemedText style={[styles.fieldValue, { color: textColor }]}>{getRoleLabel(user.role)}</ThemedText>
            </Row>
            <Row colors={rowColors} icon="login-variant" label="Login method">
              <ThemedText style={[styles.fieldValue, { color: textColor }]}>{loginMethod}</ThemedText>
            </Row>
          </View>
        </ScrollView>

        {/* Save / Cancel footer */}
        {isEditMode && (
          <View
            style={[
              styles.footer,
              { borderTopColor: border, backgroundColor: bgColor, paddingBottom: insets.bottom + 12 },
            ]}>
            <TouchableOpacity
              style={[styles.cancelBtn, { borderColor: border, backgroundColor: cardBg }]}
              onPress={handleCancel}
              disabled={isSaving}
              accessibilityRole="button">
              <ThemedText style={[styles.cancelBtnText, { color: textColor }]}>Cancel</ThemedText>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.saveBtn, { backgroundColor: primary, opacity: isSaving ? 0.7 : 1 }]}
              onPress={handleSave}
              disabled={isSaving}
              accessibilityRole="button">
              {isSaving ? (
                <ActivityIndicator color={onPrimary} size="small" />
              ) : (
                <ThemedText style={[styles.saveBtnText, { color: onPrimary }]}>Save Changes</ThemedText>
              )}
            </TouchableOpacity>
          </View>
        )}
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingBottom: 4,
  },
  headerBtn: { minWidth: 64, height: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  headerTitle: { fontSize: 17, fontWeight: '700', flex: 1, textAlign: 'center' },
  headerAction: { fontSize: 16, fontWeight: '600' },
  scroll: { paddingHorizontal: 16, paddingTop: 4 },

  avatarBlock: { alignItems: 'center', paddingTop: 8, paddingBottom: 24, gap: 8 },
  avatarWrap: { position: 'relative', marginBottom: 6 },
  avatar: { width: 104, height: 104, borderRadius: 52 },
  avatarFallback: { justifyContent: 'center', alignItems: 'center' },
  initials: { fontSize: 38, fontWeight: '700', lineHeight: 46 },
  cameraBtn: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
  },
  displayName: { fontSize: 22, fontWeight: '700', lineHeight: 28, maxWidth: '90%' },
  roleBadge: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 999 },
  roleText: { fontSize: 13, fontWeight: '600' },

  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    paddingHorizontal: 4,
    marginBottom: 8,
  },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  sectionGap: { marginBottom: 28 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14, paddingVertical: 12, minHeight: 64 },
  rowIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1 },

  fieldLabel: { fontSize: 12, fontWeight: '500', marginBottom: 2, lineHeight: 16 },
  fieldValue: { fontSize: 16, fontWeight: '500', lineHeight: 22 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, marginTop: 4 },
  lockedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footnote: { fontSize: 12, lineHeight: 17, paddingHorizontal: 4, marginTop: 8, marginBottom: 28 },

  footer: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  cancelBtn: { flex: 1, height: 50, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  cancelBtnText: { fontSize: 16, fontWeight: '600' },
  saveBtn: { flex: 2, height: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  saveBtnText: { fontSize: 16, fontWeight: '700' },
});
