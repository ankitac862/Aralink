/**
 * Tenant "My documents" screen (route kept as /tenant-leases so existing links still work).
 *
 * - Leases, grouped by status (pending signature, waiting on landlord, signed/active, other);
 *   tap one for the lease detail (download / reject).
 * - "From your landlord": files the landlord or manager shared with this tenant or with
 *   everyone at the property (lib/tenantDocuments.ts). Hidden until that's set up.
 */

import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  View,
  ActivityIndicator,
  Alert,
  RefreshControl,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import { fetchLeasesByTenant, DbLease } from '@/lib/supabase';
import { fmtDate } from '@/lib/dateUtils';
import {
  documentIcon,
  fetchMyDocuments,
  formatFileSize,
  openDocument,
  type MyDocument,
} from '@/lib/tenantDocuments';

export default function TenantLeasesScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();

  const [leases, setLeases] = useState<DbLease[]>([]);
  const [documents, setDocuments] = useState<MyDocument[]>([]);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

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
  const errorColor = '#ef4444';

  useEffect(() => {
    loadLeases();
  }, [user?.id]);

  useFocusEffect(
    React.useCallback(() => {
      if (user?.id) {
        loadLeases();
      }
    }, [user?.id])
  );

  const loadLeases = async () => {
    if (!user?.id) {
      console.log('⚠️ No user ID available for loading leases');
      return;
    }

    console.log('📋 [Tenant Leases] Loading leases for user:', user.id);
    setIsLoading(true);
    // Leases and shared files load side by side; one failing doesn't hide the other.
    const [leaseResult, docResult] = await Promise.allSettled([fetchLeasesByTenant(user.id), fetchMyDocuments()]);
    if (leaseResult.status === 'fulfilled') {
      const data = leaseResult.value;
      console.log('✅ [Tenant Leases] Loaded leases:', data.length);
      console.log('📄 [Tenant Leases] Lease details:', JSON.stringify(data.map(l => ({
        id: l.id,
        status: l.status,
        tenant_id: l.tenant_id,
        application_id: l.application_id
      })), null, 2));
      setLeases(data);
    } else {
      console.error('❌ [Tenant Leases] Error loading leases:', leaseResult.reason);
    }
    if (docResult.status === 'fulfilled') {
      setDocuments(docResult.value.documents);
    } else {
      console.error('❌ [Tenant Leases] Error loading documents:', docResult.reason);
    }
    setIsLoading(false);
  };

  const handleOpenDocument = async (doc: MyDocument) => {
    setOpeningId(doc.id);
    const { error } = await openDocument(doc.storage_path);
    setOpeningId(null);
    if (error) Alert.alert('Could not open', error);
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await loadLeases();
    setIsRefreshing(false);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'draft':
        return secondaryTextColor;
      case 'generated':
      case 'uploaded':
        return primaryColor;
      case 'sent':
        return warningColor;
      case 'signed':
        return warningColor;
      case 'signed_pending_move_in':
        return successColor;
      case 'active':
        return successColor;
      default:
        return secondaryTextColor;
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'draft':
        return 'file-document-outline';
      case 'generated':
      case 'uploaded':
        return 'file-document';
      case 'sent':
        return 'email-outline';
      case 'signed':
        return 'clock-outline';
      case 'signed_pending_move_in':
        return 'file-document-check';
      case 'active':
        return 'home-variant';
      default:
        return 'file-document-outline';
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'draft':
        return 'Draft';
      case 'generated':
        return 'Created';
      case 'uploaded':
        return 'Uploaded';
      case 'sent':
        return 'Sign & email to your landlord';
      case 'signed':
        return 'Waiting for landlord approval';
      case 'signed_pending_move_in':
        return 'Lease fully signed';
      case 'active':
        return 'Active';
      default:
        return status;
    }
  };

  const formatDate = (dateString: string) => fmtDate(dateString);

  const getPropertyAddress = (lease: DbLease) => {
    if (lease.form_data?.unitAddress) {
      const addr = lease.form_data.unitAddress;
      return `${addr.unit ? `Unit ${addr.unit}, ` : ''}${addr.streetNumber} ${addr.streetName}, ${addr.city}`;
    }
    return 'Property Address';
  };

  const renderLeaseCard = (lease: DbLease) => {
    const needsSignature = lease.status === 'sent';
    const awaitingLandlord = lease.status === 'signed';

    return (
      <TouchableOpacity
        key={lease.id}
        style={[
          styles.leaseCard,
          { backgroundColor: cardBgColor, borderColor },
          (needsSignature || awaitingLandlord) && { borderColor: warningColor, borderWidth: 2 },
        ]}
        onPress={() => router.push(`/tenant-lease-detail?id=${lease.id}`)}
      >
        {/* Status Badge */}
        <View style={styles.cardHeader}>
          <View style={[styles.statusBadge, { backgroundColor: `${getStatusColor(lease.status)}20` }]}>
            <MaterialCommunityIcons
              name={getStatusIcon(lease.status)}
              size={14}
              color={getStatusColor(lease.status)}
            />
            <ThemedText style={[styles.statusText, { color: getStatusColor(lease.status) }]}>
              {getStatusLabel(lease.status)}
            </ThemedText>
          </View>

          {needsSignature && (
            <View style={[styles.actionBadge, { backgroundColor: `${warningColor}20` }]}>
              <MaterialCommunityIcons name="alert-circle" size={14} color={warningColor} />
              <ThemedText style={[styles.actionText, { color: warningColor }]}>
                Action Required
              </ThemedText>
            </View>
          )}
          {!needsSignature && awaitingLandlord && (
            <View style={[styles.actionBadge, { backgroundColor: `${warningColor}20` }]}>
              <MaterialCommunityIcons name="clock-outline" size={14} color={warningColor} />
              <ThemedText style={[styles.actionText, { color: warningColor }]}>
                Waiting on landlord
              </ThemedText>
            </View>
          )}
        </View>

        {/* Property Address */}
        <ThemedText style={[styles.propertyAddress, { color: textColor }]}>
          {getPropertyAddress(lease)}
        </ThemedText>

        {/* Dates */}
        <View style={styles.dateRow}>
          <View style={styles.dateItem}>
            <MaterialCommunityIcons name="calendar-start" size={16} color={secondaryTextColor} />
            <ThemedText style={[styles.dateLabel, { color: secondaryTextColor }]}>Start:</ThemedText>
            <ThemedText style={[styles.dateValue, { color: textColor }]}>
              {formatDate(lease.effective_date || '')}
            </ThemedText>
          </View>

          {lease.expiry_date && (
            <View style={styles.dateItem}>
              <MaterialCommunityIcons name="calendar-end" size={16} color={secondaryTextColor} />
              <ThemedText style={[styles.dateLabel, { color: secondaryTextColor }]}>End:</ThemedText>
              <ThemedText style={[styles.dateValue, { color: textColor }]}>
                {formatDate(lease.expiry_date)}
              </ThemedText>
            </View>
          )}
        </View>

        {/* Footer */}
        <View style={styles.cardFooter}>
          <ThemedText style={[styles.createdDate, { color: secondaryTextColor }]}>
            Created {formatDate(lease.created_at)}
          </ThemedText>
          <MaterialCommunityIcons name="chevron-right" size={20} color={secondaryTextColor} />
        </View>
      </TouchableOpacity>
    );
  };

  const renderDocumentRow = (doc: MyDocument) => {
    const opening = openingId === doc.id;
    const audience = doc.shared_with_all ? `Everyone at ${doc.property_label || 'your home'}` : 'For you';
    const meta = [audience, formatDate(doc.created_at), formatFileSize(doc.file_size)].filter(Boolean).join(' · ');
    return (
      <TouchableOpacity
        key={doc.id}
        style={[styles.docRow, { backgroundColor: cardBgColor, borderColor }]}
        onPress={() => handleOpenDocument(doc)}
        disabled={opening}
        accessibilityRole="button"
        accessibilityLabel={`Open ${doc.file_name}`}
      >
        <MaterialCommunityIcons name={documentIcon(doc.file_name, doc.mime_type) as any} size={24} color={textColor} />
        <View style={styles.docBody}>
          <ThemedText style={[styles.docName, { color: textColor }]} numberOfLines={2}>
            {doc.file_name}
          </ThemedText>
          <ThemedText style={[styles.docMeta, { color: secondaryTextColor }]} numberOfLines={1}>
            {meta}
          </ThemedText>
        </View>
        {opening ? (
          <ActivityIndicator size="small" color={secondaryTextColor} />
        ) : (
          <MaterialCommunityIcons name="open-in-new" size={20} color={secondaryTextColor} />
        )}
      </TouchableOpacity>
    );
  };

  if (isLoading) {
    return (
      <ThemedView style={[styles.container, styles.centerContent, { backgroundColor: bgColor }]}>
        <ActivityIndicator size="large" color={primaryColor} />
        <ThemedText style={[styles.loadingText, { color: secondaryTextColor }]}>
          Loading your documents...
        </ThemedText>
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
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>My documents</ThemedText>
        <View style={{ width: 24 }} />
      </View>

      {leases.length === 0 && documents.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.centerContent}
          refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}
        >
          <MaterialCommunityIcons name="folder-outline" size={64} color={secondaryTextColor} />
          <ThemedText style={[styles.emptyTitle, { color: textColor }]}>No documents yet</ThemedText>
          <ThemedText style={[styles.emptyText, { color: secondaryTextColor }]}>
            Your leases and files your landlord shares with you will appear here
          </ThemedText>
        </ScrollView>
      ) : (
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 20 }]}
          refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}
        >
          {/* Pending Signatures Section */}
          {leases.some(l => l.status === 'sent') && (
            <View style={styles.section}>
              <ThemedText style={[styles.sectionTitle, { color: warningColor }]}>
                <MaterialCommunityIcons name="alert-circle" size={18} color={warningColor} />
                {' '}Awaiting Your Signature
              </ThemedText>
              {leases.filter(l => l.status === 'sent').map(renderLeaseCard)}
            </View>
          )}

          {/* Waiting on landlord */}
          {leases.some(l => l.status === 'signed') && (
            <View style={styles.section}>
              <ThemedText style={[styles.sectionTitle, { color: warningColor }]}>
                <MaterialCommunityIcons name="clock-outline" size={18} color={warningColor} />
                {' '}Waiting for Landlord Approval
              </ThemedText>
              {leases.filter(l => l.status === 'signed').map(renderLeaseCard)}
            </View>
          )}

          {/* Fully signed */}
          {leases.some(l => l.status === 'signed_pending_move_in' || l.status === 'active') && (
            <View style={styles.section}>
              <ThemedText style={[styles.sectionTitle, { color: successColor }]}>
                <MaterialCommunityIcons name="check-circle" size={18} color={successColor} />
                {' '}Fully Signed / Active
              </ThemedText>
              {leases
                .filter(l => l.status === 'signed_pending_move_in' || l.status === 'active')
                .map(renderLeaseCard)}
            </View>
          )}

          {/* Other Leases Section */}
          {leases.some(
            l =>
              !['sent', 'signed', 'signed_pending_move_in', 'active'].includes(l.status)
          ) && (
            <View style={styles.section}>
              <ThemedText style={[styles.sectionTitle, { color: textColor }]}>
                Other Leases
              </ThemedText>
              {leases
                .filter(
                  l =>
                    !['sent', 'signed', 'signed_pending_move_in', 'active'].includes(l.status)
                )
                .map(renderLeaseCard)}
            </View>
          )}

          {/* Files shared by the landlord / manager */}
          {documents.length > 0 && (
            <View style={styles.section}>
              <ThemedText style={[styles.sectionTitle, { color: textColor }]}>From your landlord</ThemedText>
              {documents.map(renderDocumentRow)}
            </View>
          )}
        </ScrollView>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  centerContent: {
    flex: 1,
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
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  leaseCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 16,
    marginBottom: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 4,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600',
  },
  actionBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    gap: 4,
  },
  actionText: {
    fontSize: 11,
    fontWeight: '600',
  },
  propertyAddress: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 12,
  },
  dateRow: {
    flexDirection: 'row',
    gap: 16,
    marginBottom: 12,
  },
  dateItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flex: 1,
  },
  dateLabel: {
    fontSize: 12,
  },
  dateValue: {
    fontSize: 12,
    fontWeight: '500',
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#e5e7eb',
  },
  createdDate: {
    fontSize: 12,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginTop: 16,
    marginBottom: 8,
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
    maxWidth: 250,
  },
  docRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 56,
    marginBottom: 10,
  },
  docBody: {
    flex: 1,
    minWidth: 0,
  },
  docName: {
    fontSize: 15,
    fontWeight: '600',
  },
  docMeta: {
    fontSize: 12,
    marginTop: 2,
  },
});
