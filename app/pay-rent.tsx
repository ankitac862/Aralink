import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import AppDatePicker from '@/components/AppDatePicker';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { toISODateLocal } from '@/lib/dateUtils';
import {
  fetchMyRentPayments,
  fetchTenantRentContext,
  RENT_METHOD_LABELS,
  RENT_STATUS_LABELS,
  submitRentPayment,
  type RentPayment,
  type RentPaymentMethod,
  type TenantRentContext,
} from '@/lib/rentPayments';
import { useAuthStore } from '@/store/authStore';

type PayOption = 'etransfer' | 'card' | 'other';
type OtherMethod = Extract<RentPaymentMethod, 'cash' | 'cheque' | 'other'>;
type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

const PAY_OPTIONS: { key: PayOption; icon: IconName; title: string; subtitle: string; disabled?: boolean }[] = [
  { key: 'etransfer', icon: 'bank-transfer', title: 'Interac e-Transfer', subtitle: 'Send it from your bank app' },
  { key: 'card', icon: 'credit-card-outline', title: 'Card', subtitle: 'Coming soon', disabled: true },
  { key: 'other', icon: 'cash', title: 'Paid another way', subtitle: 'Cash, cheque or something else' },
];

const OTHER_METHODS: OtherMethod[] = ['cash', 'cheque', 'other'];

/** YYYY-MM-DD → local Date (avoids the UTC "one day early" shift). */
const parseLocalDate = (value: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
};
const fmtDay = (value: string) =>
  parseLocalDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const money = (n: number) =>
  `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "1,700.50" → 1700.5; NaN when empty/invalid. */
const parseAmount = (text: string) => {
  const cleaned = text.replace(/[^0-9.]/g, '');
  return cleaned ? Number(cleaned) : NaN;
};
const amountInputOf = (n: number) => (n > 0 ? (Math.round(n * 100) / 100).toFixed(2) : '');

export default function PayRentScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const { user } = useAuthStore();

  const [context, setContext] = useState<TenantRentContext | null>(null);
  const [payments, setPayments] = useState<RentPayment[]>([]);
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [option, setOption] = useState<PayOption>('etransfer');
  const [amountText, setAmountText] = useState('');
  const [paidOn, setPaidOn] = useState(toISODateLocal(new Date()));
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [otherMethod, setOtherMethod] = useState<OtherMethod>('cash');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const subtleBg = isDark ? '#222428' : '#F2F2F4';
  const inputBg = isDark ? '#141517' : '#F7F7F8';
  const successColor = isDark ? '#34D399' : '#059669';
  const pendingColor = isDark ? '#FBBF24' : '#B45309';
  const dangerColor = isDark ? '#F87171' : '#DC2626';

  const load = useCallback(
    async (isRefresh = false) => {
      if (!user?.id) return;
      if (isRefresh) setRefreshing(true);
      try {
        const [ctx, history] = await Promise.all([
          fetchTenantRentContext(user.id, user.email),
          fetchMyRentPayments(user.id),
        ]);
        setContext(ctx);
        setPayments(history.data);
        setNotSetUp(history.notSetUp);
        // Pre-fill the amount with the rent the first time (don't overwrite what they typed).
        setAmountText(prev => prev || amountInputOf(ctx?.rentAmount || 0));
      } catch (error) {
        console.error('Error loading pay rent screen:', error);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user?.id, user?.email]
  );

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    []
  );

  const monthTotals = useMemo(() => {
    const prefix = toISODateLocal(new Date()).slice(0, 7);
    let approved = 0;
    let awaiting = 0;
    payments.forEach(p => {
      const amount = Number(p.amount) || 0;
      if (p.status === 'submitted') awaiting += amount;
      else if (p.status === 'approved' && p.paid_on.startsWith(prefix)) approved += amount;
    });
    return { approved, awaiting };
  }, [payments]);

  const handleCopy = async () => {
    if (!context?.etransferEmail) return;
    await Clipboard.setStringAsync(context.etransferEmail);
    setCopied(true);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  const submit = async (method: Exclude<RentPaymentMethod, 'card'>, date: string) => {
    const amount = parseAmount(amountText);
    if (!Number.isFinite(amount) || amount <= 0) {
      Alert.alert('Enter an amount', 'Enter how much you paid.');
      return;
    }
    setSubmitting(true);
    const result = await submitRentPayment({
      amount,
      paidOn: date,
      method,
      note,
      propertyId: context?.propertyId,
    });
    setSubmitting(false);
    if (result.error) {
      if (result.notSetUp) setNotSetUp(true);
      Alert.alert('Could not send', result.error);
      return;
    }
    Alert.alert(
      'Sent for approval',
      'Your landlord will confirm the payment once it arrives. It shows as paid after they approve it.'
    );
    setNote('');
    setPaidOn(toISODateLocal(new Date()));
    setAmountText(amountInputOf(context?.rentAmount || 0));
    load();
  };

  const handleEtransferSent = () => {
    const amount = parseAmount(amountText);
    if (!Number.isFinite(amount) || amount <= 0) {
      Alert.alert('Enter an amount', 'Enter how much you sent.');
      return;
    }
    Alert.alert(
      'Did you send it?',
      `Confirm you sent ${money(amount)} by e-Transfer today${context?.etransferEmail ? ` to ${context.etransferEmail}` : ''}.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: "Yes, I've sent it", onPress: () => submit('etransfer', toISODateLocal(new Date())) },
      ]
    );
  };

  // ── Render helpers (functions, not nested components) ───────────────────────

  const renderAmountInput = (label: string) => (
    <View style={styles.field}>
      <ThemedText style={[styles.fieldLabel, { color: secondaryTextColor }]}>{label}</ThemedText>
      <View style={[styles.amountBox, { backgroundColor: inputBg, borderColor }]}>
        <ThemedText style={[styles.amountPrefix, { color: secondaryTextColor }]}>$</ThemedText>
        <TextInput
          style={[styles.amountInput, { color: textColor }]}
          value={amountText}
          onChangeText={setAmountText}
          keyboardType="decimal-pad"
          placeholder="0.00"
          placeholderTextColor={secondaryTextColor}
          accessibilityLabel={label}
          returnKeyType="done"
        />
      </View>
    </View>
  );

  const renderSubmitButton = (label: string, onPress: () => void) => {
    const disabled = submitting || notSetUp;
    return (
      <TouchableOpacity
        style={[styles.primaryBtn, { backgroundColor: primaryColor, opacity: disabled ? 0.5 : 1 }]}
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityState={{ disabled, busy: submitting }}
      >
        {submitting ? (
          <ActivityIndicator color={onPrimaryColor} />
        ) : (
          <ThemedText style={[styles.primaryBtnText, { color: onPrimaryColor }]}>{label}</ThemedText>
        )}
      </TouchableOpacity>
    );
  };

  const renderEtransferPanel = () => (
    <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
      <ThemedText style={[styles.fieldLabel, { color: secondaryTextColor }]}>Send an Interac e-Transfer to</ThemedText>
      {context?.etransferEmail ? (
        <View style={[styles.payToRow, { backgroundColor: inputBg, borderColor }]}>
          <ThemedText style={[styles.payToEmail, { color: textColor }]} numberOfLines={1} selectable>
            {context.etransferEmail}
          </ThemedText>
          <TouchableOpacity
            style={[styles.copyBtn, { borderColor }]}
            onPress={handleCopy}
            accessibilityRole="button"
            accessibilityLabel={copied ? 'Email copied' : 'Copy e-Transfer email'}
          >
            <MaterialCommunityIcons name={copied ? 'check' : 'content-copy'} size={16} color={textColor} />
            <ThemedText style={[styles.copyBtnText, { color: textColor }]}>{copied ? 'Copied' : 'Copy'}</ThemedText>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={[styles.hint, { backgroundColor: subtleBg }]}>
          <MaterialCommunityIcons name="information-outline" size={18} color={secondaryTextColor} />
          <ThemedText style={[styles.hintText, { color: secondaryTextColor }]}>
            Your landlord hasn&apos;t added e-Transfer details yet. Message them to ask where to send it.
          </ThemedText>
        </View>
      )}

      {renderAmountInput('Amount sent')}

      <ThemedText style={[styles.helpText, { color: secondaryTextColor }]}>
        Add your {context?.roomLabel ? context.roomLabel.toLowerCase() : 'address'} in the e-Transfer message so your
        landlord can match it.
      </ThemedText>

      {renderSubmitButton("I've sent it", handleEtransferSent)}
    </View>
  );

  const renderOtherPanel = () => (
    <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
      {renderAmountInput('Amount paid')}

      <View style={styles.field}>
        <ThemedText style={[styles.fieldLabel, { color: secondaryTextColor }]}>Date paid</ThemedText>
        <TouchableOpacity
          style={[styles.inputRow, { backgroundColor: inputBg, borderColor }]}
          onPress={() => setShowDatePicker(true)}
          accessibilityRole="button"
          accessibilityLabel={`Date paid, ${fmtDay(paidOn)}`}
        >
          <MaterialCommunityIcons name="calendar-blank-outline" size={18} color={secondaryTextColor} />
          <ThemedText style={[styles.inputRowText, { color: textColor }]}>{fmtDay(paidOn)}</ThemedText>
        </TouchableOpacity>
        <AppDatePicker
          visible={showDatePicker}
          value={paidOn}
          maximumDate={new Date()}
          onConfirm={date => {
            setPaidOn(toISODateLocal(date));
            setShowDatePicker(false);
          }}
          onCancel={() => setShowDatePicker(false)}
          title="Date paid"
        />
      </View>

      <View style={styles.field}>
        <ThemedText style={[styles.fieldLabel, { color: secondaryTextColor }]}>How did you pay?</ThemedText>
        <View style={styles.chips}>
          {OTHER_METHODS.map(m => {
            const active = otherMethod === m;
            return (
              <TouchableOpacity
                key={m}
                style={[
                  styles.chip,
                  active ? { backgroundColor: primaryColor, borderColor: primaryColor } : { backgroundColor: cardBgColor, borderColor },
                ]}
                onPress={() => setOtherMethod(m)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <ThemedText style={[styles.chipText, { color: active ? onPrimaryColor : textColor }]}>
                  {RENT_METHOD_LABELS[m]}
                </ThemedText>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={styles.field}>
        <ThemedText style={[styles.fieldLabel, { color: secondaryTextColor }]}>Note (optional)</ThemedText>
        <TextInput
          style={[styles.noteInput, { backgroundColor: inputBg, borderColor, color: textColor }]}
          value={note}
          onChangeText={setNote}
          placeholder="e.g. Cheque #104, handed over on move-in"
          placeholderTextColor={secondaryTextColor}
          multiline
          maxLength={300}
          accessibilityLabel="Note for your landlord"
        />
      </View>

      {renderSubmitButton('Submit for approval', () => submit(otherMethod, paidOn))}
    </View>
  );

  const renderHistory = () => (
    <>
      <ThemedText style={[styles.sectionHeading, { color: textColor }]}>Your payments</ThemedText>
      {payments.length === 0 ? (
        <View style={[styles.card, styles.emptyCard, { backgroundColor: cardBgColor, borderColor }]}>
          <MaterialCommunityIcons name="receipt-text-outline" size={28} color={secondaryTextColor} />
          <ThemedText style={[styles.emptyText, { color: secondaryTextColor }]}>No payments recorded yet</ThemedText>
        </View>
      ) : (
        <View style={[styles.card, styles.listCard, { backgroundColor: cardBgColor, borderColor }]}>
          {payments.map((p, index) => {
            const statusColor =
              p.status === 'approved' ? successColor : p.status === 'rejected' ? dangerColor : pendingColor;
            return (
              <View
                key={p.id}
                style={[styles.historyRow, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor }]}
                accessible
                accessibilityLabel={`${money(p.amount)}, ${RENT_METHOD_LABELS[p.method]}, ${fmtDay(p.paid_on)}, ${RENT_STATUS_LABELS[p.status]}`}
              >
                <View style={styles.historyMain}>
                  <ThemedText style={[styles.historyAmount, { color: textColor }]}>{money(p.amount)}</ThemedText>
                  <ThemedText style={[styles.historyMeta, { color: secondaryTextColor }]}>
                    {RENT_METHOD_LABELS[p.method]} · {fmtDay(p.paid_on)}
                  </ThemedText>
                  {p.status === 'rejected' && !!p.review_note && (
                    <ThemedText style={[styles.historyNote, { color: secondaryTextColor }]}>
                      Landlord: {p.review_note}
                    </ThemedText>
                  )}
                </View>
                <View style={[styles.statusPill, { backgroundColor: subtleBg }]}>
                  <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
                  <ThemedText style={[styles.statusText, { color: textColor }]}>{RENT_STATUS_LABELS[p.status]}</ThemedText>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </>
  );

  // ── Screen ──────────────────────────────────────────────────────────────────

  let body: ReactNode;
  if (loading) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={primaryColor} />
      </View>
    );
  } else if (!context) {
    body = (
      <View style={styles.center}>
        <MaterialCommunityIcons name="home-outline" size={36} color={secondaryTextColor} />
        <ThemedText style={[styles.emptyTitle, { color: textColor }]}>No active home yet</ThemedText>
        <ThemedText style={[styles.emptyText, { color: secondaryTextColor, textAlign: 'center' }]}>
          Once your landlord adds you to a home, you can pay rent here.
        </ThemedText>
      </View>
    );
  } else {
    body = (
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={primaryColor} />}
      >
        {notSetUp && (
          <View style={[styles.hint, styles.banner, { backgroundColor: subtleBg }]}>
            <MaterialCommunityIcons name="information-outline" size={18} color={secondaryTextColor} />
            <ThemedText style={[styles.hintText, { color: secondaryTextColor }]}>
              Payments aren&apos;t set up yet. Please check back soon.
            </ThemedText>
          </View>
        )}

        {/* Summary */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <ThemedText style={[styles.overline, { color: secondaryTextColor }]} numberOfLines={1}>
            {[context.propertyLabel, context.roomLabel].filter(Boolean).join(' · ')}
          </ThemedText>
          <ThemedText style={[styles.rentLabel, { color: secondaryTextColor }]}>Monthly rent</ThemedText>
          <ThemedText style={[styles.rentAmount, { color: textColor }]}>
            {context.rentAmount > 0 ? money(context.rentAmount) : '—'}
          </ThemedText>
          <View style={[styles.statsRow, { borderTopColor: borderColor }]}>
            <View style={styles.stat}>
              <ThemedText style={[styles.statLabel, { color: secondaryTextColor }]}>Paid this month</ThemedText>
              <ThemedText style={[styles.statValue, { color: textColor }]}>{money(monthTotals.approved)}</ThemedText>
            </View>
            <View style={[styles.statDivider, { backgroundColor: borderColor }]} />
            <View style={styles.stat}>
              <ThemedText style={[styles.statLabel, { color: secondaryTextColor }]}>Awaiting approval</ThemedText>
              <ThemedText style={[styles.statValue, { color: monthTotals.awaiting > 0 ? pendingColor : textColor }]}>
                {money(monthTotals.awaiting)}
              </ThemedText>
            </View>
          </View>
        </View>

        {/* Method */}
        <ThemedText style={[styles.sectionHeading, { color: textColor }]}>How do you want to pay?</ThemedText>
        <View style={[styles.card, styles.listCard, { backgroundColor: cardBgColor, borderColor }]}>
          {PAY_OPTIONS.map((o, index) => {
            const active = option === o.key;
            return (
              <TouchableOpacity
                key={o.key}
                style={[
                  styles.optionRow,
                  index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor },
                  o.disabled && { opacity: 0.5 },
                ]}
                onPress={() => setOption(o.key)}
                disabled={o.disabled}
                accessibilityRole="radio"
                accessibilityState={{ checked: active, disabled: !!o.disabled }}
                accessibilityLabel={`${o.title}, ${o.subtitle}`}
              >
                <View style={[styles.optionIcon, { backgroundColor: subtleBg }]}>
                  <MaterialCommunityIcons name={o.icon} size={20} color={textColor} />
                </View>
                <View style={styles.optionText}>
                  <ThemedText style={[styles.optionTitle, { color: textColor }]}>{o.title}</ThemedText>
                  <ThemedText style={[styles.optionSubtitle, { color: secondaryTextColor }]}>{o.subtitle}</ThemedText>
                </View>
                <MaterialCommunityIcons
                  name={active ? 'radiobox-marked' : 'radiobox-blank'}
                  size={22}
                  color={active ? textColor : secondaryTextColor}
                />
              </TouchableOpacity>
            );
          })}
        </View>

        {option === 'etransfer' ? renderEtransferPanel() : option === 'other' ? renderOtherPanel() : null}

        {renderHistory()}
      </ScrollView>
    );
  }

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      <View style={[styles.header, { paddingTop: insets.top + 4, borderBottomColor: borderColor }]}>
        <TouchableOpacity
          style={styles.headerIconBtn}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>Pay rent</ThemedText>
        <View style={styles.headerIconBtn} />
      </View>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {body}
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
    paddingHorizontal: 6,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerIconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1, fontSize: 18, fontWeight: '700', textAlign: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 32 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16, paddingTop: 16 },

  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginBottom: 12 },
  listCard: { paddingVertical: 0 },
  emptyCard: { alignItems: 'center', gap: 8, paddingVertical: 28 },
  banner: { marginBottom: 12 },

  overline: { fontSize: 12, lineHeight: 16, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  rentLabel: { fontSize: 14, lineHeight: 20, marginTop: 10 },
  rentAmount: { fontSize: 32, lineHeight: 40, fontWeight: '800', letterSpacing: -0.5 },
  statsRow: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, marginTop: 14, paddingTop: 14 },
  stat: { flex: 1, gap: 4 },
  statLabel: { fontSize: 13, lineHeight: 18 },
  statValue: { fontSize: 17, lineHeight: 22, fontWeight: '700' },
  statDivider: { width: StyleSheet.hairlineWidth, marginHorizontal: 16 },

  sectionHeading: { fontSize: 18, lineHeight: 24, fontWeight: '700', marginTop: 12, marginBottom: 10 },

  optionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 12 },
  optionIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  optionText: { flex: 1, minWidth: 0 },
  optionTitle: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  optionSubtitle: { fontSize: 13, lineHeight: 18, marginTop: 1 },

  field: { marginTop: 14 },
  fieldLabel: { fontSize: 13, lineHeight: 18, fontWeight: '600', marginBottom: 8 },
  payToRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 14,
    paddingRight: 6,
    minHeight: 52,
  },
  payToEmail: { flex: 1, fontSize: 16, fontWeight: '600' },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  copyBtnText: { fontSize: 14, fontWeight: '600' },
  hint: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderRadius: 12, padding: 12 },
  hintText: { flex: 1, fontSize: 14, lineHeight: 20 },
  helpText: { fontSize: 13, lineHeight: 18, marginTop: 10 },
  amountBox: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 52 },
  amountPrefix: { fontSize: 18, fontWeight: '600', marginRight: 4 },
  amountInput: { flex: 1, fontSize: 18, fontWeight: '600', paddingVertical: 12 },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 48 },
  inputRowText: { fontSize: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 40, paddingHorizontal: 16, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 14, fontWeight: '600' },
  noteInput: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 80, fontSize: 15, textAlignVertical: 'top' },
  primaryBtn: { minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  primaryBtnText: { fontSize: 16, fontWeight: '700' },

  historyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  historyMain: { flex: 1, minWidth: 0 },
  historyAmount: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  historyMeta: { fontSize: 13, lineHeight: 18, marginTop: 1 },
  historyNote: { fontSize: 13, lineHeight: 18, marginTop: 4, fontStyle: 'italic' },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { fontSize: 12, fontWeight: '600' },

  emptyTitle: { fontSize: 17, fontWeight: '700', marginTop: 4 },
  emptyText: { fontSize: 14, lineHeight: 20 },
});
