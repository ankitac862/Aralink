/**
 * Lease Detail Screen
 * 
 * Displays detailed lease information including:
 * - Lease status and metadata
 * - View/Download document
 * - Send to tenant (if not sent)
 * - Document version history
 */

import React, { useCallback, useRef, useState } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  View,
  Alert,
  ActivityIndicator,
  Linking,
  RefreshControl,
} from 'react-native';
import { useFocusEffect, useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import {
  fetchLeaseById,
  DbLease,
  updateLeaseInDb,
  uploadLeaseDocument,
  addTenantToProperty,
  supabase,
  resolveLeaseRecipientEmail,
  convertApplicantToTenant,
  resetLeaseForEditing,
  deleteLeaseWithCleanup,
  replaceLeaseDocument,
  isLeaseFullySigned,
  cancelLeaseEarlyEnd,
  fetchManagedPropertyIds,
} from '@/lib/supabase';
import { startUploadSignedLease } from '@/utils/uploadSignedLease';
import { LeaseManageDialog, LeaseManageAction } from '@/components/lease-manage-dialog';
import { EndLeaseSheet } from '@/components/end-lease-sheet';
import * as DocumentPicker from 'expo-document-picker';
import { fmtDate, fmtDateTime } from '@/lib/dateUtils';
import {
  sendLeaseToTenant,
  getLeaseDocumentVersions,
  LeaseDocument,
} from '@/services/lease-generation-service';

export default function LeaseDetailScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id: leaseId } = useLocalSearchParams<{ id: string }>();
  
  const { user } = useAuthStore();
  
  const [lease, setLease] = useState<DbLease | null>(null);
  const [documents, setDocuments] = useState<LeaseDocument[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [manageDialog, setManageDialog] = useState<{
    visible: boolean;
    action: LeaseManageAction;
    isLoading: boolean;
  }>({ visible: false, action: 'delete', isLoading: false });
  const isPickingFileRef = useRef(false);
  const [showEndLeaseSheet, setShowEndLeaseSheet] = useState(false);
  // Property manager of this lease's property: same lease actions as the landlord.
  const [managesProperty, setManagesProperty] = useState(false);

  const handleCancelScheduledEnd = () => {
    if (!lease) return;
    Alert.alert(
      'Keep this lease?',
      'The scheduled early end will be cancelled and the lease continues as normal. The tenant will be notified.',
      [
        { text: 'Not now', style: 'cancel' },
        {
          text: 'Keep lease',
          onPress: async () => {
            setIsProcessing(true);
            const result = await cancelLeaseEarlyEnd(lease.id);
            setIsProcessing(false);
            if (!result.success) {
              Alert.alert('Could not cancel', result.error || 'Please try again.');
              return;
            }
            loadLease();
          },
        },
      ]
    );
  };

  const handleUploadFinalSignature = () => {
    if (user?.role !== 'landlord' && !managesProperty) {
      Alert.alert('Not allowed', 'Only the landlord or property manager can upload the final signed lease.');
      return;
    }
    if (!lease || !user?.id) return;
    startUploadSignedLease({
      leaseId: lease.id,
      userId: user.id,
      setBusy: setIsProcessing,
      onDone: loadLease,
    });
  };

  const handleConvertToTenant = async () => {
    if (!lease) return;
    setIsProcessing(true);
    try {
      // Fast path: the lease already points at an existing tenant record
      // (e.g. an offline-signed lease uploaded for a tenant who is already
      // assigned to this property). No applicant conversion needed — make
      // sure the property link is active, then activate the lease.
      if (lease.tenant_id) {
        const { data: linkedTenant } = await supabase
          .from('tenants')
          .select('id')
          .eq('id', lease.tenant_id)
          .maybeSingle();
        if (linkedTenant) {
          const { data: existingLink } = await supabase
            .from('tenant_property_links')
            .select('id, status')
            .eq('tenant_id', lease.tenant_id)
            .eq('property_id', lease.property_id)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (existingLink && existingLink.status !== 'active') {
            await supabase
              .from('tenant_property_links')
              .update({ status: 'active', updated_at: new Date().toISOString() })
              .eq('id', existingLink.id);
          } else if (!existingLink) {
            await supabase.from('tenant_property_links').insert({
              tenant_id: lease.tenant_id,
              property_id: lease.property_id,
              unit_id: lease.unit_id || null,
              status: 'active',
              created_via: 'lease_creation',
              created_by_user_id: user!.id,
              link_start_date: lease.effective_date || new Date().toISOString().split('T')[0],
              updated_at: new Date().toISOString(),
            });
          }
          await updateLeaseInDb(lease.id, { status: 'active' });
          Alert.alert('Success', 'Lease activated — the tenancy is now in effect.');
          loadLease();
          return;
        }
      }

      // Resolve target email: prefer form_data, fallback to application
      let targetTenantEmail = lease.form_data?.tenantEmails?.[0];
      let applicantUserId: string | null = null;

      if (!targetTenantEmail && lease.application_id) {
        const { data: a } = await supabase
          .from('applications')
          .select('applicant_email, user_id')
          .eq('id', lease.application_id)
          .single();
        if (a) {
          targetTenantEmail = a.applicant_email;
          applicantUserId = a.user_id;
        }
      }

      if (!targetTenantEmail) {
        throw new Error('Cannot convert: no tenant email found on lease.');
      }

      // Resolve user_id from email if not already known
      if (!applicantUserId) {
        const { data: prof } = await supabase
          .from('profiles')
          .select('id')
          .eq('email', targetTenantEmail)
          .maybeSingle();
        applicantUserId = prof?.id ?? null;
      }

      // Find existing tenant record by email OR by user_id
      let existingTenantId: string | null = lease.tenant_id ?? null;
      if (!existingTenantId) {
        const { data: tnt } = await supabase
          .from('tenants')
          .select('id')
          .eq('email', targetTenantEmail)
          .maybeSingle();
        existingTenantId = tnt?.id ?? null;
      }

      // If still no tenant record, create one (Applicant → Tenant conversion)
      if (!existingTenantId) {
        const tenantNameParts = (lease.form_data?.tenantNames?.[0] || 'New Tenant').split(' ');
        const first = tenantNameParts[0];
        const last = tenantNameParts.slice(1).join(' ');

        const { data: newTnt, error: createTntErr } = await supabase
          .from('tenants')
          .insert({
            first_name: first,
            last_name: last,
            email: targetTenantEmail,
            user_id: applicantUserId,
            phone: '',
          })
          .select('id')
          .single();

        if (createTntErr) throw createTntErr;
        existingTenantId = newTnt.id;
      }

      // ACCESS CONTROL (FIX 8):
      // Remove active links for ALL tenant records belonging to this user
      // so they cannot access the old property's data via RLS.
      // Records are NOT deleted — old landlord still retains their data.
      if (applicantUserId) {
        const { data: allUserTenants } = await supabase
          .from('tenants')
          .select('id')
          .eq('user_id', applicantUserId);

        const allTenantIds = (allUserTenants || []).map((t: any) => t.id);
        const oldTenantIds = allTenantIds.filter((id: string) => id !== existingTenantId);

        if (oldTenantIds.length > 0) {
          // Revoke active property links (access control — no data deleted)
          await supabase
            .from('tenant_property_links')
            .update({ status: 'removed', link_end_date: new Date().toISOString(), updated_at: new Date().toISOString() })
            .in('tenant_id', oldTenantIds)
            .eq('status', 'active');

          // Mark old tenant records as inactive
          await supabase
            .from('tenants')
            .update({ status: 'inactive', updated_at: new Date().toISOString() })
            .in('id', oldTenantIds)
            .eq('status', 'active');
        }
      } else if (existingTenantId) {
        // Fallback: deactivate only the known tenant record's old links
        await supabase
          .from('tenant_property_links')
          .update({ status: 'removed', link_end_date: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('tenant_id', existingTenantId)
          .eq('status', 'active');
      }

      // Assign tenant to new property
      await addTenantToProperty({
        landlordUserId: user!.id,
        propertyId: lease.property_id,
        tenantEmail: targetTenantEmail,
        tenantName: lease.form_data?.tenantNames?.[0] || 'Tenant',
        unitId: lease.unit_id || undefined,
        linkStartDate: lease.effective_date || new Date().toISOString(),
      });

      // Mark lease as active
      await updateLeaseInDb(lease.id, { status: 'active', tenant_id: existingTenantId ?? undefined });

      Alert.alert('Success', 'Tenant activated successfully for this property!');
      loadLease();
    } catch (error: any) {
      console.error('Error converting to tenant:', error);
      Alert.alert('Error', error.message || 'Failed to convert to tenant.');
    } finally {
      setIsProcessing(false);
    }
  };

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
  const dangerOutlineColor = isDark ? '#F87171' : '#DC2626';

  useFocusEffect(
    useCallback(() => {
      if (leaseId) loadLease();
    }, [leaseId])
  );

  const loadLease = async () => {
    if (!leaseId) return;
    
    setIsLoading(true);
    try {
      console.log('📄 Loading lease with ID:', leaseId);
      console.log('👤 Current user ID:', user?.id);
      
      const [leaseData, docsData] = await Promise.all([
        fetchLeaseById(leaseId),
        getLeaseDocumentVersions(leaseId),
      ]);
      
      console.log('📄 Lease data received:', leaseData ? 'Found' : 'NULL');
      if (leaseData) {
        console.log('📄 Lease details:', {
          id: leaseData.id,
          status: leaseData.status,
          user_id: leaseData.user_id,
          tenant_id: leaseData.tenant_id,
        });
      }
      
      setLease(leaseData);
      setDocuments(docsData);

      // Landlords never manage properties, so this stays false for them.
      if (leaseData?.property_id && user?.role === 'manager' && user?.id) {
        const managedIds = await fetchManagedPropertyIds(user.id);
        setManagesProperty(managedIds.includes(leaseData.property_id));
      } else {
        setManagesProperty(false);
      }

      if (!leaseData) {
        Alert.alert('Error', 'Lease not found. You may not have permission to view this lease.');
      }
    } catch (error) {
      console.error('❌ Error loading lease:', error);
      Alert.alert('Error', 'Failed to load lease details: ' + (error instanceof Error ? error.message : 'Unknown error'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await loadLease();
    setIsRefreshing(false);
  };

  const handleViewDocument = async () => {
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

  const handleSendLease = async () => {
    if (!lease?.document_url) {
      Alert.alert('Error', 'No document to send. Generate or upload a document first.');
      return;
    }

    setIsSending(true);
    const resolved = await resolveLeaseRecipientEmail(lease);
    setIsSending(false);

    if (!resolved.email) {
      Alert.alert(
        'Missing Email',
        'Could not find a recipient email. Link this lease to an application, add a tenant email in the lease form, or ensure the tenant record has an email.'
      );
      return;
    }

    const tenantEmail = resolved.email;
    const recipientUserId = resolved.userId || undefined;

    const isResend = lease?.status === 'sent';

    Alert.alert(
      isResend ? 'Send Reminder' : 'Send Lease',
      isResend
        ? `Send a reminder to ${tenantEmail}?`
        : `Send this lease to ${tenantEmail}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: isResend ? 'Remind' : 'Send',
          onPress: async () => {
            setIsSending(true);
            try {
              const result = await sendLeaseToTenant(leaseId!, {
                tenantEmail,
                recipientUserId,
                propertyId: lease.property_id,
                applicationId: lease.application_id,
                tenantId: lease.tenant_id,
              });

              if (result.success) {
                Alert.alert(
                  'Lease sent',
                  result.emailSent
                    ? `The lease was emailed to ${tenantEmail}. When they email back the signed copy, tap "Upload Signed Lease".`
                    : `The tenant can see the lease in the app, but the email to ${tenantEmail} could not be delivered${result.emailWarning ? ` (${result.emailWarning})` : ''}.`,
                );
                loadLease();
              } else {
                Alert.alert('Error', result.error || 'Failed to send lease');
              }
            } catch (error) {
              Alert.alert('Error', 'Failed to send lease');
            } finally {
              setIsSending(false);
            }
          },
        },
      ]
    );
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'draft': return secondaryTextColor;
      case 'generated': return primaryColor;
      case 'uploaded': return primaryColor;
      case 'sent': return successColor;
      case 'signed': return successColor;
      case 'rejected': return '#ef4444';
      default: return secondaryTextColor;
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'draft': return 'Draft';
      case 'generated': return 'Generated (v1)';
      case 'uploaded': return 'Uploaded (v1)';
      case 'sent': return 'Sent to Tenant';
      case 'signed': return 'Tenant Signed (v2) — Awaiting Your Countersign';
      case 'signed_pending_move_in': return 'Fully Signed (v3) — Ready to Activate';
      case 'active': return 'Active Tenancy';
      case 'terminated': return 'Terminated';
      case 'rejected': return 'Rejected by Tenant';
      default: return status;
    }
  };

  const handleDeleteLease = () => {
    if (!lease) return;
    setManageDialog({ visible: true, action: 'delete', isLoading: false });
  };

  const handleReplaceLease = () => {
    if (!lease) return;
    setManageDialog({ visible: true, action: 'replace', isLoading: false });
  };

  const handleConfirmManage = async () => {
    if (!lease || !user?.id) return;
    const { action } = manageDialog;

    if (action === 'delete') {
      setManageDialog(d => ({ ...d, isLoading: true }));
      const result = await deleteLeaseWithCleanup(lease, user.id);
      setManageDialog(d => ({ ...d, isLoading: false, visible: false }));
      if (result.success) {
        Alert.alert('Deleted', isLeaseFullySigned(lease.status) ? 'Lease archived and deleted.' : 'The lease has been deleted.', [
          { text: 'OK', onPress: () => router.back() },
        ]);
      } else {
        Alert.alert('Delete Failed', result.error ?? 'Something went wrong. Please try again.');
      }
      return;
    }

    // replace — open picker while dialog is still visible (avoids modal dismiss animation race)
    if (isPickingFileRef.current) return;
    isPickingFileRef.current = true;
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
      if (picked.canceled) return;

      setManageDialog(d => ({ ...d, isLoading: true }));
      try {
        const result = await replaceLeaseDocument(lease, picked.assets[0].uri, user.id);
        setManageDialog(d => ({ ...d, isLoading: false, visible: false }));
        if (result.success) {
          Alert.alert('Replaced', 'The lease document has been replaced.');
          loadLease();
        } else {
          Alert.alert('Replace Failed', result.error ?? 'Something went wrong. Please try again.');
        }
      } catch (e) {
        setManageDialog(d => ({ ...d, isLoading: false, visible: false }));
        Alert.alert('Replace Failed', 'An unexpected error occurred. Please try again.');
      }
    } finally {
      isPickingFileRef.current = false;
    }
  };

  const handleEditAndResend = async () => {
    if (!lease) return;
    Alert.alert(
      'Edit & Resend',
      'This will reset the lease to draft so you can upload a revised document and resend to the tenant. Continue?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Continue',
          onPress: async () => {
            setIsProcessing(true);
            try {
              await resetLeaseForEditing(lease.id);
              await loadLease(); // Reloads with draft status — landlord can now upload and send
            } catch (e: any) {
              Alert.alert('Error', e.message || 'Failed to reset lease.');
            } finally {
              setIsProcessing(false);
            }
          },
        },
      ]
    );
  };

  const handleUploadDraftDocument = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: 'application/pdf',
        copyToCacheDirectory: true,
      });

      if (result.canceled) return;

      setIsProcessing(true);

      const uploadResult = await uploadLeaseDocument(
        result.assets[0].uri,
        lease!.id,
        user!.id
      );

      if (uploadResult.success) {
        await updateLeaseInDb(lease!.id, {
          status: 'uploaded',
          document_url: uploadResult.url,
          version: 1,
        });
        Alert.alert('Uploaded', 'New document uploaded. You can now send it to the tenant.');
        loadLease();
      } else {
        Alert.alert('Error', uploadResult.error || 'Failed to upload document.');
      }
    } catch {
      Alert.alert('Error', 'Failed to upload document.');
    } finally {
      setIsProcessing(false);
    }
  };

  const formatDate = (dateString: string) => fmtDate(dateString);

  const formatDateTime = (dateString: string) => fmtDateTime(dateString);

  if (isLoading) {
    return (
      <ThemedView style={[styles.container, styles.loadingContainer, { backgroundColor: bgColor }]}>
        <ActivityIndicator size="large" color={primaryColor} />
        <ThemedText style={[styles.loadingText, { color: secondaryTextColor }]}>
          Loading lease details...
        </ThemedText>
      </ThemedView>
    );
  }

  if (!lease) {
    return (
      <ThemedView style={[styles.container, styles.loadingContainer, { backgroundColor: bgColor }]}>
        <MaterialCommunityIcons name="file-alert-outline" size={64} color={secondaryTextColor} />
        <ThemedText style={[styles.errorText, { color: textColor }]}>
          Lease not found
        </ThemedText>
        <TouchableOpacity
          style={[styles.backButton, { backgroundColor: primaryColor }]}
          onPress={() => router.back()}
        >
          <ThemedText style={[styles.backButtonText, { color: onPrimaryColor }]}>Go Back</ThemedText>
        </TouchableOpacity>
      </ThemedView>
    );
  }

  const formData = lease.form_data;
  // The landlord who owns the lease, or the property manager of its property.
  const isOwner = lease.user_id === user?.id || managesProperty;
  const canSend = isOwner &&['generated', 'uploaded', 'sent'].includes(lease.status) && lease.document_url;

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 12, borderBottomColor: borderColor }]}>
        <TouchableOpacity onPress={() => router.back()}>
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>
          Lease Details
        </ThemedText>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />
        }
      >
        {/* Status Banner */}
        <View style={[styles.statusBanner, { backgroundColor: `${getStatusColor(lease.status)}15` }]}>
          <MaterialCommunityIcons
            name={
              lease.status === 'sent' || lease.status === 'signed'
                ? 'check-circle'
                : 'file-document-outline'
            }
            size={24}
            color={getStatusColor(lease.status)}
          />
          <View style={styles.statusContent}>
            <ThemedText style={[styles.statusLabel, { color: getStatusColor(lease.status) }]}>
              {getStatusLabel(lease.status)}
            </ThemedText>
            <ThemedText style={[styles.statusDate, { color: secondaryTextColor }]}>
              Last updated: {formatDateTime(lease.updated_at)}
            </ThemedText>
          </View>
        </View>

        {/* Rejection Reason Banner */}
        {lease.status === 'rejected' && lease.rejection_reason && (
          <View style={[styles.rejectionBanner]}>
            <MaterialCommunityIcons name="alert-circle" size={20} color="#ef4444" />
            <View style={{ flex: 1 }}>
              <ThemedText style={styles.rejectionTitle}>Tenant's reason for rejection:</ThemedText>
              <ThemedText style={styles.rejectionReason}>{lease.rejection_reason}</ThemedText>
            </View>
          </View>
        )}

        {/* Early end: scheduled (lease still active) or already ended */}
        {!!lease.termination_date && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
            <View style={styles.cardHeader}>
              <MaterialCommunityIcons name="calendar-remove-outline" size={20} color={textColor} />
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>
                {lease.status === 'terminated' ? 'Ended early' : 'Ending early'}
              </ThemedText>
            </View>
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>
                {lease.status === 'terminated' ? 'Last day' : 'Ends on'}
              </ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                {formatDate(lease.termination_date)}
              </ThemedText>
            </View>
            {!!lease.termination_reason && (
              <View style={styles.infoRow}>
                <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>Reason</ThemedText>
                <ThemedText style={[styles.infoValue, { color: textColor }]}>{lease.termination_reason}</ThemedText>
              </View>
            )}
            {isOwner && lease.status !== 'terminated' && (
              <TouchableOpacity
                style={[styles.outlineButton, { borderColor }]}
                onPress={handleCancelScheduledEnd}
                disabled={isProcessing}
                accessibilityRole="button"
              >
                <ThemedText style={[styles.outlineButtonText, { color: textColor }]}>Cancel scheduled end</ThemedText>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Lease Overview */}
        {formData && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
            <View style={styles.cardHeader}>
              <MaterialCommunityIcons name="file-document-outline" size={20} color={primaryColor} />
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>
                Lease Overview
              </ThemedText>
            </View>
            
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>
                Landlord
              </ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                {formData.landlordName}
              </ThemedText>
            </View>
            
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>
                Tenant(s)
              </ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                {formData.tenantNames?.filter(Boolean).join(', ') || 'N/A'}
              </ThemedText>
            </View>
            
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>
                Property
              </ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                {formData.unitAddress ? 
                  `${formData.unitAddress.unit ? `Unit ${formData.unitAddress.unit}, ` : ''}${formData.unitAddress.streetNumber} ${formData.unitAddress.streetName}, ${formData.unitAddress.city}` 
                  : 'N/A'}
              </ThemedText>
            </View>
            
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>
                Start Date
              </ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                {formatDate(formData.tenancyStartDate)}
              </ThemedText>
            </View>
            
            <View style={styles.infoRow}>
              <ThemedText style={[styles.infoLabel, { color: secondaryTextColor }]}>
                Monthly Rent
              </ThemedText>
              <ThemedText style={[styles.infoValue, { color: textColor }]}>
                ${((formData.baseRent || 0) + (formData.parkingRent || 0) + (formData.otherServicesRent || 0)).toFixed(2)}
              </ThemedText>
            </View>
          </View>
        )}

        {/* Document Card */}
        {lease.document_url && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
            <View style={styles.cardHeader}>
              <MaterialCommunityIcons name="file-pdf-box" size={20} color="#ef4444" />
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>
                {lease.status === 'signed_pending_move_in' || lease.status === 'active'
                  ? 'Final Signed Lease'
                  : 'Lease Document'}
              </ThemedText>
            </View>

            {/* v2: tenant signed — primary action is to view/download the tenant-signed copy */}
            {lease.status === 'signed' ? (
              <>
                <TouchableOpacity
                  style={[styles.documentButton, { backgroundColor: primaryColor }]}
                  onPress={() => Linking.openURL((lease.signed_pdf_url || lease.document_url)!)}
                >
                  <MaterialCommunityIcons name="file-sign" size={20} color={onPrimaryColor} />
                  <ThemedText style={[styles.documentButtonText, { color: onPrimaryColor }]}>View / Download Signed Lease</ThemedText>
                </TouchableOpacity>
              </>
            ) : (
              /* v1 / v3+: single document button */
              <TouchableOpacity
                style={[styles.documentButton, { backgroundColor: primaryColor }]}
                onPress={handleViewDocument}
              >
                <MaterialCommunityIcons name="eye" size={20} color={onPrimaryColor} />
                <ThemedText style={[styles.documentButtonText, { color: onPrimaryColor }]}>View / Download PDF</ThemedText>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Document Versions */}
        {documents.length > 1 && (
          <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
            <View style={styles.cardHeader}>
              <MaterialCommunityIcons name="history" size={20} color={primaryColor} />
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>
                Version History
              </ThemedText>
            </View>
            
            {documents.map((doc, index) => (
              <TouchableOpacity
                key={doc.id}
                style={[styles.versionRow, { borderTopColor: borderColor }]}
                onPress={() => Linking.openURL(doc.fileUrl)}
              >
                <View style={styles.versionInfo}>
                  <ThemedText style={[styles.versionLabel, { color: textColor }]}>
                    Version {doc.version}
                    {doc.isCurrent && (
                      <ThemedText style={{ color: successColor }}> (Current)</ThemedText>
                    )}
                  </ThemedText>
                  <ThemedText style={[styles.versionMeta, { color: secondaryTextColor }]}>
                    {doc.engineUsed === 'xfa' ? 'Official Template' : doc.engineUsed === 'uploaded' ? 'Uploaded' : 'Generated'}
                    {' • '}
                    {formatDateTime(doc.createdAt)}
                  </ThemedText>
                </View>
                <MaterialCommunityIcons name="download" size={20} color={primaryColor} />
              </TouchableOpacity>
            ))}
          </View>
        )}
        {/* Footer Actions */}
        {isOwner && (
        <View style={[styles.footer, { paddingBottom: insets.bottom + 16, borderTopColor: borderColor }]}>
          {canSend && (
            <TouchableOpacity
              style={[styles.sendButton, { backgroundColor: successColor, marginBottom: 12 }]}
              onPress={handleSendLease}
              disabled={isSending || isProcessing}
            >
              {isSending ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <MaterialCommunityIcons name={lease.status === 'sent' ? "bell-ring" : "send"} size={20} color="#fff" />
                  <ThemedText style={styles.sendButtonText}>
                    {lease.status === 'sent' ? 'Send Reminder' : 'Send to Tenant'}
                  </ThemedText>
                </>
              )}
            </TouchableOpacity>
          )}
          
          {/* Final signed lease: the tenant signs outside the app and emails it back (status 'sent'),
              or uploaded a signed copy in the app (legacy 'signed'). The landlord uploads the final PDF. */}
          {(lease.status === 'sent' || lease.status === 'signed') && (user?.role === 'landlord' || managesProperty) && (
            <TouchableOpacity
              style={[styles.sendButton, { backgroundColor: '#f59e0b', marginBottom: 12 }]}
              onPress={handleUploadFinalSignature}
              disabled={isProcessing}
            >
              {isProcessing ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <MaterialCommunityIcons name="file-sign" size={20} color="#fff" />
                  <ThemedText style={styles.sendButtonText}>Upload Signed Lease</ThemedText>
                </>
              )}
            </TouchableOpacity>
          )}

          {/* Convert to Tenant: only show when lease_v2 (tenant signed) AND lease_v3 (landlord countersigned) both exist */}
          {lease.status === 'signed_pending_move_in' && (lease.version ?? 0) >= 3 && (
            <TouchableOpacity
              style={[styles.sendButton, { backgroundColor: '#10b981', marginBottom: 12 }]}
              onPress={handleConvertToTenant}
              disabled={isProcessing}
            >
              {isProcessing ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <MaterialCommunityIcons name="account-convert" size={20} color="#fff" />
                  <ThemedText style={styles.sendButtonText}>
                    {lease.tenant_id ? 'Activate Lease' : 'Convert to Tenant'}
                  </ThemedText>
                </>
              )}
            </TouchableOpacity>
          )}

          {lease.status === 'sent' && (
            <View style={[styles.sentBadge, { backgroundColor: `${successColor}15` }]}>
              <MaterialCommunityIcons name="check-circle" size={20} color={successColor} />
              <ThemedText style={[styles.sentBadgeText, { color: successColor }]}>
                Sent to tenant. When they email back the signed copy, tap "Upload Signed Lease".
              </ThemedText>
            </View>
          )}

          {/* Rejected: Edit & Resend or Delete */}
          {lease.status === 'rejected' && (
            <>
              <TouchableOpacity
                style={[styles.sendButton, { backgroundColor: primaryColor, marginBottom: 12 }]}
                onPress={handleEditAndResend}
                disabled={isProcessing}
              >
                {isProcessing ? (
                  <ActivityIndicator size="small" color={onPrimaryColor} />
                ) : (
                  <>
                    <MaterialCommunityIcons name="pencil-outline" size={20} color={onPrimaryColor} />
                    <ThemedText style={[styles.sendButtonText, { color: onPrimaryColor }]}>Edit & Resend</ThemedText>
                  </>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.sendButton, { backgroundColor: '#ef4444' }]}
                onPress={handleDeleteLease}
                disabled={isProcessing}
              >
                {isProcessing ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <>
                    <MaterialCommunityIcons name="trash-can-outline" size={20} color="#fff" />
                    <ThemedText style={styles.sendButtonText}>Delete Lease</ThemedText>
                  </>
                )}
              </TouchableOpacity>
            </>
          )}

          {/* Draft (after edit & resend reset): upload new document */}
          {lease.status === 'draft' && (
            <TouchableOpacity
              style={[styles.sendButton, { backgroundColor: warningColor, marginBottom: 12 }]}
              onPress={handleUploadDraftDocument}
              disabled={isProcessing}
            >
              {isProcessing ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <MaterialCommunityIcons name="upload" size={20} color="#fff" />
                  <ThemedText style={styles.sendButtonText}>Upload Revised Document</ThemedText>
                </>
              )}
            </TouchableOpacity>
          )}

          {/* End lease early — active or signed leases without a scheduled end */}
          {['active', 'signed_pending_move_in'].includes(lease.status) && !lease.termination_date && (
            <TouchableOpacity
              style={[styles.sendButton, styles.endLeaseButton, { borderColor: dangerOutlineColor, marginBottom: 12 }]}
              onPress={() => setShowEndLeaseSheet(true)}
              disabled={isProcessing}
              accessibilityRole="button"
              accessibilityLabel="End lease early"
            >
              <MaterialCommunityIcons name="calendar-remove-outline" size={20} color={dangerOutlineColor} />
              <ThemedText style={[styles.sendButtonText, { color: dangerOutlineColor }]}>End Lease Early</ThemedText>
            </TouchableOpacity>
          )}

          {/* Replace document — any status with a document, except terminated/rejected */}
          {!['terminated', 'rejected', 'draft'].includes(lease.status) && lease.document_url && (
            <TouchableOpacity
              style={[styles.sendButton, { backgroundColor: '#f59e0b', marginBottom: 12 }]}
              onPress={handleReplaceLease}
              disabled={isProcessing}
            >
              <MaterialCommunityIcons name="file-replace-outline" size={20} color="#fff" />
              <ThemedText style={styles.sendButtonText}>Replace Document</ThemedText>
            </TouchableOpacity>
          )}

          {/* Delete — all statuses except terminated (rejected has its own above) */}
          {!['terminated', 'rejected'].includes(lease.status) && (
            <TouchableOpacity
              style={[styles.sendButton, { backgroundColor: '#ef4444' }]}
              onPress={handleDeleteLease}
              disabled={isProcessing}
            >
              <MaterialCommunityIcons name="trash-can-outline" size={20} color="#fff" />
              <ThemedText style={styles.sendButtonText}>Delete Lease</ThemedText>
            </TouchableOpacity>
          )}
        </View>
        )}
      </ScrollView>

      <LeaseManageDialog
        visible={manageDialog.visible}
        action={manageDialog.action}
        leaseStatus={lease?.status ?? ''}
        entityName={lease?.form_data?.unitAddress
          ? `${lease.form_data.unitAddress.streetNumber} ${lease.form_data.unitAddress.streetName}`
          : undefined}
        isLoading={manageDialog.isLoading}
        onCancel={() => setManageDialog(d => ({ ...d, visible: false }))}
        onConfirm={handleConfirmManage}
      />

      <EndLeaseSheet
        visible={showEndLeaseSheet}
        leaseId={lease.id}
        tenantName={formData?.tenantNames?.filter(Boolean).join(', ')}
        propertyLabel={formData?.unitAddress
          ? `${formData.unitAddress.streetNumber} ${formData.unitAddress.streetName}`.trim()
          : undefined}
        leaseStartDate={lease.effective_date}
        leaseEndDate={lease.expiry_date}
        onClose={() => setShowEndLeaseSheet(false)}
        onDone={(result) => {
          setShowEndLeaseSheet(false);
          loadLease();
          Alert.alert(
            result === 'ended' ? 'Lease ended' : 'Lease end scheduled',
            result === 'ended'
              ? 'The tenant no longer has access to this home. The lease stays in your records.'
              : 'The lease will end automatically on the date you chose. The tenant has been notified.'
          );
        }}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 14,
  },
  errorText: {
    fontSize: 18,
    fontWeight: '600',
    marginTop: 12,
  },
  backButton: {
    marginTop: 16,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
  },
  backButtonText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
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
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
  },
  statusBanner: {
    flexDirection: 'row',
    padding: 16,
    borderRadius: 12,
    gap: 12,
    alignItems: 'center',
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
    overflow: 'hidden',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e5e7eb',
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
  documentButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 48,
    margin: 12,
    borderRadius: 10,
    gap: 8,
  },
  documentButtonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  versionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  versionInfo: {
    flex: 1,
  },
  versionLabel: {
    fontSize: 14,
    fontWeight: '500',
  },
  versionMeta: {
    fontSize: 12,
    marginTop: 2,
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 16,
    marginTop: 8,
    borderTopWidth: 1,
  },
  sendButton: {
    flexDirection: 'row',
    height: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  sendButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  endLeaseButton: {
    borderWidth: 1.5,
    backgroundColor: 'transparent',
  },
  outlineButton: {
    marginTop: 12,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outlineButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  sentBadge: {
    flexDirection: 'row',
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  sentBadgeText: {
    fontSize: 15,
    fontWeight: '600',
  },
  rejectionBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
  },
  rejectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#b91c1c',
    marginBottom: 2,
  },
  rejectionReason: {
    fontSize: 13,
    color: '#7f1d1d',
    lineHeight: 18,
  },
});
