/**
 * Rent payments tenants reported (e-Transfer / outside the app) that are waiting for the
 * landlord or property manager to confirm. Approve → paid rent income in Accounting;
 * Not received → tenant is told, nothing reaches Accounting.
 *
 * Renders nothing while loading, when there is nothing to verify, or when the
 * rent-payments migration hasn't been applied yet.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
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
import {
  fetchPaymentsToVerify,
  RENT_METHOD_LABELS,
  reviewRentPayment,
  type RentPaymentToVerify,
} from '@/lib/rentPayments';
import { useAuthStore } from '@/store/authStore';

interface Props {
  /** Only this tenant's payments (tenant detail ledger). Omit for all properties. */
  tenantRecordId?: string;
  /** Called after a payment is approved or rejected, e.g. to reload transactions. */
  onReviewed?: () => void;
  /** Inside another card (no own card chrome). */
  embedded?: boolean;
}

const parseLocalDate = (value: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
};
const fmtDay = (value: string) =>
  parseLocalDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const money = (n: number) =>
  `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function RentPaymentsToVerify({ tenantRecordId, onReviewed, embedded = false }: Props) {
  const colorScheme = useColorScheme();
  const { user } = useAuthStore();
  const [items, setItems] = useState<RentPaymentToVerify[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<RentPaymentToVerify | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const isDark = colorScheme === 'dark';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const pendingColor = isDark ? '#FBBF24' : '#B45309';
  const dangerColor = isDark ? '#F87171' : '#DC2626';
  const inputBg = isDark ? '#141517' : '#F7F7F8';

  const load = useCallback(async () => {
    if (!user?.id) return;
    const result = await fetchPaymentsToVerify(user.id, { tenantRecordId });
    setItems(result.notSetUp ? [] : result.data);
  }, [user?.id, tenantRecordId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const finish = (id: string) => {
    setItems(prev => prev.filter(p => p.id !== id));
    onReviewed?.();
  };

  const approve = (item: RentPaymentToVerify) => {
    Alert.alert(
      `Approve ${money(item.amount)}?`,
      `Only approve once you can see ${item.tenantName}'s payment in your bank. It will be added to Accounting as rent income.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Approve',
          onPress: async () => {
            setBusyId(item.id);
            const result = await reviewRentPayment(item.id, true);
            setBusyId(null);
            if (result.error) {
              Alert.alert('Could not approve', result.error);
              load();
              return;
            }
            finish(item.id);
          },
        },
      ]
    );
  };

  const confirmReject = async () => {
    if (!rejecting) return;
    const item = rejecting;
    setBusyId(item.id);
    const result = await reviewRentPayment(item.id, false, rejectNote);
    setBusyId(null);
    setRejecting(null);
    setRejectNote('');
    if (result.error) {
      Alert.alert('Could not update', result.error);
      load();
      return;
    }
    finish(item.id);
  };

  if (items.length === 0) return null;

  return (
    <View style={embedded ? styles.embedded : [styles.card, { backgroundColor: cardBgColor, borderColor }]}>
      <View style={styles.header}>
        <View style={[styles.headerDot, { backgroundColor: pendingColor }]} />
        <ThemedText style={[styles.title, { color: textColor }]}>
          {items.length === 1 ? '1 rent payment to verify' : `${items.length} rent payments to verify`}
        </ThemedText>
      </View>
      <ThemedText style={[styles.subtitle, { color: secondaryTextColor }]}>
        Check your bank first. Approved payments are added to Accounting as rent income.
      </ThemedText>

      {items.map((item, index) => {
        const busy = busyId === item.id;
        return (
          <View
            key={item.id}
            style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor }]}
          >
            <View style={styles.rowTop}>
              <View style={styles.rowMain}>
                <ThemedText style={[styles.name, { color: textColor }]} numberOfLines={1}>
                  {item.tenantName}
                </ThemedText>
                <ThemedText style={[styles.meta, { color: secondaryTextColor }]} numberOfLines={1}>
                  {item.placeLabel}
                </ThemedText>
                <ThemedText style={[styles.meta, { color: secondaryTextColor }]} numberOfLines={1}>
                  {RENT_METHOD_LABELS[item.method]} · paid {fmtDay(item.paid_on)}
                </ThemedText>
              </View>
              <ThemedText style={[styles.amount, { color: textColor }]}>{money(item.amount)}</ThemedText>
            </View>
            {!!item.note && (
              <ThemedText style={[styles.note, { color: secondaryTextColor }]} numberOfLines={3}>
                “{item.note}”
              </ThemedText>
            )}
            <View style={styles.actions}>
              <TouchableOpacity
                style={[styles.btn, styles.btnOutline, { borderColor }]}
                onPress={() => {
                  setRejectNote('');
                  setRejecting(item);
                }}
                disabled={!!busyId}
                accessibilityRole="button"
                accessibilityLabel={`Mark ${money(item.amount)} from ${item.tenantName} as not received`}
              >
                <ThemedText style={[styles.btnText, { color: textColor }]}>Not received</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: primaryColor, opacity: busyId && !busy ? 0.5 : 1 }]}
                onPress={() => approve(item)}
                disabled={!!busyId}
                accessibilityRole="button"
                accessibilityLabel={`Approve ${money(item.amount)} from ${item.tenantName}`}
                accessibilityState={{ busy }}
              >
                {busy ? (
                  <ActivityIndicator color={onPrimaryColor} />
                ) : (
                  <>
                    <MaterialCommunityIcons name="check" size={18} color={onPrimaryColor} />
                    <ThemedText style={[styles.btnText, { color: onPrimaryColor }]}>Approve</ThemedText>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        );
      })}

      {/* Not received → optional note for the tenant */}
      <Modal visible={!!rejecting} transparent animationType="fade" onRequestClose={() => setRejecting(null)}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.modalCard, { backgroundColor: cardBgColor }]}>
            <ThemedText style={[styles.modalTitle, { color: textColor }]}>Payment not received?</ThemedText>
            <ThemedText style={[styles.modalText, { color: secondaryTextColor }]}>
              {rejecting
                ? `${rejecting.tenantName} will be told you couldn't find their ${money(rejecting.amount)} payment. Nothing is added to Accounting.`
                : ''}
            </ThemedText>
            <TextInput
              style={[styles.noteInput, { backgroundColor: inputBg, borderColor, color: textColor }]}
              value={rejectNote}
              onChangeText={setRejectNote}
              placeholder="Note for the tenant (optional)"
              placeholderTextColor={secondaryTextColor}
              multiline
              maxLength={300}
              accessibilityLabel="Note for the tenant"
            />
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.btn, styles.btnOutline, { borderColor }]}
                onPress={() => setRejecting(null)}
                accessibilityRole="button"
              >
                <ThemedText style={[styles.btnText, { color: textColor }]}>Cancel</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: dangerColor }]}
                onPress={confirmReject}
                disabled={!!busyId}
                accessibilityRole="button"
              >
                {busyId ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <ThemedText style={[styles.btnText, { color: '#FFFFFF' }]}>Not received</ThemedText>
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
  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginBottom: 12 },
  embedded: { marginBottom: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerDot: { width: 8, height: 8, borderRadius: 4 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: '700', flex: 1 },
  subtitle: { fontSize: 13, lineHeight: 18, marginTop: 4, marginBottom: 4 },
  row: { paddingVertical: 14 },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  rowMain: { flex: 1, minWidth: 0 },
  name: { fontSize: 15, lineHeight: 20, fontWeight: '700' },
  meta: { fontSize: 13, lineHeight: 18, marginTop: 1 },
  amount: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  note: { fontSize: 13, lineHeight: 18, marginTop: 6, fontStyle: 'italic' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 12 },
  btn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  btnOutline: { borderWidth: 1 },
  btnText: { fontSize: 15, fontWeight: '700' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  modalCard: { borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 18, fontWeight: '700' },
  modalText: { fontSize: 14, lineHeight: 20, marginTop: 6 },
  noteInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 80,
    fontSize: 15,
    marginTop: 14,
    textAlignVertical: 'top',
  },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
