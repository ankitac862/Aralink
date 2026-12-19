/**
 * Property Detail: who runs this property.
 * - Owner (landlord): "Property manager" card — Assign / Change / Remove, by name + email of an
 *   existing Property Manager account. One manager per property.
 * - Manager: read-only "Landlord" card.
 * Hidden while loading, on error, or until the property-managers migration has been applied.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import {
  assignPropertyManager,
  fetchPropertyPeople,
  looksLikeEmail,
  removePropertyManager,
  type PersonRef,
  type PropertyPeople,
} from '@/lib/propertyManagers';

function palette(isDark: boolean) {
  return {
    cardBg: isDark ? '#1A1B1E' : '#FFFFFF',
    borderColor: isDark ? '#26282C' : '#E5E5E7',
    textColor: isDark ? '#FFFFFF' : '#111315',
    secondary: isDark ? '#9BA1A6' : '#6E7377',
    inputBg: isDark ? '#141517' : '#F7F7F8',
    subtleBg: isDark ? '#26282C' : '#F2F2F4',
    primary: isDark ? '#FFFFFF' : '#111315',
    onPrimary: isDark ? '#0B0B0C' : '#FFFFFF',
  };
}

function initials(person: PersonRef): string {
  const source = person.name?.trim() || person.email?.trim() || '?';
  const parts = source.split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : source.slice(0, 2);
  return letters.toUpperCase();
}

// ── Assign / change sheet (module level so its state survives re-renders) ─────

interface AssignSheetProps {
  visible: boolean;
  propertyId: string;
  isChange: boolean;
  onClose: () => void;
  onAssigned: () => void;
}

function AssignManagerSheet({ visible, propertyId, isChange, onClose, onAssigned }: AssignSheetProps) {
  const c = palette(useColorScheme() === 'dark');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Fresh form every time the sheet opens.
  useEffect(() => {
    if (visible) {
      setName('');
      setEmail('');
      setError(null);
      setSaving(false);
    }
  }, [visible]);

  const submit = async () => {
    if (!name.trim()) {
      setError("Enter the manager's name.");
      return;
    }
    if (!looksLikeEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }
    setError(null);
    setSaving(true);
    const result = await assignPropertyManager(propertyId, name, email);
    setSaving(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    onAssigned();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheet, { backgroundColor: c.cardBg }]}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>
            <View style={styles.headerRow}>
              <View style={styles.flex}>
                <ThemedText style={[styles.heading, { color: c.textColor }]}>
                  {isChange ? 'Change manager' : 'Assign manager'}
                </ThemedText>
                <ThemedText style={[styles.hint, { color: c.secondary }]}>
                  They need an Aaralink Property Manager account. Enter the name and email they signed up with.
                </ThemedText>
              </View>
              <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
                <MaterialCommunityIcons name="close" size={22} color={c.textColor} />
              </TouchableOpacity>
            </View>

            <ThemedText style={[styles.label, { color: c.secondary }]}>Name</ThemedText>
            <TextInput
              style={[styles.input, { backgroundColor: c.inputBg, borderColor: c.borderColor, color: c.textColor }]}
              value={name}
              onChangeText={setName}
              placeholder="Full name"
              placeholderTextColor={c.secondary}
              autoCapitalize="words"
              autoCorrect={false}
              textContentType="name"
              accessibilityLabel="Manager name"
            />

            <ThemedText style={[styles.label, { color: c.secondary }]}>Email</ThemedText>
            <TextInput
              style={[styles.input, { backgroundColor: c.inputBg, borderColor: c.borderColor, color: c.textColor }]}
              value={email}
              onChangeText={setEmail}
              placeholder="name@example.com"
              placeholderTextColor={c.secondary}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              accessibilityLabel="Manager email"
            />

            {!!error && (
              <View style={styles.errorRow} accessibilityLiveRegion="polite">
                <MaterialCommunityIcons name="alert-circle-outline" size={16} color={c.textColor} />
                <ThemedText style={[styles.errorText, { color: c.textColor }]}>{error}</ThemedText>
              </View>
            )}

            <TouchableOpacity
              style={[styles.primaryBtn, { backgroundColor: c.primary, opacity: saving ? 0.6 : 1 }]}
              onPress={submit}
              disabled={saving}
              accessibilityRole="button"
              accessibilityState={{ busy: saving, disabled: saving }}
            >
              {saving ? (
                <ActivityIndicator color={c.onPrimary} />
              ) : (
                <ThemedText style={[styles.primaryText, { color: c.onPrimary }]}>Assign</ThemedText>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Card ─────────────────────────────────────────────────────────────────────

interface PropertyPeopleCardProps {
  propertyId: string;
  style?: StyleProp<ViewStyle>;
}

export function PropertyPeopleCard({ propertyId, style }: PropertyPeopleCardProps) {
  const c = palette(useColorScheme() === 'dark');
  const [people, setPeople] = useState<PropertyPeople | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    const result = await fetchPropertyPeople(propertyId);
    setPeople(result.people);
  }, [propertyId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (!people) return null;

  const manager = people.manager;

  const confirmRemove = () => {
    if (!manager) return;
    const who = manager.name || manager.email || 'This manager';
    Alert.alert('Remove manager?', `${who} will no longer be able to manage this property.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          setRemoving(true);
          const { error } = await removePropertyManager(propertyId);
          setRemoving(false);
          if (error) {
            Alert.alert('Could not remove', error);
            return;
          }
          load();
        },
      },
    ]);
  };

  const handleAssigned = () => {
    setSheetOpen(false);
    load();
    Alert.alert('Manager assigned', 'They can now see and manage this property. We let them know.');
  };

  const renderPerson = (person: PersonRef, role: string) => (
    <View style={styles.personRow} accessible accessibilityLabel={`${role}: ${person.name || person.email || ''}`}>
      <View style={[styles.avatar, { backgroundColor: c.subtleBg }]}>
        <ThemedText style={[styles.avatarText, { color: c.textColor }]}>{initials(person)}</ThemedText>
      </View>
      <View style={styles.flex}>
        <ThemedText style={[styles.personName, { color: c.textColor }]} numberOfLines={1}>
          {person.name || person.email || 'Unnamed'}
        </ThemedText>
        {!!person.email && !!person.name && (
          <ThemedText style={[styles.personMeta, { color: c.secondary }]} numberOfLines={1}>
            {person.email}
          </ThemedText>
        )}
      </View>
    </View>
  );

  // Manager's view: who owns this property.
  if (!people.isOwner) {
    return (
      <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.borderColor }, style]}>
        <ThemedText style={[styles.title, { color: c.textColor }]}>Landlord</ThemedText>
        {people.landlord ? renderPerson(people.landlord, 'Landlord') : null}
        <View style={styles.noteRow}>
          <MaterialCommunityIcons name="account-tie-outline" size={16} color={c.secondary} />
          <ThemedText style={[styles.note, { color: c.secondary }]}>You manage this property.</ThemedText>
        </View>
      </View>
    );
  }

  // Owner's view: the manager, with Assign / Change / Remove.
  return (
    <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.borderColor }, style]}>
      <ThemedText style={[styles.title, { color: c.textColor }]}>Property manager</ThemedText>

      {manager ? (
        <>
          {renderPerson(manager, 'Property manager')}
          <View style={styles.actions}>
            <TouchableOpacity
              style={[styles.secondaryBtn, { borderColor: c.borderColor }]}
              onPress={() => setSheetOpen(true)}
              disabled={removing}
              accessibilityRole="button"
              accessibilityLabel="Change property manager"
            >
              <MaterialCommunityIcons name="account-switch-outline" size={18} color={c.textColor} />
              <ThemedText style={[styles.secondaryText, { color: c.textColor }]}>Change</ThemedText>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.secondaryBtn, { borderColor: c.borderColor }, removing && styles.disabled]}
              onPress={confirmRemove}
              disabled={removing}
              accessibilityRole="button"
              accessibilityLabel="Remove property manager"
              accessibilityState={{ busy: removing, disabled: removing }}
            >
              {removing ? (
                <ActivityIndicator size="small" color={c.textColor} />
              ) : (
                <MaterialCommunityIcons name="account-remove-outline" size={18} color={c.textColor} />
              )}
              <ThemedText style={[styles.secondaryText, { color: c.textColor }]}>Remove</ThemedText>
            </TouchableOpacity>
          </View>
        </>
      ) : (
        <>
          <ThemedText style={[styles.subtitle, { color: c.secondary }]}>
            No manager assigned. A manager can handle tenants, leases, rent and maintenance for this property.
          </ThemedText>
          <TouchableOpacity
            style={[styles.secondaryBtn, { borderColor: c.borderColor }]}
            onPress={() => setSheetOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Assign a property manager"
          >
            <MaterialCommunityIcons name="account-plus-outline" size={18} color={c.textColor} />
            <ThemedText style={[styles.secondaryText, { color: c.textColor }]}>Assign manager</ThemedText>
          </TouchableOpacity>
        </>
      )}

      <AssignManagerSheet
        visible={sheetOpen}
        propertyId={propertyId}
        isChange={!!manager}
        onClose={() => setSheetOpen(false)}
        onAssigned={handleAssigned}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginVertical: 8, gap: 10 },
  title: { fontSize: 16, fontWeight: '700' },
  subtitle: { fontSize: 13, lineHeight: 18 },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 14, fontWeight: '700' },
  personName: { fontSize: 15, fontWeight: '600' },
  personMeta: { fontSize: 13, marginTop: 2 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  note: { fontSize: 13 },
  actions: { flexDirection: 'row', gap: 10 },
  secondaryBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, borderRadius: 10, borderWidth: 1 },
  secondaryText: { fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.6 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '92%' },
  sheetContent: { padding: 20, paddingBottom: 36, gap: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 8 },
  heading: { fontSize: 20, fontWeight: '700' },
  hint: { fontSize: 13, lineHeight: 18, marginTop: 4 },
  closeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -8, marginRight: -10 },
  label: { fontSize: 13, fontWeight: '600', marginTop: 8 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 48, fontSize: 16 },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 6 },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18 },
  primaryBtn: { minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  primaryText: { fontSize: 16, fontWeight: '700' },
});
