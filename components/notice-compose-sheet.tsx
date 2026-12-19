/**
 * Landlord / manager: write a Warning or Critical notice to one tenant (tenantRecordId) or to
 * every current tenant of a property (tenantRecordId null). Publishing also adds a bell entry
 * and sends a push to each tenant with an app account.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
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
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import {
  NOTICE_BODY_MAX,
  NOTICE_SEVERITY_LABELS,
  NOTICE_TITLE_MAX,
  publishNotice,
  type NoticeSeverity,
} from '@/lib/tenantNotices';

interface Props {
  visible: boolean;
  onClose: () => void;
  propertyId: string;
  /** tenants.id; omit / null to post to every current tenant of the property. */
  tenantRecordId?: string | null;
  tenantName?: string;
  /** Tenant's monthly rent, used by the "Rent reminder" quick fill. */
  rentAmount?: number | null;
  onSent?: () => void;
}

const SEVERITIES: { key: NoticeSeverity; icon: 'alert-outline' | 'alert-octagon-outline' }[] = [
  { key: 'warning', icon: 'alert-outline' },
  { key: 'critical', icon: 'alert-octagon-outline' },
];

export function NoticeComposeSheet({ visible, onClose, propertyId, tenantRecordId = null, tenantName, rentAmount, onSent }: Props) {
  const isDark = useColorScheme() === 'dark';
  const [severity, setSeverity] = useState<NoticeSeverity>('warning');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);

  // Fresh form every time the sheet opens.
  useEffect(() => {
    if (visible) {
      setSeverity('warning');
      setTitle('');
      setBody('');
      setSending(false);
    }
  }, [visible]);

  const cardBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondary = isDark ? '#9BA1A6' : '#6E7377';
  const primary = isDark ? '#FFFFFF' : '#111315';
  const onPrimary = isDark ? '#0B0B0C' : '#FFFFFF';
  const subtleBg = isDark ? '#222428' : '#F2F2F4';
  const inputBg = isDark ? '#141517' : '#F7F7F8';

  const forOneTenant = !!tenantRecordId;
  const who = tenantName || 'this tenant';

  const fillRentReminder = () => {
    const amount =
      rentAmount && rentAmount > 0 ? ` of $${Number(rentAmount).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '';
    setTitle('Rent overdue');
    setBody(`Your rent${amount} is overdue. Please pay as soon as possible or contact me.`);
  };

  const publish = async (t: string, b: string) => {
    setSending(true);
    const { result, error } = await publishNotice({ propertyId, tenantRecordId, severity, title: t, body: b });
    setSending(false);
    if (error || !result) {
      Alert.alert('Could not send', error || 'Please try again.');
      return;
    }
    if (!result.noticeId) {
      Alert.alert(
        'Nobody to send to',
        forOneTenant
          ? `${tenantName || 'This tenant'} hasn't created an app account yet, so nothing was posted.`
          : result.targetCount === 0
            ? 'Nobody is currently renting at this property, so nothing was posted.'
            : "None of this property's tenants have an app account yet, so nothing was posted.",
      );
      return;
    }
    Alert.alert(
      'Notice sent',
      forOneTenant
        ? `${tenantName || 'Your tenant'} will see it on their home screen.`
        : `Sent to ${result.recipients.length} of ${result.targetCount} ${result.targetCount === 1 ? 'tenant' : 'tenants'}.`,
    );
    onSent?.();
    onClose();
  };

  const send = () => {
    const t = title.trim();
    const b = body.trim();
    if (!t) {
      Alert.alert('Add a title', 'Give the notice a short title.');
      return;
    }
    if (!b) {
      Alert.alert('Add a message', 'Write what your tenants need to know.');
      return;
    }
    if (severity === 'critical') {
      Alert.alert('Send critical notice?', 'It shows in red at the top of their home screen until they hide it.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Send', style: 'destructive', onPress: () => publish(t, b) },
      ]);
      return;
    }
    publish(t, b);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheet, { backgroundColor: cardBg }]}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <View style={styles.headerRow}>
              <View style={styles.flex}>
                <ThemedText style={[styles.heading, { color: textColor }]}>
                  {forOneTenant ? 'Send notice' : 'Post to all tenants'}
                </ThemedText>
                <ThemedText style={[styles.audience, { color: secondary }]}>
                  {forOneTenant ? `To ${who}` : 'Everyone currently renting at this property'}
                </ThemedText>
              </View>
              <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
                <MaterialCommunityIcons name="close" size={22} color={textColor} />
              </TouchableOpacity>
            </View>

            <ThemedText style={[styles.label, { color: secondary }]}>Severity</ThemedText>
            <View style={[styles.segment, { backgroundColor: subtleBg }]} accessibilityRole="radiogroup">
              {SEVERITIES.map(({ key, icon }) => {
                const selected = severity === key;
                return (
                  <TouchableOpacity
                    key={key}
                    style={[styles.segmentItem, selected && { backgroundColor: primary }]}
                    onPress={() => setSeverity(key)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={NOTICE_SEVERITY_LABELS[key]}
                  >
                    <MaterialCommunityIcons name={icon} size={18} color={selected ? onPrimary : textColor} />
                    <ThemedText style={[styles.segmentText, { color: selected ? onPrimary : textColor }]}>
                      {NOTICE_SEVERITY_LABELS[key]}
                    </ThemedText>
                  </TouchableOpacity>
                );
              })}
            </View>
            <ThemedText style={[styles.hint, { color: secondary }]}>
              {severity === 'critical' ? 'Shown in red at the top of the home screen.' : 'Shown in amber on the home screen.'}{' '}
              It stays until the tenant hides it.
            </ThemedText>

            {forOneTenant && (
              <TouchableOpacity
                style={[styles.chip, { borderColor }]}
                onPress={fillRentReminder}
                accessibilityRole="button"
                accessibilityLabel="Fill in a rent reminder"
              >
                <MaterialCommunityIcons name="cash-clock" size={16} color={textColor} />
                <ThemedText style={[styles.chipText, { color: textColor }]}>Rent reminder</ThemedText>
              </TouchableOpacity>
            )}

            <View style={styles.labelRow}>
              <ThemedText style={[styles.label, { color: secondary }]}>Title</ThemedText>
              <ThemedText style={[styles.counter, { color: secondary }]}>
                {title.length}/{NOTICE_TITLE_MAX}
              </ThemedText>
            </View>
            <TextInput
              style={[styles.input, { backgroundColor: inputBg, borderColor, color: textColor }]}
              value={title}
              onChangeText={setTitle}
              maxLength={NOTICE_TITLE_MAX}
              placeholder={forOneTenant ? 'e.g. Rent overdue' : 'e.g. Water shut off Friday'}
              placeholderTextColor={secondary}
              accessibilityLabel="Title"
            />

            <View style={styles.labelRow}>
              <ThemedText style={[styles.label, { color: secondary }]}>Message</ThemedText>
              <ThemedText style={[styles.counter, { color: secondary }]}>
                {body.length}/{NOTICE_BODY_MAX}
              </ThemedText>
            </View>
            <TextInput
              style={[styles.input, styles.textarea, { backgroundColor: inputBg, borderColor, color: textColor }]}
              value={body}
              onChangeText={setBody}
              maxLength={NOTICE_BODY_MAX}
              multiline
              textAlignVertical="top"
              placeholder={forOneTenant ? 'What do they need to know?' : 'e.g. Water will be off from 9am to 12pm for repairs.'}
              placeholderTextColor={secondary}
              accessibilityLabel="Message"
            />

            <TouchableOpacity
              style={[styles.sendBtn, { backgroundColor: primary, opacity: sending ? 0.6 : 1 }]}
              onPress={send}
              disabled={sending}
              accessibilityRole="button"
              accessibilityState={{ busy: sending, disabled: sending }}
            >
              {sending ? (
                <ActivityIndicator color={onPrimary} />
              ) : (
                <ThemedText style={[styles.sendText, { color: onPrimary }]}>
                  {forOneTenant ? 'Send notice' : 'Post notice'}
                </ThemedText>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '92%' },
  content: { padding: 20, paddingBottom: 36, gap: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 8 },
  heading: { fontSize: 20, fontWeight: '700' },
  audience: { fontSize: 14, marginTop: 2 },
  closeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -8, marginRight: -10 },
  label: { fontSize: 13, fontWeight: '600', marginTop: 8 },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  counter: { fontSize: 12 },
  segment: { flexDirection: 'row', borderRadius: 12, padding: 4, gap: 4 },
  segmentItem: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 9 },
  segmentText: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 13, lineHeight: 18 },
  chip: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, minHeight: 44, marginTop: 4 },
  chipText: { fontSize: 14, fontWeight: '600' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 48, fontSize: 16 },
  textarea: { minHeight: 120, paddingTop: 12, paddingBottom: 12 },
  sendBtn: { minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  sendText: { fontSize: 16, fontWeight: '700' },
});
