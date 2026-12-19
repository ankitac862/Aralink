import React, { useState } from 'react';
import { StyleSheet, ScrollView, TouchableOpacity, View, FlatList, ActivityIndicator, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuthStore } from '@/store/authStore';
import { useTenantStore } from '@/store/tenantStore';
import {
  fetchLandlordApplications,
  supabase,
  convertApplicantToTenant,
  leaseNeedsApplicantTenantConversion,
  getApplicationLeaseCardPhase,
  approveMoveInDate,
} from '@/lib/supabase';
import { useOntarioLeaseStore } from '@/store/ontarioLeaseStore';
import { fmtDate } from '@/lib/dateUtils';
import { getLeaseStage } from '@/utils/leaseStage';
import { startUploadSignedLease } from '@/utils/uploadSignedLease';

interface Application {
  id: string;
  applicant_name: string;
  applicant_email: string;
  property_address: string;
  status: string;
  submitted_at: string;
  created_at: string;
  property_id?: string;
  unit_id?: string | null;
  sub_unit_id?: string | null;
}

export default function LandlordApplicationsScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();
  const { loadFromSupabase: loadTenants } = useTenantStore();
  const { resetWizard, updateFormData, setTenantId, setPropertyContext } = useOntarioLeaseStore();
  
  const [applications, setApplications] = useState<Application[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  type ApplicationLeaseRow = {
    id: string;
    status: string;
    tenant_id: string | null;
    application_id: string | null;
    version: number | null;
    signed_pdf_url: string | null;
    effective_date: string | null;
  };

  const [applicationLeases, setApplicationLeases] = useState<
    Record<string, ApplicationLeaseRow | null>
  >({});
  const [convertingApplicationId, setConvertingApplicationId] = useState<string | null>(null);
  const [approvingMoveInId, setApprovingMoveInId] = useState<string | null>(null);
  const [uploadingLeaseId, setUploadingLeaseId] = useState<string | null>(null);

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const textPrimaryColor = isDark ? '#FFFFFF' : '#111315';
  const textSecondaryColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';

  // Load applications when screen comes into focus
  useFocusEffect(
    React.useCallback(() => {
      if (user?.id) {
        loadApplications();
      }
    }, [user?.id])
  );

  const loadApplications = async () => {
    if (!user?.id) return;
    
    setIsLoading(true);
    try {
      console.log('📋 Loading applications for landlord:', user.id);
      const data = await fetchLandlordApplications(user.id);
      console.log('📋 Loaded applications:', data.length);
      setApplications(data);
      
      // Check which applications have leases (with timeout to prevent hanging)
      if (data.length > 0) {
        await Promise.race([
          checkForLeases(data),
          new Promise((resolve) => setTimeout(resolve, 5000)) // 5 second timeout
        ]);
      }
    } catch (error) {
      console.error('❌ Error loading applications:', error);
      Alert.alert('Error', 'Failed to load applications. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const checkForLeases = async (apps: Application[]) => {
    try {
      const leaseMap: Record<string, ApplicationLeaseRow | null> = {};
      
      for (const app of apps) {
        try {
          const { data, error } = await supabase
            .from('leases')
            .select('id, status, tenant_id, application_id, version, signed_pdf_url, effective_date')
            .eq('application_id', app.id)
            .order('updated_at', { ascending: false })
            .limit(1);
          
          if (error) {
            console.error('Error checking lease for application:', app.id, error);
            leaseMap[app.id] = null; // Default to null on error
          } else if (data && data.length > 0) {
            const row = data[0] as any;
            leaseMap[app.id] = {
              id: row.id,
              status: row.status,
              tenant_id: row.tenant_id ?? null,
              application_id: row.application_id ?? app.id,
              version: row.version ?? null,
              signed_pdf_url: row.signed_pdf_url ?? null,
              effective_date: row.effective_date ?? null,
            };
          } else {
            leaseMap[app.id] = null;
          }
        } catch (err) {
          console.error('Exception checking lease for application:', app.id, err);
          leaseMap[app.id] = null;
        }
      }
      
      console.log('📋 Lease status map:', leaseMap);
      setApplicationLeases(leaseMap);
    } catch (error) {
      console.error('❌ Error in checkForLeases:', error);
      // Set empty map on failure so UI doesn't break
      setApplicationLeases({});
    }
  };

  /** After lease is fully signed (v3), create/link tenant record when not already linked. */
  const handleDirectConvertToTenant = async (application: Application) => {
    const leaseInfo = applicationLeases[application.id];
    if (
      !leaseInfo?.id ||
      !leaseNeedsApplicantTenantConversion({
        ...leaseInfo,
        application_id: leaseInfo.application_id || application.id,
      })
    ) {
      return;
    }
    if (!application.property_id) {
      Alert.alert('Error', 'Property information is missing for this application.');
      return;
    }

    Alert.alert(
      'Convert to tenant',
      `Create a tenant record for ${application.applicant_name} and link this lease? They can then appear in your tenant list and receive tenant access when you activate the tenancy.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Convert',
          onPress: async () => {
            if (convertingApplicationId === application.id) return;
            setConvertingApplicationId(application.id);
            try {
              const { data: lease, error: leaseErr } = await supabase
                .from('leases')
                .select('id, property_id, unit_id, effective_date, application_id')
                .eq('id', leaseInfo.id)
                .maybeSingle();

              if (leaseErr || !lease?.application_id) {
                Alert.alert('Error', 'Could not load lease details.');
                return;
              }

              const result = await convertApplicantToTenant({
                applicationId: lease.application_id,
                propertyId: application.property_id!,
                unitId: lease.unit_id || undefined,
                leaseId: lease.id,
                startDate: lease.effective_date || undefined,
                landlordFinalize: true,
              });

              if (result?.tenant) {
                if (user?.id) await loadTenants(user.id);
                await loadApplications();
                Alert.alert(
                  'Success',
                  `${application.applicant_name} is linked as a tenant for this property.`
                );
              } else {
                Alert.alert('Error', 'Conversion did not complete. Please try again from lease details.');
              }
            } catch (e) {
              const msg = e instanceof Error ? e.message : 'Conversion failed';
              Alert.alert('Error', msg);
            } finally {
              setConvertingApplicationId(null);
            }
          },
        },
      ]
    );
  };

  const handleApproveMoveIn = async (application: Application) => {
    if (approvingMoveInId === application.id) return;
    setApprovingMoveInId(application.id);
    try {
      const res = await approveMoveInDate(application.id);
      if (res.success) {
        Alert.alert('Success', 'Move-in approved!');
        await loadApplications();
      } else {
        throw new Error(res.error);
      }
    } catch (e: any) {
      Alert.alert('Error', e.message || 'Failed to approve move-in');
    } finally {
      setApprovingMoveInId(null);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'submitted':
        return '#FF9500';
      case 'under_review':
        return '#8E959B';
      case 'approved':
        return '#34C759';
      case 'lease_ready':
        return '#5856D6';
      case 'lease_signed':
        return '#34C759';
      case 'rejected':
        return '#FF3B30';
      default:
        return textSecondaryColor;
    }
  };

  const formatDate = (dateString?: string) => fmtDate(dateString);

  const renderApplication = ({ item }: { item: Application }) => {
    const al = applicationLeases[item.id];
    const phase = al ? getApplicationLeaseCardPhase(al) : 'other';
    const needsConvert = al
      ? leaseNeedsApplicantTenantConversion({ ...al, application_id: al.application_id || item.id })
      : false;

    const stage = al ? getLeaseStage(al, item.applicant_name) : null;
    const badgeText = stage ? stage.badge : item.status.replace(/_/g, ' ');
    const badgeColor = stage ? stage.color : getStatusColor(item.status);

    return (
    <TouchableOpacity
      style={[styles.applicationCard, { backgroundColor: cardBgColor, borderColor }]}
      onPress={() => router.push(`/landlord-application-review?id=${item.id}`)}>
      <View style={styles.applicationHeader}>
        <View style={styles.applicationInfo}>
          <ThemedText style={[styles.applicationName, { color: textPrimaryColor }]}>
            {item.applicant_name}
          </ThemedText>
          <ThemedText style={[styles.applicationEmail, { color: textSecondaryColor, fontSize: 12 }]}>
            {item.applicant_email}
          </ThemedText>
          <ThemedText style={[styles.applicationProperty, { color: textSecondaryColor }]}>
            {item.property_address || 'Property Address'}
          </ThemedText>
        </View>
        <View style={[styles.statusBadge, { backgroundColor: `${badgeColor}1A` }]}>
          <ThemedText style={[styles.statusText, { color: badgeColor }]}>
            {badgeText.toUpperCase()}
          </ThemedText>
        </View>
      </View>
      {stage && (
        <View style={[styles.nextStepRow, { backgroundColor: `${stage.color}12` }]}>
          <MaterialCommunityIcons name={stage.icon as any} size={16} color={stage.color} />
          <ThemedText style={[styles.nextStepText, { color: textPrimaryColor }]}>{stage.next}</ThemedText>
        </View>
      )}
      <View style={styles.applicationFooter}>
        <ThemedText style={[styles.applicationDate, { color: textSecondaryColor }]}>
          Submitted: {formatDate(item.submitted_at)}
        </ThemedText>
        <MaterialCommunityIcons name="chevron-right" size={20} color={textSecondaryColor} />
      </View>
      
      {/* Lease actions: show Generate for approved w/o lease; show lease row whenever a lease exists */}
      {((item.status === 'approved' && !applicationLeases[item.id]) || applicationLeases[item.id]) && (
        <View style={styles.actionButtonsContainer}>
          {item.status === 'approved' && !applicationLeases[item.id] && (
            <TouchableOpacity
              style={[styles.actionButton, { backgroundColor: primaryColor, flex: 1 }]}
              onPress={async (e) => {
                e.stopPropagation();
                let coApplicantNames: string[] = [];
                try {
                  const { data } = await supabase
                    .from('co_applicants')
                    .select('full_name')
                    .eq('application_id', item.id)
                    .order('applicant_order', { ascending: true });
                  coApplicantNames = (data || []).map((c: any) => c.full_name).filter(Boolean);
                } catch (_) {}

                const allTenantNames = [item.applicant_name || '', ...coApplicantNames];
                resetWizard();
                setTenantId(null, 'applicant', item.id);
                setPropertyContext({
                  propertyId: item.property_id || '',
                  unitId: item.unit_id || undefined,
                  subUnitId: item.sub_unit_id || undefined,
                });
                updateFormData('tenantNames', allTenantNames);

                router.push({
                  pathname: '/lease-wizard/step1',
                  params: {
                    applicationId: item.id,
                    propertyId: item.property_id,
                    tenantName: item.applicant_name,
                  },
                });
              }}>
              <MaterialCommunityIcons name="file-document-edit" size={16} color={onPrimaryColor} />
              <ThemedText style={[styles.actionButtonText, { color: onPrimaryColor }]}>Generate Lease</ThemedText>
            </TouchableOpacity>
          )}

          {applicationLeases[item.id] && (
            <View style={styles.leaseBlock}>
              <View style={styles.leaseActionRow}>
                {stage?.canUploadSigned && (user?.role === 'landlord' || user?.role === 'manager') && (
                  <TouchableOpacity
                    style={[styles.actionButton, { backgroundColor: primaryColor, flex: 1 }]}
                    disabled={uploadingLeaseId === al!.id}
                    onPress={(e) => {
                      e.stopPropagation();
                      if (!user?.id) return;
                      startUploadSignedLease({
                        leaseId: al!.id,
                        userId: user.id,
                        setBusy: (busy) => setUploadingLeaseId(busy ? al!.id : null),
                        onDone: loadApplications,
                      });
                    }}>
                    {uploadingLeaseId === al!.id ? (
                      <ActivityIndicator size="small" color={onPrimaryColor} />
                    ) : (
                      <>
                        <MaterialCommunityIcons name="file-upload-outline" size={16} color={onPrimaryColor} />
                        <ThemedText style={[styles.actionButtonText, { color: onPrimaryColor }]}>Upload Signed Lease</ThemedText>
                      </>
                    )}
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[
                    styles.actionButton,
                    stage?.needsSend
                      ? { backgroundColor: primaryColor, flex: 1 }
                      : { backgroundColor: 'transparent', borderWidth: 1, borderColor, flex: stage?.canUploadSigned ? 0 : 1, paddingHorizontal: 16 },
                  ]}
                  onPress={(e) => {
                    e.stopPropagation();
                    router.push(`/lease-detail?id=${al!.id}`);
                  }}>
                  <MaterialCommunityIcons
                    name={stage?.needsSend ? 'send' : 'file-document-outline'}
                    size={16}
                    color={stage?.needsSend ? onPrimaryColor : textPrimaryColor}
                  />
                  <ThemedText
                    style={[styles.actionButtonText, { color: stage?.needsSend ? onPrimaryColor : textPrimaryColor }]}>
                    {stage?.needsSend ? 'Open & Send Lease' : 'View Lease'}
                  </ThemedText>
                </TouchableOpacity>
              </View>

              {needsConvert && (
                  <TouchableOpacity
                    style={[styles.convertToTenantButton, { borderColor: primaryColor }]}
                    onPress={(e) => {
                      e.stopPropagation();
                      handleDirectConvertToTenant(item);
                    }}
                    disabled={convertingApplicationId === item.id}>
                    <MaterialCommunityIcons
                      name="account-switch-outline"
                      size={18}
                      color={primaryColor}
                    />
                    <ThemedText style={[styles.convertToTenantText, { color: primaryColor }]}>
                      {convertingApplicationId === item.id ? 'Converting…' : 'Convert to Tenant'}
                    </ThemedText>
                  </TouchableOpacity>
                )}

              {!!al?.tenant_id && phase === 'fully_signed' && (
                  <ThemedText style={[styles.tenantLinkedHint, { color: textSecondaryColor }]}>
                    Tenant record linked
                  </ThemedText>
                )}
            </View>
          )}
        </View>
      )}

      {/* Move-in approval: shown once the applicant has signed the lease */}
      {item.status === 'lease_signed' && (
        <View style={styles.actionButtonsContainer}>
          <TouchableOpacity
            style={[styles.actionButton, { backgroundColor: primaryColor, flex: 1 }]}
            onPress={(e) => {
              e.stopPropagation();
              handleApproveMoveIn(item);
            }}
            disabled={approvingMoveInId === item.id}>
            <MaterialCommunityIcons name="home-import-outline" size={16} color={onPrimaryColor} />
            <ThemedText style={[styles.actionButtonText, { color: onPrimaryColor }]}>
              {approvingMoveInId === item.id ? 'Approving…' : 'Approve Move-In'}
            </ThemedText>
          </TouchableOpacity>
        </View>
      )}
    </TouchableOpacity>
    );
  };

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      <View style={[styles.header, { paddingTop: insets.top + 12, borderBottomColor: borderColor }]}>
        <TouchableOpacity onPress={() => router.back()}>
          <MaterialCommunityIcons name="arrow-left" size={24} color={textPrimaryColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textPrimaryColor }]}>Applications</ThemedText>
        <View style={{ width: 24 }} />
      </View>

      {isLoading ? (
        <View style={styles.emptyContainer}>
          <ActivityIndicator size="large" color={primaryColor} />
          <ThemedText style={[styles.emptyText, { color: textSecondaryColor, marginTop: 16 }]}>
            Loading applications...
          </ThemedText>
        </View>
      ) : applications.length === 0 ? (
        <View style={styles.emptyContainer}>
          <MaterialCommunityIcons name="file-document-outline" size={64} color={textSecondaryColor} />
          <ThemedText style={[styles.emptyText, { color: textSecondaryColor }]}>No applications yet</ThemedText>
          <ThemedText style={[styles.emptySubtext, { color: textSecondaryColor }]}>
            Invite applicants to start receiving applications
          </ThemedText>
        </View>
      ) : (
        <FlatList
          data={applications}
          keyExtractor={(item) => item.id}
          renderItem={renderApplication}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
        />
      )}

      {/* FAB Button */}
      <TouchableOpacity
        style={[styles.fab, { backgroundColor: primaryColor, bottom: insets.bottom + 16 }]}
        onPress={() => router.push('/add-applicant')}>
        <MaterialCommunityIcons name="plus" size={28} color={onPrimaryColor} />
      </TouchableOpacity>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  nextStepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    marginTop: 12,
  },
  nextStepText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
  },
  leaseActionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  container: {
    flex: 1,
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
  listContent: {
    padding: 16,
    paddingBottom: 40,
  },
  applicationCard: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
  },
  applicationHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  applicationInfo: {
    flex: 1,
  },
  applicationName: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 4,
  },
  applicationProperty: {
    fontSize: 14,
  },
  statusBadge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '700',
  },
  applicationFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(0,0,0,0.1)',
  },
  applicationDate: {
    fontSize: 12,
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  emptyText: {
    fontSize: 16,
    marginTop: 16,
  },
  emptySubtext: {
    fontSize: 14,
    marginTop: 8,
    textAlign: 'center',
  },
  applicationEmail: {
    fontSize: 12,
    marginBottom: 4,
  },
  addTenantButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    marginTop: 12,
    gap: 6,
  },
  addTenantButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
  },
  leaseExistsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    marginTop: 12,
    gap: 6,
    borderWidth: 1,
  },
  leaseExistsText: {
    fontSize: 14,
    fontWeight: '600',
  },
  actionButtonsContainer: {
    flexDirection: 'row',
    marginTop: 12,
    gap: 8,
    flexWrap: 'wrap',
  },
  leaseBlock: {
    width: '100%',
  },
  convertToTenantButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 2,
    backgroundColor: 'transparent',
    marginTop: 8,
  },
  convertToTenantText: {
    fontSize: 14,
    fontWeight: '700',
  },
  tenantLinkedHint: {
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
    marginTop: 4,
  },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    gap: 6,
  },
  actionButtonText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  fab: {
    position: 'absolute',
    right: 16,
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
});

