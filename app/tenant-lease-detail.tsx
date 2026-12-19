/**
 * Tenant Lease Detail Screen
 * 
 * Allows tenant to:
 * - View lease details
 * - Download PDF
 * - See how to sign: the tenant signs outside the app and emails the signed copy to the
 *   landlord, who uploads the final lease from their side.
 * - Reject the lease
 */

import React, { useState, useCallback } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  View,
  Alert,
  ActivityIndicator,
  Linking,
  Modal,
  TextInput,
} from 'react-native';
import { useFocusEffect, useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import { fetchLeaseById, rejectLease, DbLease, supabase } from '@/lib/supabase';
import { fmtDate } from '@/lib/dateUtils';

export default function TenantLeaseDetailScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams();
  const { user } = useAuthStore();

  const [lease, setLease] = useState<DbLease | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [landlord, setLandlord] = useState<{ name: string; email: string | null } | null>(null);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const successColor = '#10b981';
  const warningColor = '#f59e0b';

  useFocusEffect(
    useCallback(() => {
      loadLease();
    }, [id])
  );

  const loadLease = async () => {
    if (!id) return;

    setIsLoading(true);
    try {
      const data = await fetchLeaseById(id as string);
      setLease(data);
      if (data?.user_id) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('full_name, email')
          .eq('id', data.user_id)
          .maybeSingle();
        setLandlord(profile ? { name: profile.full_name || 'Your landlord', email: profile.email || null } : null);
      }
    } catch (error) {
      console.error('Error loading lease:', error);
      Alert.alert('Error', 'Failed to load lease details');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDownload = async () => {
    if (!lease?.document_url) {
      Alert.alert('Error', 'No document available to download');
      return;
    }

    try {
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        // Download the file first
        const fileName = `lease_${lease.id}.pdf`;
        const fileUri = FileSystem.documentDirectory + fileName;
        
        const downloadResult = await FileSystem.downloadAsync(
          lease.document_url,
          fileUri
        );

        // Share/save the file
        await Sharing.shareAsync(downloadResult.uri);
      } else {
        // Fallback to opening in browser
        await Linking.openURL(lease.document_url);
      }
    } catch (error) {
      console.error('Error downloading lease:', error);
      Alert.alert('Error', 'Failed to download lease');
    }
  };

  const handleViewPDF = async () => {
    if (!lease?.document_url) {
      Alert.alert('Error', 'No document available');
      return;
    }

    try {
      await Linking.openURL(lease.document_url);
    } catch (error) {
      Alert.alert('Error', 'Failed to open document');
    }
  };

  const handleEmailLandlord = async () => {
    if (!landlord?.email) {
      Alert.alert('Landlord email not available', 'Reply to the lease email you received, or message your landlord in the app.');
      return;
    }
    const address = getPropertyAddress();
    const subject = encodeURIComponent(`Signed lease – ${address}`);
    const body = encodeURIComponent(
      `Hi ${landlord.name},\n\nPlease find my signed lease for ${address} attached.\n\nThanks,\n${user?.name || ''}`
    );
    const url = `mailto:${landlord.email}?subject=${subject}&body=${body}`;
    try {
      const supported = await Linking.canOpenURL(url);
      if (!supported) throw new Error('no mail app');
      await Linking.openURL(url);
    } catch {
      Alert.alert('No email app', `Email the signed lease to ${landlord.email}.`);
    }
  };

  const formatDate = (dateString: string) => fmtDate(dateString);

  const getPropertyAddress = () => {
    if (lease?.form_data?.unitAddress) {
      const addr = lease.form_data.unitAddress;
      return `${addr.unit ? `Unit ${addr.unit}, ` : ''}${addr.streetNumber} ${addr.streetName}, ${addr.city}, ${addr.province} ${addr.postalCode}`;
    }
    return 'Property Address';
  };

  const confirmReject = async () => {
    if (!rejectReason.trim()) {
      Alert.alert('Reason required', 'Please describe why you are rejecting this lease.');
      return;
    }

    setShowRejectModal(false);
    setIsProcessing(true);

    try {
      const result = await rejectLease(lease!.id, rejectReason.trim(), user!.id);
      if (result.success) {
        setRejectReason('');
        Alert.alert(
          'Lease Rejected',
          'You have rejected this lease. The landlord has been notified and may send a revised lease.',
          [{ text: 'OK', onPress: () => router.back() }]
        );
      } else {
        Alert.alert('Error', result.error || 'Failed to reject lease. Please try again.');
      }
    } catch {
      Alert.alert('Error', 'Failed to reject lease.');
    } finally {
      setIsProcessing(false);
    }
  };

  const canSign = lease?.status === 'sent';
  const isUserSigned = lease?.status === 'signed';
  const isFullySigned = lease?.status === 'signed_pending_move_in' || lease?.status === 'active';
  const isCreatedPhase =
    lease?.status === 'draft' ||
    lease?.status === 'generated' ||
    lease?.status === 'uploaded';

  if (isLoading) {
    return (
      <ThemedView style={[styles.container, styles.centerContent, { backgroundColor: bgColor }]}>
        <ActivityIndicator size="large" color={primaryColor} />
        <ThemedText style={[styles.loadingText, { color: secondaryTextColor }]}>
          Loading lease...
        </ThemedText>
      </ThemedView>
    );
  }

  if (!lease) {
    return (
      <ThemedView style={[styles.container, styles.centerContent, { backgroundColor: bgColor }]}>
        <MaterialCommunityIcons name="file-alert-outline" size={64} color={secondaryTextColor} />
        <ThemedText style={[styles.errorText, { color: textColor }]}>Lease not found</ThemedText>
        <TouchableOpacity
          style={[styles.backButton, { backgroundColor: primaryColor }]}
          onPress={() => router.back()}
        >
          <ThemedText style={[styles.backButtonText, { color: onPrimaryColor }]}>Go Back</ThemedText>
        </TouchableOpacity>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 12, borderBottomColor: borderColor }]}>
        <TouchableOpacity onPress={() => router.back()}>
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>Lease Details</ThemedText>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 100 }]}
      >
        {/* Status Banner */}
        <View
          style={[
            styles.statusBanner,
            {
              backgroundColor: isFullySigned
                ? `${successColor}20`
                : canSign
                ? `${warningColor}20`
                : isUserSigned
                ? `${warningColor}20`
                : isCreatedPhase
                ? `${primaryColor}20`
                : `${primaryColor}20`,
            },
          ]}
        >
          <MaterialCommunityIcons
            name={
              isFullySigned
                ? 'check-circle'
                : canSign
                ? 'alert-circle'
                : isUserSigned
                ? 'clock-outline'
                : isCreatedPhase
                ? 'file-document'
                : 'file-document'
            }
            size={24}
            color={
              isFullySigned
                ? successColor
                : canSign
                ? warningColor
                : isUserSigned
                ? warningColor
                : primaryColor
            }
          />
          <View style={styles.statusContent}>
            <ThemedText
              style={[
                styles.statusLabel,
                {
                  color: isFullySigned
                    ? successColor
                    : canSign
                    ? warningColor
                    : isUserSigned
                    ? warningColor
                    : primaryColor,
                },
              ]}
            >
              {isFullySigned
                ? 'Lease fully signed'
                : canSign
                ? 'Sign and email it to your landlord'
                : isUserSigned
                ? 'Waiting for landlord approval'
                : isCreatedPhase
                ? 'Lease being prepared'
                : 'Lease status'}
            </ThemedText>
            <ThemedText style={[styles.statusDate, { color: secondaryTextColor }]}>
              {isFullySigned
                ? 'Your landlord uploaded the final signed lease. This lease is complete.'
                : isUserSigned
                ? 'You have signed. The landlord still needs to countersign.'
                : canSign
                ? 'Download the lease, sign it, and email the signed copy to your landlord.'
                : isCreatedPhase
                ? 'The landlord is still preparing/finalizing this lease. You’ll be notified when it’s ready to sign.'
                : `Updated ${formatDate(lease.updated_at)}`}
            </ThemedText>
          </View>
        </View>

        {/* How to sign (signing happens outside the app) */}
        {canSign && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
            <View style={[styles.cardHeader, { borderBottomColor: borderColor }]}>
              <MaterialCommunityIcons name="draw-pen" size={20} color={primaryColor} />
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>How to sign</ThemedText>
            </View>
            {[
              'Download the lease and read it carefully.',
              'Sign it — print and sign by hand, or use a PDF app.',
              landlord?.email
                ? `Email the signed copy to ${landlord.name} (${landlord.email}), or reply to the lease email.`
                : 'Email the signed copy to your landlord, or reply to the lease email.',
              'Your landlord uploads the signed lease and you get a notification when it is complete.',
            ].map((step, i) => (
              <View key={i} style={styles.stepRow}>
                <View style={[styles.stepNumber, { backgroundColor: `${warningColor}25` }]}>
                  <ThemedText style={[styles.stepNumberText, { color: warningColor }]}>{i + 1}</ThemedText>
                </View>
                <ThemedText style={[styles.stepText, { color: textColor }]}>{step}</ThemedText>
              </View>
            ))}
          </View>
        )}

        {/* Property Info */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <View style={[styles.cardHeader, { borderBottomColor: borderColor }]}>
            <MaterialCommunityIcons name="home" size={20} color={primaryColor} />
            <ThemedText style={[styles.cardTitle, { color: textColor }]}>Property</ThemedText>
          </View>
          <View style={styles.infoRow}>
            <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>Address</ThemedText>
            <ThemedText style={[styles.infoValue, { color: textColor }]}>
              {getPropertyAddress()}
            </ThemedText>
          </View>
        </View>

        {/* Lease Terms */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <View style={[styles.cardHeader, { borderBottomColor: borderColor }]}>
            <MaterialCommunityIcons name="calendar-range" size={20} color={primaryColor} />
            <ThemedText style={[styles.cardTitle, { color: textColor }]}>Lease Term</ThemedText>
          </View>
          <View style={styles.infoRow}>
            <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>Start Date</ThemedText>
            <ThemedText style={[styles.infoValue, { color: textColor }]}>
              {formatDate(lease.effective_date || '')}
            </ThemedText>
          </View>
          {lease.expiry_date && (
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>End Date</ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                {formatDate(lease.expiry_date)}
              </ThemedText>
            </View>
          )}
          {lease.form_data?.baseRent && (
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>Monthly Rent</ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                ${lease.form_data.baseRent.toFixed(2)}
              </ThemedText>
            </View>
          )}
        </View>

        {/* Document Actions */}
        {lease.document_url && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
            <View style={[styles.cardHeader, { borderBottomColor: borderColor }]}>
              <MaterialCommunityIcons name="file-pdf-box" size={20} color={primaryColor} />
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>
                Lease Document (v{lease.version || 1})
              </ThemedText>
            </View>
            
            <View style={styles.documentActions}>
              <TouchableOpacity
                style={[styles.actionButton, { backgroundColor: `${primaryColor}20`, borderColor: primaryColor }]}
                onPress={handleViewPDF}
              >
                <MaterialCommunityIcons name="eye" size={20} color={primaryColor} />
                <ThemedText style={[styles.actionButtonText, { color: primaryColor }]}>
                  View PDF
                </ThemedText>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.actionButton, { backgroundColor: `${successColor}20`, borderColor: successColor }]}
                onPress={handleDownload}
              >
                <MaterialCommunityIcons name="download" size={20} color={successColor} />
                <ThemedText style={[styles.actionButtonText, { color: successColor }]}>
                  Download
                </ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </ScrollView>

      {/* Footer Actions */}
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16, borderTopColor: borderColor }]}>
        {canSign && (
          <>
            <TouchableOpacity
              style={[styles.primaryButton, { backgroundColor: successColor }]}
              onPress={handleDownload}
              disabled={isProcessing}
              accessibilityRole="button"
            >
              <MaterialCommunityIcons name="download" size={20} color="#fff" />
              <ThemedText style={styles.primaryButtonText}>Download Lease</ThemedText>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.secondaryButton, { borderColor }]}
              onPress={handleEmailLandlord}
              disabled={isProcessing}
              accessibilityRole="button"
            >
              <MaterialCommunityIcons name="email-outline" size={20} color={primaryColor} />
              <ThemedText style={[styles.secondaryButtonText, { color: primaryColor }]}>
                Email Signed Copy to Landlord
              </ThemedText>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.rejectButton]}
              onPress={() => setShowRejectModal(true)}
              disabled={isProcessing}
            >
              <MaterialCommunityIcons name="close-circle-outline" size={20} color="#ef4444" />
              <ThemedText style={styles.rejectButtonText}>Reject Lease</ThemedText>
            </TouchableOpacity>
          </>
        )}

        {lease?.status === 'rejected' && (
          <View style={[styles.signedBadge, { backgroundColor: '#fee2e2' }]}>
            <MaterialCommunityIcons name="close-circle" size={20} color="#ef4444" />
            <ThemedText style={[styles.signedText, { color: '#ef4444' }]}>
              You rejected this lease
            </ThemedText>
          </View>
        )}

{lease?.status === 'signed' && (
          <View style={[styles.signedBadge, { backgroundColor: `${successColor}20` }]}>
            <MaterialCommunityIcons name="check-circle" size={20} color={successColor} />
            <ThemedText style={[styles.signedText, { color: successColor }]}>
              Signed copy received — waiting for your landlord to finalize
            </ThemedText>
          </View>
        )}
        {lease?.status === 'signed_pending_move_in' && (
          <View style={[styles.signedBadge, { backgroundColor: `${successColor}20` }]}>
            <MaterialCommunityIcons name="check-circle" size={20} color={successColor} />
            <ThemedText style={[styles.signedText, { color: successColor }]}>
              Fully signed — move-in date: {formatDate(lease?.effective_date || '')}
            </ThemedText>
          </View>
        )}
        {lease?.status === 'active' && (
          <View style={[styles.signedBadge, { backgroundColor: `${successColor}20` }]}>
            <MaterialCommunityIcons name="home-variant" size={20} color={successColor} />
            <ThemedText style={[styles.signedText, { color: successColor }]}>
              Tenancy Active
            </ThemedText>
          </View>
        )}
      </View>

      {/* Reject Modal */}
      <Modal visible={showRejectModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: cardBgColor }]}>
            <ThemedText style={[styles.modalTitle, { color: textColor }]}>Reject Lease</ThemedText>
            <ThemedText style={[styles.modalMessage, { color: secondaryTextColor }]}>
              Please provide a reason for rejecting this lease. The landlord will be notified and may send a revised lease.
            </ThemedText>

            <TextInput
              style={[styles.signatureInput, { backgroundColor: bgColor, borderColor, color: textColor, height: 100, textAlignVertical: 'top', paddingTop: 12 }]}
              placeholder="e.g. Rent is too high, incorrect move-in date, terms not agreed upon…"
              placeholderTextColor={secondaryTextColor}
              value={rejectReason}
              onChangeText={setRejectReason}
              multiline
              maxLength={500}
            />

            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={[styles.modalButton, { backgroundColor: borderColor }]}
                onPress={() => {
                  setShowRejectModal(false);
                  setRejectReason('');
                }}
              >
                <ThemedText style={[styles.modalButtonText, { color: textColor }]}>Cancel</ThemedText>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.modalButton, { backgroundColor: '#ef4444' }]}
                onPress={confirmReject}
              >
                <ThemedText style={[styles.modalButtonText, { color: '#fff' }]}>Reject</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  stepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  stepNumberText: {
    fontSize: 13,
    fontWeight: '700',
  },
  stepText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
  centerContent: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    flex: 1,
    textAlign: 'center',
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
  },
  errorText: {
    fontSize: 16,
    fontWeight: '600',
    marginTop: 16,
  },
  backButton: {
    marginTop: 16,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
  },
  backButtonText: {
    color: '#fff',
    fontWeight: '600',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  statusBanner: {
    flexDirection: 'row',
    padding: 16,
    borderRadius: 12,
    gap: 12,
    alignItems: 'center',
    marginBottom: 16,
  },
  statusContent: {
    flex: 1,
  },
  statusLabel: {
    fontSize: 16,
    fontWeight: '700',
  },
  statusDate: {
    fontSize: 13,
    marginTop: 2,
  },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 16,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderBottomWidth: 1,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  infoLabel: {
    fontSize: 13,
    flex: 1,
  },
  infoValue: {
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
    textAlign: 'right',
  },
  documentActions: {
    flexDirection: 'row',
    gap: 12,
    padding: 12,
  },
  actionButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  actionButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    gap: 12,
  },
  primaryButton: {
    flexDirection: 'row',
    height: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  secondaryButton: {
    flexDirection: 'row',
    height: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  rejectButton: {
    flexDirection: 'row',
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#fca5a5',
    backgroundColor: '#fff1f2',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  rejectButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#ef4444',
  },
  signedBadge: {
    flexDirection: 'row',
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  signedText: {
    fontSize: 14,
    fontWeight: '600',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContent: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 16,
    padding: 24,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 12,
  },
  modalMessage: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 20,
  },
  signatureInput: {
    height: 48,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 16,
    fontSize: 16,
    marginBottom: 20,
  },
  modalButtons: {
    flexDirection: 'row',
    gap: 12,
  },
  modalButton: {
    flex: 1,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
});
