import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import AppDatePicker from '@/components/AppDatePicker';
import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { endLeaseEarly } from '@/lib/supabase';

type Props = {
  visible: boolean;
  leaseId: string;
  tenantName?: string;
  propertyLabel?: string;
  /** Lease start (YYYY-MM-DD) — the earliest selectable end date when it's in the past. */
  leaseStartDate?: string | null;
  /** Lease's own end date (YYYY-MM-DD) — the early end must be before it. */
  leaseEndDate?: string | null;
  onClose: () => void;
  onDone: (result: 'ended' | 'scheduled') => void;
};

type Choice = 'today' | 'month_end' | 'custom';

const pad = (n: number) => String(n).padStart(2, '0');
const toYmd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromYmd = (s?: string | null): Date | null => {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};
const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export function EndLeaseSheet({
  visible,
  leaseId,
  tenantName,
  propertyLabel,
  leaseStartDate,
  leaseEndDate,
  onClose,
  onDone,
}: Props) {
  const colorScheme = useColorScheme();
  const insets = useSafeAreaInsets();
  const isDark = colorScheme === 'dark';

  const sheetBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const subtleBg = isDark ? '#141517' : '#F7F7F8';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const dangerColor = isDark ? '#F87171' : '#DC2626';

  const today = useMemo(() => startOfDay(new Date()), [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const monthEnd = useMemo(() => new Date(today.getFullYear(), today.getMonth() + 1, 0), [today]);

  // The early end must be before the lease's own end date (ignore open-ended 9999 dates).
  const leaseEnd = fromYmd(leaseEndDate);
  const maxDate = leaseEnd && leaseEnd.getFullYear() < 9000 ? new Date(leaseEnd.getTime() - 86400000) : undefined;
  const leaseStart = fromYmd(leaseStartDate);
  const minDate = leaseStart && leaseStart < today ? leaseStart : today;

  const monthEndAllowed = monthEnd.getTime() !== today.getTime() && (!maxDate || monthEnd <= maxDate);

  const [choice, setChoice] = useState<Choice>('today');
  const [customDate, setCustomDate] = useState<Date | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (visible) {
      setChoice('today');
      setCustomDate(null);
      setReason('');
      setSubmitting(false);
    }
  }, [visible]);

  const endDate: Date | null =
    choice === 'today' ? today : choice === 'month_end' ? monthEnd : customDate;
  const endsNow = !!endDate && endDate <= today;
  const who = tenantName?.trim() || 'The tenant';

  const handleSubmit = async () => {
    if (!endDate) {
      Alert.alert('Choose a date', 'Pick the last day of the lease.');
      return;
    }
    setSubmitting(true);
    const result = await endLeaseEarly({ leaseId, endDate: toYmd(endDate), reason });
    setSubmitting(false);
    if (!result.success) {
      Alert.alert('Could not end lease', result.error || 'Please try again.');
      return;
    }
    onDone(result.status === 'scheduled' ? 'scheduled' : 'ended');
  };

  const renderOption = (value: Choice, label: string, hint?: string) => {
    const selected = choice === value;
    return (
      <TouchableOpacity
        key={value}
        style={[styles.option, { borderColor: selected ? primaryColor : borderColor }]}
        onPress={() => {
          setChoice(value);
          if (value === 'custom') setShowPicker(true);
        }}
        accessibilityRole="radio"
        accessibilityState={{ selected }}
      >
        <View style={[styles.radio, { borderColor: selected ? primaryColor : borderColor }]}>
          {selected && <View style={[styles.radioDot, { backgroundColor: primaryColor }]} />}
        </View>
        <ThemedText style={[styles.optionLabel, { color: textColor }]}>{label}</ThemedText>
        {!!hint && <ThemedText style={[styles.optionHint, { color: secondaryTextColor }]}>{hint}</ThemedText>}
      </TouchableOpacity>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={submitting ? undefined : onClose} />
        <View style={[styles.sheet, { backgroundColor: sheetBg, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.handleWrap}>
            <View style={[styles.handle, { backgroundColor: borderColor }]} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <ThemedText style={[styles.title, { color: textColor }]}>End lease early</ThemedText>
            {(!!tenantName || !!propertyLabel) && (
              <ThemedText style={[styles.subtitle, { color: secondaryTextColor }]} numberOfLines={2}>
                {[tenantName, propertyLabel].filter(Boolean).join(' · ')}
              </ThemedText>
            )}

            <ThemedText style={[styles.sectionLabel, { color: secondaryTextColor }]}>LAST DAY OF THE LEASE</ThemedText>
            <View style={styles.options}>
              {renderOption('today', 'Today', fmt(today))}
              {monthEndAllowed && renderOption('month_end', 'End of this month', fmt(monthEnd))}
              {renderOption('custom', 'Choose a date', choice === 'custom' && customDate ? fmt(customDate) : undefined)}
            </View>

            <ThemedText style={[styles.sectionLabel, { color: secondaryTextColor }]}>REASON (OPTIONAL)</ThemedText>
            <TextInput
              style={[styles.input, { backgroundColor: subtleBg, borderColor, color: textColor }]}
              placeholder="e.g. Tenant gave notice, mutual agreement"
              placeholderTextColor={secondaryTextColor}
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={300}
            />

            {endDate && (
              <View style={[styles.note, { backgroundColor: subtleBg }]}>
                <MaterialCommunityIcons name="information-outline" size={18} color={secondaryTextColor} />
                <ThemedText style={[styles.noteText, { color: textColor }]}>
                  {endsNow
                    ? `${who} will lose access to this home right away. The lease is kept in your records as Ended.`
                    : `The lease stays active until ${fmt(endDate)}. On that day ${who} loses access automatically. You can cancel before then.`}
                </ThemedText>
              </View>
            )}

            <View style={styles.actions}>
              <TouchableOpacity
                style={[styles.button, styles.cancelButton, { borderColor }]}
                onPress={onClose}
                disabled={submitting}
              >
                <ThemedText style={[styles.buttonText, { color: textColor }]}>Cancel</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, { backgroundColor: dangerColor, opacity: endDate ? 1 : 0.5 }]}
                onPress={handleSubmit}
                disabled={submitting || !endDate}
                accessibilityLabel={endsNow ? 'End lease now' : 'Schedule lease end'}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <ThemedText style={[styles.buttonText, { color: '#FFFFFF' }]}>
                    {endsNow ? 'End lease now' : 'Schedule end'}
                  </ThemedText>
                )}
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>

      <AppDatePicker
        visible={showPicker}
        value={customDate || today}
        minimumDate={minDate}
        maximumDate={maxDate}
        title="Last day of the lease"
        onConfirm={(d) => {
          setCustomDate(startOfDay(d));
          setChoice('custom');
          setShowPicker(false);
        }}
        onCancel={() => {
          setShowPicker(false);
          if (!customDate) setChoice('today');
        }}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '90%' },
  handleWrap: { alignItems: 'center', paddingVertical: 10 },
  handle: { width: 40, height: 5, borderRadius: 3 },
  content: { paddingHorizontal: 20, paddingBottom: 8 },
  title: { fontSize: 20, fontWeight: '700' },
  subtitle: { fontSize: 14, marginTop: 4 },
  sectionLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.6, marginTop: 22, marginBottom: 10 },
  options: { gap: 8 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderRadius: 12,
  },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
  optionLabel: { fontSize: 15, fontWeight: '500', flex: 1 },
  optionHint: { fontSize: 14 },
  input: {
    minHeight: 72,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 15,
    textAlignVertical: 'top',
  },
  note: { flexDirection: 'row', gap: 10, padding: 14, borderRadius: 12, marginTop: 18 },
  noteText: { flex: 1, fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 12, marginTop: 20 },
  button: { flex: 1, minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  cancelButton: { borderWidth: 1 },
  buttonText: { fontSize: 16, fontWeight: '600' },
});
