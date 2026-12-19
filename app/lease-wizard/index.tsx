/**
 * Ontario Lease Generation Wizard - Entry Point
 * 
 * This screen serves as the entry point for the lease generation wizard.
 * It displays the current step and provides navigation.
 * 
 * Entry Points:
 * - From Property Detail: propertyId (and optionally unitId/roomId)
 * - From Tenant Page: tenantId (and optionally propertyId)
 * - Direct: No params (user selects property/tenant manually)
 */

import React, { useEffect, useState } from 'react';
import { StyleSheet, ScrollView, TouchableOpacity, View, ActivityIndicator, Alert } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useOntarioLeaseStore } from '@/store/ontarioLeaseStore';
import { usePropertyStore } from '@/store/propertyStore';
import type { SubUnit } from '@/store/propertyStore';
import { useAuthStore } from '@/store/authStore';
import { fetchTenantById, DbTenant } from '@/lib/supabase';

const STEP_TITLES = [
  'Parties',
  'Rental Unit',
  'Contact Info',
  'Term',
  'Rent',
  'Services & Utilities',
  'Deposits & Rules',
  'Review & Generate',
];

// Step number (1-8) → actual route file. Steps 6 and 7 are step6a/step6b,
// and the final review is step6 — so the numbers do NOT map to `step${n}`.
const STEP_ROUTES = [
  '/lease-wizard/step1',
  '/lease-wizard/step2',
  '/lease-wizard/step3',
  '/lease-wizard/step4',
  '/lease-wizard/step5',
  '/lease-wizard/step6a',
  '/lease-wizard/step6b',
  '/lease-wizard/step6',
];

export default function LeaseWizardIndex() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ 
    propertyId?: string; 
    unitId?: string; 
    roomId?: string;
    tenantId?: string;
    tenantName?: string;
    coApplicantNames?: string; // JSON stringified array of co-applicant names
    applicationId?: string; // New param for approved applications
    leaseId?: string;
    edit?: string; // "1" when editing/regenerating an existing lease
  }>();
  
  const { user } = useAuthStore();
  const { getPropertyById, properties } = usePropertyStore();
  const {
    currentStep,
    totalSteps,
    formData,
    setPropertyContext,
    prefillLandlordInfo,
    prefillFromProperty,
    updateFormData,
    updateTenantName,
    resetWizard,
    beginLeaseEdit,
    isLoading,
  } = useOntarioLeaseStore();

  const [selectedTenant, setSelectedTenant] = useState<DbTenant | null>(null);
  const [initComplete, setInitComplete] = useState(false);

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  // Initialize wizard with context
  useEffect(() => {
    if (!initComplete) {
      // ── Synchronous step: set tenant names immediately from params ──
      // This runs before the async fetch so step1 always shows correct names
      if (params.applicationId && (params.tenantName || params.coApplicantNames)) {
        const allNames: string[] = [params.tenantName || ''];
        if (params.coApplicantNames) {
          try {
            const coAppNames = JSON.parse(params.coApplicantNames) as string[];
            allNames.push(...coAppNames.filter(n => n?.trim()));
          } catch (_) {}
        }
        if (allNames.some(n => n.trim())) {
          updateFormData('tenantNames', allNames);
          console.log('⚡ Synchronously set tenant names:', allNames);
        }
      }
      initializeWizard();
    }
  }, [params.propertyId, params.unitId, params.roomId, params.tenantId, params.tenantName, params.coApplicantNames, params.applicationId, params.leaseId, params.edit]);

  const initializeWizard = async () => {
    console.log('Initializing wizard with params:', params);

    // Edit existing lease: hydrate wizard + reset signing/PDF state for regeneration
    if (params.leaseId) {
      try {
        const ok =
          params.edit === '1'
            ? await beginLeaseEdit(params.leaseId)
            : await useOntarioLeaseStore.getState().loadDraft(params.leaseId);

        if (!ok) {
          Alert.alert('Error', 'Failed to load lease for editing.');
        }
      } catch (e) {
        console.error('Failed to initialize lease edit:', e);
        Alert.alert('Error', 'Failed to load lease for editing.');
      } finally {
        setInitComplete(true);
      }
      return;
    }
    
    // Reset wizard for fresh start if no draft
    if (!params.propertyId && !params.tenantId && !params.applicationId) {
      // Fresh start - show property/tenant selection
      setInitComplete(true);
      return;
    }

    // If applicationId is provided, fetch and prefill from application
    if (params.applicationId) {
      try {
        const { getApplicationById } = await import('@/lib/supabase');
        const application = await getApplicationById(params.applicationId);
        
        if (application) {
          console.log('📋 Application loaded:', application.applicant_name);
          console.log('📋 Co-applicant names from params:', params.coApplicantNames);
          
          // Set context with application data
          setPropertyContext({
            propertyId: application.property_id,
            unitId: application.unit_id || undefined,
            subUnitId: application.sub_unit_id || undefined,
            tenantId: undefined, // No tenant yet, will be created after signing
          });
          
          // Store application ID in ontarioLeaseStore
          const { useOntarioLeaseStore: LeaseStore } = await import('@/store/ontarioLeaseStore');
          LeaseStore.getState().setTenantId(null, 'applicant', params.applicationId);
          
          // Build complete tenant names array including primary and co-applicants
          const allTenantNames: string[] = [application.applicant_name || ''];
          
          // Add co-applicants if provided
          if (params.coApplicantNames) {
            try {
              const coAppNames = JSON.parse(params.coApplicantNames) as string[];
              console.log('📋 Parsed co-applicants:', coAppNames);
              allTenantNames.push(...coAppNames.filter(n => n?.trim()));
            } catch (error) {
              console.error('Error parsing co-applicant names:', error);
            }
          }
          
          console.log('📋 All tenant names to set:', allTenantNames);
          
          // Update form data with all tenant names at once
          LeaseStore.getState().updateFormData('tenantNames', allTenantNames);
          
          console.log('📋 Store tenant names after update:', LeaseStore.getState().formData.tenantNames);
          
          // Get property info for prefilling address. The store may not be
          // loaded yet (wizard opened straight from Applications) — load it
          // on a miss instead of silently skipping the prefill.
          let property = getPropertyById(application.property_id);
          if (!property && user?.id) {
            await usePropertyStore.getState().loadFromSupabase(user.id);
            property = usePropertyStore.getState().getPropertyById(application.property_id);
          }
          if (property) {
            // Build "Unit - Room" info from the application's unit/sub-unit,
            // for every property type (same format as the propertyId flow).
            let unitInfo = '';
            if (application.unit_id && property.units) {
              const unit = property.units.find(u => u.id === application.unit_id);
              if (unit) {
                const room = application.sub_unit_id
                  ? unit.subUnits?.find((s: SubUnit) => s.id === application.sub_unit_id)
                  : undefined;
                unitInfo = [room?.name, unit.name].filter(Boolean).join(' - ');
              }
            } else if (application.sub_unit_id) {
              const subUnit = property.units
                ?.flatMap(u => u.subUnits || [])
                .find((s: SubUnit) => s.id === application.sub_unit_id);
              unitInfo = subUnit?.name || '';
            }

            prefillFromProperty({
              unit: unitInfo,
              streetNumber: property.address1?.split(' ')[0] || '',
              streetName: property.address1?.split(' ').slice(1).join(' ') || '',
              city: property.city || '',
              province: property.state || 'ON',
              postalCode: property.zipCode || '',
            });
          } else {
            console.warn('⚠️ Property not found for application — address not prefilled:', application.property_id);
          }

          // Prefill landlord info (parity with the propertyId flow)
          if (user) {
            prefillLandlordInfo(property?.landlordName || user.name, user.email, user.phone);
          }
        }
      } catch (error) {
        console.error('Error loading application:', error);
      }
      
      setInitComplete(true);
      return;
    }

    // Set property context
    if (params.propertyId) {
      setPropertyContext({
        propertyId: params.propertyId,
        unitId: params.unitId || undefined,
        subUnitId: params.roomId || undefined, // ← FIX: roomId should map to subUnitId
        tenantId: params.tenantId || undefined,
      });
      
      // Prefill from property
      const property = getPropertyById(params.propertyId);
      if (property) {
        // Find unit info if unitId provided — "SubUnit - Unit" format
        let unitInfo = '';
        if (params.unitId && property.units) {
          const unit = property.units.find(u => u.id === params.unitId);
          if (unit) {
            const room = params.roomId
              ? unit.subUnits?.find(r => r.id === params.roomId)
              : undefined;
            unitInfo = [room?.name, unit.name].filter(Boolean).join(' - ');
          }
        }
        
        prefillFromProperty({
          unit: unitInfo,
          streetNumber: property.address1?.split(' ')[0] || '',
          streetName: property.address1?.split(' ').slice(1).join(' ') || '',
          city: property.city,
          province: property.state,
          postalCode: property.zipCode,
        });
      }
      
      // Prefill landlord info
      if (user) {
        prefillLandlordInfo(
          property?.landlordName || user.name,
          user.email,
          user.phone
        );
      }
    }

    // Prefill tenant if provided
    if (params.tenantId) {
      try {
        const tenant = await fetchTenantById(params.tenantId);
        if (tenant) {
          setSelectedTenant(tenant);
          // Update first tenant name
          updateTenantName(0, `${tenant.first_name} ${tenant.last_name}`.trim());
        }
      } catch (error) {
        console.error('Error fetching tenant:', error);
      }
    } else if (params.tenantName) {
      // If tenant name passed directly
      updateTenantName(0, params.tenantName);
    }

    setInitComplete(true);
  };

  const handleStepPress = (step: number) => {
    const route = STEP_ROUTES[step - 1] || STEP_ROUTES[0];
    router.push(route as any);
  };

  const handleCancel = () => {
    resetWizard();
    router.back();
  };

  if (isLoading) {
    return (
      <ThemedView style={[styles.container, styles.centered, { backgroundColor: bgColor }]}>
        <ActivityIndicator size="large" color={primaryColor} />
        <ThemedText style={[styles.loadingText, { color: secondaryTextColor }]}>
          Loading...
        </ThemedText>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 12, borderBottomColor: borderColor }]}>
        <TouchableOpacity onPress={handleCancel}>
          <MaterialCommunityIcons name="close" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>
          Ontario Lease Wizard
        </ThemedText>
        <View style={{ width: 24 }} />
      </View>

      {/* Progress Indicator */}
      <View style={styles.progressContainer}>
        <View style={styles.progressBar}>
          {Array.from({ length: totalSteps }).map((_, index) => (
            <React.Fragment key={index}>
              <TouchableOpacity
                style={[
                  styles.stepIndicator,
                  {
                    backgroundColor: index + 1 <= currentStep ? primaryColor : borderColor,
                  },
                ]}
                onPress={() => handleStepPress(index + 1)}
              >
                <ThemedText
                  style={[
                    styles.stepNumber,
                    { color: index + 1 <= currentStep ? '#fff' : secondaryTextColor },
                  ]}
                >
                  {index + 1}
                </ThemedText>
              </TouchableOpacity>
              {index < totalSteps - 1 && (
                <View
                  style={[
                    styles.stepConnector,
                    { backgroundColor: index + 1 < currentStep ? primaryColor : borderColor },
                  ]}
                />
              )}
            </React.Fragment>
          ))}
        </View>
        <ThemedText style={[styles.stepTitle, { color: textColor }]}>
          Step {currentStep}: {STEP_TITLES[currentStep - 1]}
        </ThemedText>
      </View>

      {/* Steps Overview */}
      <ScrollView
        style={styles.stepsContainer}
        contentContainerStyle={styles.stepsContent}
        showsVerticalScrollIndicator={false}
      >
        {STEP_TITLES.map((title, index) => (
          <TouchableOpacity
            key={index}
            style={[
              styles.stepCard,
              { backgroundColor: cardBgColor, borderColor },
              index + 1 === currentStep && { borderColor: primaryColor, borderWidth: 2 },
            ]}
            onPress={() => handleStepPress(index + 1)}
          >
            <View
              style={[
                styles.stepIcon,
                {
                  backgroundColor:
                    index + 1 < currentStep
                      ? '#10b981'
                      : index + 1 === currentStep
                      ? primaryColor
                      : borderColor,
                },
              ]}
            >
              {index + 1 < currentStep ? (
                <MaterialCommunityIcons name="check" size={16} color="#fff" />
              ) : (
                <ThemedText style={styles.stepIconNumber}>{index + 1}</ThemedText>
              )}
            </View>
            <View style={styles.stepCardContent}>
              <ThemedText style={[styles.stepCardTitle, { color: textColor }]}>
                {title}
              </ThemedText>
              <ThemedText style={[styles.stepCardStatus, { color: secondaryTextColor }]}>
                {index + 1 < currentStep
                  ? 'Completed'
                  : index + 1 === currentStep
                  ? 'In Progress'
                  : 'Pending'}
              </ThemedText>
            </View>
            <MaterialCommunityIcons name="chevron-right" size={24} color={secondaryTextColor} />
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Start/Continue Button */}
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
        <TouchableOpacity
          style={[styles.primaryButton, { backgroundColor: primaryColor }]}
          onPress={() => handleStepPress(currentStep)}
        >
          <ThemedText style={[styles.primaryButtonText, { color: onPrimaryColor }]}>
            {currentStep === 1 ? 'Start Wizard' : 'Continue'}
          </ThemedText>
        </TouchableOpacity>
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  centered: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 16,
    fontSize: 14,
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
  progressContainer: {
    paddingHorizontal: 24,
    paddingVertical: 20,
    alignItems: 'center',
  },
  progressBar: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    marginBottom: 12,
  },
  stepIndicator: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumber: {
    fontSize: 12,
    fontWeight: '700',
  },
  stepConnector: {
    flex: 1,
    height: 2,
    marginHorizontal: 2,
  },
  stepTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  stepsContainer: {
    flex: 1,
    paddingHorizontal: 16,
  },
  stepsContent: {
    gap: 12,
    paddingBottom: 12,
  },
  stepCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    gap: 12,
  },
  stepIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepIconNumber: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  stepCardContent: {
    flex: 1,
  },
  stepCardTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  stepCardStatus: {
    fontSize: 12,
    marginTop: 2,
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  primaryButton: {
    height: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
});
