/**
 * Property Detail → "Rent payments": the Interac e-Transfer email tenants of this property
 * send rent to (shown on their Pay rent screen). Self-contained: loads and saves
 * properties.etransfer_email directly, independent of the property edit mode.
 * Hidden entirely until the rent-payments migration has been applied.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { fetchPropertyEtransferEmail, updatePropertyEtransferEmail } from '@/lib/rentPayments';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function PropertyEtransferCard({ propertyId }: { propertyId: string }) {
  const colorScheme = useColorScheme();
  const [email, setEmail] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [notSetUp, setNotSetUp] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const isDark = colorScheme === 'dark';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const subtleBg = isDark ? '#222428' : '#F2F2F4';
  const inputBg = isDark ? '#141517' : '#F7F7F8';

  const load = useCallback(async () => {
    const result = await fetchPropertyEtransferEmail(propertyId);
    setEmail(result.email);
    setNotSetUp(result.notSetUp);
    setLoaded(true);
  }, [propertyId]);

  useEffect(() => {
    load();
  }, [load]);

  const openEditor = () => {
    setDraft(email || '');
    setEditing(true);
  };

  const save = async () => {
    const value = draft.trim();
    if (value && !EMAIL_RE.test(value)) {
      Alert.alert('Check the email', 'Enter a valid email address, or leave it empty.');
      return;
    }
    setSaving(true);
    const result = await updatePropertyEtransferEmail(propertyId, value || null);
    setSaving(false);
    if (result.error) {
      Alert.alert('Could not save', result.error);
      return;
    }
    setEmail(value || null);
    setEditing(false);
  };

  if (!loaded || notSetUp) return null;

  return (
    <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
      <ThemedText style={[styles.title, { color: textColor }]}>Rent payments</ThemedText>
      <ThemedText style={[styles.subtitle, { color: secondaryTextColor }]}>
        Tenants of this property send Interac e-Transfers here. You approve each payment before it counts as income.
      </ThemedText>

      <TouchableOpacity
        style={[styles.row, { backgroundColor: subtleBg }]}
        onPress={openEditor}
        accessibilityRole="button"
        accessibilityLabel={email ? `e-Transfer email, ${email}. Edit` : 'Add e-Transfer email'}
      >
        <MaterialCommunityIcons name="bank-transfer" size={20} color={textColor} />
        <View style={styles.rowText}>
          <ThemedText style={[styles.rowLabel, { color: secondaryTextColor }]}>e-Transfer email</ThemedText>
          <ThemedText style={[styles.rowValue, { color: email ? textColor : secondaryTextColor }]} numberOfLines={1}>
            {email || 'Not set — tap to add'}
          </ThemedText>
        </View>
        <MaterialCommunityIcons name={email ? 'pencil-outline' : 'plus'} size={20} color={secondaryTextColor} />
      </TouchableOpacity>

      <Modal visible={editing} transparent animationType="fade" onRequestClose={() => setEditing(false)}>
        <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalCard, { backgroundColor: cardBgColor }]}>
            <ThemedText style={[styles.modalTitle, { color: textColor }]}>e-Transfer email</ThemedText>
            <ThemedText style={[styles.modalText, { color: secondaryTextColor }]}>
              The email registered for Interac e-Transfer at your bank. Tenants see it on their Pay rent screen.
            </ThemedText>
            <TextInput
              style={[styles.input, { backgroundColor: inputBg, borderColor, color: textColor }]}
              value={draft}
              onChangeText={setDraft}
              placeholder="you@example.com"
              placeholderTextColor={secondaryTextColor}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              accessibilityLabel="e-Transfer email"
            />
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.btn, styles.btnOutline, { borderColor }]}
                onPress={() => setEditing(false)}
                accessibilityRole="button"
              >
                <ThemedText style={[styles.btnText, { color: textColor }]}>Cancel</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: primaryColor, opacity: saving ? 0.6 : 1 }]}
                onPress={save}
                disabled={saving}
                accessibilityRole="button"
              >
                {saving ? (
                  <ActivityIndicator color={onPrimaryColor} />
                ) : (
                  <ThemedText style={[styles.btnText, { color: onPrimaryColor }]}>Save</ThemedText>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginVertical: 8, gap: 10 },
  title: { fontSize: 16, fontWeight: '700' },
  subtitle: { fontSize: 13, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 12, paddingHorizontal: 14, minHeight: 60 },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { fontSize: 12, lineHeight: 16 },
  rowValue: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  modalCard: { borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 18, fontWeight: '700' },
  modalText: { fontSize: 14, lineHeight: 20, marginTop: 6 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 48, fontSize: 16, marginTop: 14 },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  btn: { flex: 1, minHeight: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  btnOutline: { borderWidth: 1 },
  btnText: { fontSize: 15, fontWeight: '700' },
});
