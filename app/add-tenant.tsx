import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState, useEffect, useMemo } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';

import AppDatePicker from '@/components/AppDatePicker';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { inviteTenantToProperty, uploadImage, STORAGE_BUCKETS, getApplicationById, supabase } from '@/lib/supabase';
import { useAuthStore } from '@/store/authStore';
import { usePropertyStore, Property, Unit, SubUnit } from '@/store/propertyStore';
import { useTenantStore } from '@/store/tenantStore';
import { fmtDateInput, toValidDate, OPEN_ENDED_END_DATE, isOpenEndedDate } from '@/lib/dateUtils';

export default function AddTenantScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id, applicationId } = useLocalSearchParams<{ id?: string; applicationId?: string }>();
  const { properties, loadFromSupabase: loadProperties } = usePropertyStore();
  const { addTenant, updateTenant, getTenantById } = useTenantStore();
  const { user } = useAuthStore();
  
  const isEditing = !!id;
  const existingTenant = id ? getTenantById(id) : null;

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const inputBgColor = isDark ? '#141517' : '#F7F7F8';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const infoBgColor = isDark ? '#222428' : '#EDEDEF';
  const infoTextColor = isDark ? '#9BA1A6' : '#3C4043';

  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    propertyId: '',
    unitId: '',
    subUnitId: '',
    startDate: '',
    endDate: '',
    isOpenEnded: false,
    rentAmount: '',
    photo: '',
    idProof1: '',
    idProof2: '',
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPropertyDropdown, setShowPropertyDropdown] = useState(false);
  const [propertySearch, setPropertySearch] = useState('');
  const [showUnitDropdown, setShowUnitDropdown] = useState(false);
  const [showSubUnitDropdown, setShowSubUnitDropdown] = useState(false);
  const [showStartDatePicker, setShowStartDatePicker] = useState(false);
  const [showEndDatePicker, setShowEndDatePicker] = useState(false);
  // Edit mode: the tenant's active property link, which is what the tenant app actually uses.
  // `wholeProperty` = the tenancy covers the entire property (no unit/room).
  const [activeLink, setActiveLink] = useState<{
    id: string;
    wholeProperty: boolean;
    unitId?: string | null;
    subUnitId?: string | null;
    rentAmount?: number | null;
  } | null>(null);
  // Edit mode: a signed/active lease owns the tenancy terms (unit, room, rent, dates),
  // so those fields are read-only here. Changing them needs a new lease.
  const [leaseLock, setLeaseLock] = useState<{
    leaseId: string;
    status: string;
    rent?: number;
    startDate?: string | null;
    endDate?: string | null;
  } | null>(null);

  // Load properties from Supabase on mount
  useEffect(() => {
    if (user?.id) {
      loadProperties(user.id);
    }
  }, [user?.id]);

  // Load application data if applicationId is provided
  useEffect(() => {
    if (applicationId && properties.length > 0) {
      loadApplicationData();
    }
  }, [applicationId, properties.length]);

  const loadApplicationData = async () => {
    if (!applicationId) return;
    
    try {
      console.log('📄 Loading application data:', applicationId);
      const application = await getApplicationById(applicationId as string);
      
      if (application) {
        console.log('📄 Application loaded:', application);
        
        // Parse name (assuming format: "First Last")
        const nameParts = application.applicant_name?.split(' ') || [];
        const firstName = nameParts[0] || '';
        const lastName = nameParts.slice(1).join(' ') || '';
        
        // Find the property to get unit details
        const property = properties.find(p => p.id === application.property_id);
        let rentAmount = '';
        
        if (property) {
          console.log('📄 Found property:', property.address1);
          
          // Determine rent amount based on selection
          if (application.sub_unit_id) {
            // Find the subunit and get its rent
            const unit = property.units?.find(u => u.id === application.unit_id);
            const subUnit = unit?.subUnits?.find(su => su.id === application.sub_unit_id);
            if (subUnit?.rentPrice) {
              rentAmount = subUnit.rentPrice.toString();
              console.log('📄 Using subunit rent:', rentAmount);
            }
          } else if (application.unit_id) {
            // Find the unit and get its rent
            const unit = property.units?.find(u => u.id === application.unit_id);
            if (unit?.defaultRentPrice) {
              rentAmount = unit.defaultRentPrice.toString();
              console.log('📄 Using unit rent:', rentAmount);
            }
          } else if (property.rentAmount) {
            // Use property rent
            rentAmount = property.rentAmount.toString();
            console.log('📄 Using property rent:', rentAmount);
          }
        }
        
        // Prefill form with application data
        setFormData(prev => ({
          ...prev,
          firstName,
          lastName,
          email: application.applicant_email || '',
          phone: application.applicant_phone || '',
          propertyId: application.property_id || '',
          unitId: application.unit_id || '',
          subUnitId: application.sub_unit_id || '',
          rentAmount,
        }));
        
        console.log('✅ Form prefilled with application data:', {
          propertyId: application.property_id,
          unitId: application.unit_id,
          subUnitId: application.sub_unit_id,
          rentAmount
        });
      }
    } catch (error) {
      console.error('Error loading application data:', error);
    }
  };

  // Populate form when editing (including sub_unit_id from tenant_property_links)
  useEffect(() => {
    if (!existingTenant) return;

    const base = {
      firstName: existingTenant.firstName,
      lastName: existingTenant.lastName,
      email: existingTenant.email,
      phone: existingTenant.phone,
      propertyId: existingTenant.propertyId,
      unitId: existingTenant.unitId || '',
      subUnitId: '',
      startDate: existingTenant.startDate || '',
      endDate: existingTenant.endDate || '',
      isOpenEnded: isOpenEndedDate(existingTenant.endDate),
      rentAmount: existingTenant.rentAmount?.toString() || '',
      photo: existingTenant.photo || '',
      idProof1: existingTenant.idProof1 || '',
      idProof2: existingTenant.idProof2 || '',
    };
    setFormData(base);

    // Fetch unit_id + sub_unit_id from tenant_property_links
    // (unit_id may be null on the tenants row for by-room properties)
    supabase
      .from('tenant_property_links')
      .select('id, unit_id, sub_unit_id, rent_amount')
      .eq('tenant_id', existingTenant.id)
      .eq('property_id', existingTenant.propertyId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) return;
        const wholeProperty = !data.unit_id && !data.sub_unit_id;
        setActiveLink({
          id: data.id,
          wholeProperty,
          unitId: data.unit_id,
          subUnitId: data.sub_unit_id,
          rentAmount: data.rent_amount != null ? Number(data.rent_amount) : null,
        });
        setFormData(prev => ({
          ...prev,
          // The link is the source of truth: a whole-property tenancy has no unit/room.
          unitId: wholeProperty ? '' : data.unit_id || prev.unitId || '',
          subUnitId: data.sub_unit_id || '',
        }));
      });
  }, [existingTenant?.id]);

  // Edit mode: is this tenant on a signed or active lease?
  useEffect(() => {
    if (!existingTenant?.id) return;
    supabase
      .from('leases')
      .select('id, status, effective_date, expiry_date, form_data')
      .eq('tenant_id', existingTenant.id)
      .in('status', ['signed_pending_move_in', 'active'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) return;
        const baseRent = Number((data as any).form_data?.baseRent);
        setLeaseLock({
          leaseId: data.id,
          status: data.status,
          rent: Number.isFinite(baseRent) && baseRent > 0 ? baseRent : undefined,
          startDate: data.effective_date,
          endDate: data.expiry_date,
        });
      });
  }, [existingTenant?.id]);

  // Get selected property
  const selectedProperty = useMemo(() => 
    properties.find(p => p.id === formData.propertyId),
    [properties, formData.propertyId]
  );

  const isMultiUnitProperty = selectedProperty?.propertyType === 'multi_unit';
  const isByRoomProperty = !!selectedProperty && !isMultiUnitProperty && selectedProperty.rentCompleteProperty === false;

  // Get units for selected property
  const availableUnits = useMemo(() => {
    if (!selectedProperty) return [];
    if (!isMultiUnitProperty && !isByRoomProperty) return [];
    return selectedProperty.units || [];
  }, [selectedProperty, isMultiUnitProperty, isByRoomProperty]);

  // Get selected unit
  const selectedUnit = useMemo(() =>
    availableUnits.find(u => u.id === formData.unitId),
    [availableUnits, formData.unitId]
  );

  // Get sub-units (rooms) for selected unit (only if rentEntireUnit is false)
  const availableSubUnits = useMemo(() => {
    if (!selectedUnit) return [];
    if (!isByRoomProperty && selectedUnit.rentEntireUnit) return [];
    return selectedUnit.subUnits || [];
  }, [selectedUnit, isByRoomProperty]);

  // Get selected sub-unit
  const selectedSubUnit = useMemo(() =>
    availableSubUnits.find(s => s.id === formData.subUnitId),
    [availableSubUnits, formData.subUnitId]
  );

  // Determine what rental info to show
  const rentalInfo = useMemo(() => {
    if (selectedSubUnit) {
      return {
        type: 'room',
        name: selectedSubUnit.name,
        rent: selectedSubUnit.rentPrice,
      };
    }
    if (selectedUnit) {
      return {
        type: selectedUnit.rentEntireUnit ? 'unit' : 'select_room',
        name: selectedUnit.name,
        rent: selectedUnit.rentEntireUnit ? selectedUnit.defaultRentPrice : undefined,
      };
    }
    if (selectedProperty) {
      if (selectedProperty.propertyType === 'single_unit') {
        return {
          type: 'property',
          name: selectedProperty.address1,
          rent: selectedProperty.rentAmount,
        };
      }
      return {
        type: 'select_unit',
        name: selectedProperty.address1,
        rent: undefined,
      };
    }
    return null;
  }, [selectedProperty, selectedUnit, selectedSubUnit]);

  const formatLeaseDate = (d: Date) => fmtDateInput(d);

  // Default lease: start today, end 1 year from today
  const defaultLeaseDates = () => {
    const today = new Date();
    const end = new Date(today);
    end.setFullYear(today.getFullYear() + 1);
    return { startDate: formatLeaseDate(today), endDate: formatLeaseDate(end) };
  };

  // Reset dependent selections when property changes
  const handlePropertyChange = (propertyId: string) => {
    const property = properties.find(p => p.id === propertyId);
    const shouldAutoSelectUnit = property && property.propertyType !== 'multi_unit' && property.rentCompleteProperty === false;
    const autoUnitId = shouldAutoSelectUnit ? property.units?.[0]?.id || '' : '';
    const { startDate, endDate } = defaultLeaseDates();

    setFormData(prev => ({
      ...prev,
      propertyId,
      unitId: autoUnitId,
      subUnitId: '',
      // When editing, never silently replace the tenant's agreed rent.
      rentAmount: isEditing ? prev.rentAmount : '',
      startDate: prev.startDate || startDate,
      endDate: prev.endDate || endDate,
    }));
    setShowPropertyDropdown(false);
    setPropertySearch('');

    // Auto-set rent for single unit properties
    if (!isEditing && property?.propertyType === 'single_unit' && property.rentAmount) {
      setFormData(prev => ({ ...prev, rentAmount: property.rentAmount?.toString() || '' }));
    }
  };

  // Reset sub-unit when unit changes
  const handleUnitChange = (unitId: string) => {
    const { startDate, endDate } = defaultLeaseDates();
    setFormData(prev => ({
      ...prev,
      unitId,
      subUnitId: '',
      rentAmount: isEditing ? prev.rentAmount : '',
      startDate: prev.startDate || startDate,
      endDate: prev.endDate || endDate,
    }));
    setShowUnitDropdown(false);

    // Auto-set rent if rentEntireUnit is true
    const unit = availableUnits.find(u => u.id === unitId);
    if (!isEditing && unit?.rentEntireUnit && unit.defaultRentPrice) {
      setFormData(prev => ({ ...prev, rentAmount: unit.defaultRentPrice?.toString() || '' }));
    }
  };

  // Set rent when sub-unit changes
  const handleSubUnitChange = (subUnitId: string) => {
    const { startDate, endDate } = defaultLeaseDates();
    setFormData(prev => ({
      ...prev,
      subUnitId,
      rentAmount: isEditing ? prev.rentAmount : '',
      startDate: prev.startDate || startDate,
      endDate: prev.endDate || endDate,
    }));
    setShowSubUnitDropdown(false);

    // Auto-set rent for room
    const subUnit = availableSubUnits.find(s => s.id === subUnitId);
    if (!isEditing && subUnit?.rentPrice) {
      setFormData(prev => ({ ...prev, rentAmount: subUnit.rentPrice?.toString() || '' }));
    }
  };

  const pickImage = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    
    if (status !== 'granted') {
      Alert.alert('Permission Required', 'Please allow access to your photo library.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });

    if (!result.canceled && result.assets[0]) {
      setFormData(prev => ({ ...prev, photo: result.assets[0].uri }));
    }
  };

  const removePhoto = () => {
    setFormData(prev => ({ ...prev, photo: '' }));
  };

  const removeIdProof = (slot: 1 | 2) => {
    const key = slot === 1 ? 'idProof1' : 'idProof2';
    setFormData(prev => ({ ...prev, [key]: '' }));
  };

  const pickIdProof = async (slot: 1 | 2) => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission Required', 'Please allow access to your photo library.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 0.85,
    });
    if (!result.canceled && result.assets[0]) {
      const key = slot === 1 ? 'idProof1' : 'idProof2';
      setFormData(prev => ({ ...prev, [key]: result.assets[0].uri }));
    }
  };

  const handleSubmit = async () => {
    // Last name is optional (some tenants use a single name, e.g. from applications).
    if (!formData.firstName.trim()) {
      Alert.alert('Error', 'Please enter a first name');
      return;
    }
    if (!formData.email.trim()) {
      Alert.alert('Error', 'Please enter email address');
      return;
    }

    // Tenant on a signed/active lease: only personal details are editable. Unit, room,
    // rent and dates belong to the lease, so they're left exactly as they are.
    if (isEditing && id && leaseLock) {
      setIsSubmitting(true);
      try {
        let photoUrl = formData.photo;
        if (formData.photo && !formData.photo.startsWith('http') && user?.id) {
          const result = await uploadImage(formData.photo, STORAGE_BUCKETS.TENANT_PHOTOS, `tenants/${user.id}`);
          if (result.success && result.url) photoUrl = result.url;
        }
        let idProof1Url = formData.idProof1;
        if (formData.idProof1 && !formData.idProof1.startsWith('http') && user?.id) {
          const result = await uploadImage(formData.idProof1, STORAGE_BUCKETS.TENANT_PHOTOS, `tenants/${user.id}/id-proofs`);
          if (result.success && result.url) idProof1Url = result.url;
        }
        let idProof2Url = formData.idProof2;
        if (formData.idProof2 && !formData.idProof2.startsWith('http') && user?.id) {
          const result = await uploadImage(formData.idProof2, STORAGE_BUCKETS.TENANT_PHOTOS, `tenants/${user.id}/id-proofs`);
          if (result.success && result.url) idProof2Url = result.url;
        }
        await updateTenant(id, {
          firstName: formData.firstName.trim(),
          lastName: formData.lastName.trim(),
          email: formData.email.trim(),
          phone: formData.phone.trim(),
          photo: photoUrl || undefined,
          idProof1: idProof1Url || undefined,
          idProof2: idProof2Url || undefined,
        });
        // Same as a normal edit: no success alert, just navigate back.
        setTimeout(() => {
          router.back();
        }, 100);
      } catch (error) {
        console.error('Error saving tenant:', error);
        Alert.alert('Error', 'Failed to save tenant. Please try again.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (!formData.propertyId) {
      Alert.alert('Error', 'Please select a property');
      return;
    }
    
    // Validate unit selection for multi-unit properties
    // (An existing whole-property tenancy being edited doesn't need a unit.)
    const keepsWholeProperty = isEditing && !!activeLink?.wholeProperty && !formData.unitId;
    if (selectedProperty?.propertyType === 'multi_unit' && !formData.unitId && !keepsWholeProperty) {
      Alert.alert('Error', 'Please select a unit');
      return;
    }
    
    // Validate room selection if unit is rented by room
    if (selectedUnit && !selectedUnit.rentEntireUnit && availableSubUnits.length > 0 && !formData.subUnitId) {
      Alert.alert('Error', 'Please select a room');
      return;
    }

    if (!formData.startDate) {
      Alert.alert('Error', 'Please select a lease start date');
      return;
    }
    if (!formData.endDate) {
      Alert.alert('Error', 'Please select a lease end date');
      return;
    }
    if (toValidDate(formData.endDate) <= toValidDate(formData.startDate)) {
      Alert.alert('Error', 'Lease end date must be after the start date');
      return;
    }

    if (!formData.rentAmount.trim() || parseFloat(formData.rentAmount) <= 0) {
      Alert.alert('Error', 'Please enter a valid rent amount');
      return;
    }

    // Enforce exclusive single-tenant rule: only one primary tenant may be
    // assigned to a given room/unit/property at a time. Block if another
    // tenant's lease dates overlap the new one — including future-dated
    // leases, since a scheduled future tenant still "owns" that slot.
    // (Multi-tenant rooms are intentionally out of scope for now.)
    const newStart = toValidDate(formData.startDate);
    const newEnd = toValidDate(formData.endDate);
    const conflictingTenant = useTenantStore.getState().tenants.find(t => {
      if (isEditing && t.id === id) return false;
      if (formData.subUnitId) {
        if (String(t.subUnitId) !== String(formData.subUnitId)) return false;
      } else if (formData.unitId) {
        if (String(t.unitId) !== String(formData.unitId) || t.subUnitId) return false;
      } else {
        if (String(t.propertyId) !== String(formData.propertyId) || t.unitId) return false;
      }
      const existingStart = t.startDate ? toValidDate(t.startDate) : new Date(0);
      const existingEnd = t.endDate ? toValidDate(t.endDate) : new Date(9999, 11, 31);
      return newStart <= existingEnd && newEnd >= existingStart;
    });

    if (conflictingTenant) {
      const existingRange = `${conflictingTenant.startDate || '—'} to ${isOpenEndedDate(conflictingTenant.endDate) ? 'ongoing' : (conflictingTenant.endDate || '—')}`;
      Alert.alert(
        'Room Already Assigned',
        `${conflictingTenant.firstName} ${conflictingTenant.lastName} already has a lease here (${existingRange}) that overlaps these dates. Only one tenant can be assigned to this room/unit at a time.`
      );
      return;
    }

    setIsSubmitting(true);
    
    try {
      // Upload photo to Supabase Storage if it's a local file
      let photoUrl = formData.photo;
      if (formData.photo && !formData.photo.startsWith('http') && user?.id) {
        const folder = `tenants/${user.id}`;
        const result = await uploadImage(formData.photo, STORAGE_BUCKETS.TENANT_PHOTOS, folder);
        if (result.success && result.url) {
          photoUrl = result.url;
        } else {
          console.warn('Image upload failed:', result.error);
        }
      }

      // Upload ID proofs to Supabase Storage if they are local files
      let idProof1Url = formData.idProof1;
      if (formData.idProof1 && !formData.idProof1.startsWith('http') && user?.id) {
        const result = await uploadImage(formData.idProof1, STORAGE_BUCKETS.TENANT_PHOTOS, `tenants/${user.id}/id-proofs`);
        if (result.success && result.url) idProof1Url = result.url;
      }
      let idProof2Url = formData.idProof2;
      if (formData.idProof2 && !formData.idProof2.startsWith('http') && user?.id) {
        const result = await uploadImage(formData.idProof2, STORAGE_BUCKETS.TENANT_PHOTOS, `tenants/${user.id}/id-proofs`);
        if (result.success && result.url) idProof2Url = result.url;
      }

      // Build unit name for display
      let unitName = '';
      if (selectedSubUnit) {
        unitName = `${selectedUnit?.name} - ${selectedSubUnit.name}`;
      } else if (selectedUnit) {
        unitName = selectedUnit.name;
      }

      // Keep rent amount in sync with the room/unit/property screens — the
      // tenant's actual contracted rent is the source of truth for an
      // occupied slot, so mirror it onto whichever level this tenant is
      // assigned to. Best-effort only: never let this block tenant creation.
      try {
        const parsedRent = parseFloat(formData.rentAmount);
        const propertyStore = usePropertyStore.getState();
        if (formData.subUnitId && formData.unitId) {
          await propertyStore.updateSubUnit(formData.propertyId, formData.unitId, formData.subUnitId, { rentPrice: parsedRent });
        } else if (formData.unitId) {
          await propertyStore.updateUnit(formData.propertyId, formData.unitId, { defaultRentPrice: parsedRent });
        } else {
          await propertyStore.updateProperty(formData.propertyId, { rentAmount: parsedRent });
        }
      } catch (syncError) {
        console.warn('Could not sync rent to room/unit/property (non-blocking):', syncError);
      }

      if (isEditing && id) {
        // Update existing tenant
        await updateTenant(id, {
          firstName: formData.firstName.trim(),
          lastName: formData.lastName.trim(),
          email: formData.email.trim(),
          phone: formData.phone.trim(),
          propertyId: formData.propertyId,
          unitId: formData.unitId || undefined,
          unitName: unitName || undefined,
          startDate: formData.startDate || undefined,
          endDate: formData.endDate || undefined,
          rentAmount: formData.rentAmount ? parseFloat(formData.rentAmount) : undefined,
          photo: photoUrl || undefined,
          idProof1: idProof1Url || undefined,
          idProof2: idProof2Url || undefined,
        });

        // Keep the tenant's active property link in step with the edit — the tenant app
        // reads unit/room/rent from the link, so it must not drift from the tenant record.
        if (activeLink?.id && formData.propertyId === existingTenant?.propertyId) {
          const { error: linkErr } = await supabase
            .from('tenant_property_links')
            .update({
              unit_id: formData.unitId || null,
              sub_unit_id: formData.subUnitId || null,
              rent_amount: parseFloat(formData.rentAmount),
            })
            .eq('id', activeLink.id);
          if (linkErr) console.warn('Could not update tenant property link (non-blocking):', linkErr);
        }
      } else {
        if (!user?.id) {
          Alert.alert('Error', 'You must be signed in to invite a tenant.');
          setIsSubmitting(false);
          return;
        }

        // If this tenant was added from an application, delete it
        if (applicationId) {
          const { supabase } = await import('@/lib/supabase');
          
          console.log('🔄 Processing application conversion for applicationId:', applicationId);
          
          // Get application details BEFORE deleting
          const { data: application } = await supabase
            .from('applications')
            .select('id, applicant_email, applicant_name, property_id')
            .eq('id', applicationId)
            .maybeSingle();
          
          console.log('📧 Application to delete:', application);
          
          if (!application) {
            console.error('❌ Application not found with ID:', applicationId);
          } else {
            // Delete the application record
            const { error: deleteError, count } = await supabase
              .from('applications')
              .delete({ count: 'exact' })
              .eq('id', applicationId);
            
            if (deleteError) {
              console.error('❌ Error deleting application:', deleteError);
            } else {
              console.log('✅ Application deleted successfully. Rows deleted:', count);
            }
            
            // Verify deletion
            const { data: checkDeleted } = await supabase
              .from('applications')
              .select('id')
              .eq('id', applicationId)
              .maybeSingle();
            
            if (checkDeleted) {
              console.error('⚠️ WARNING: Application still exists after delete!', checkDeleted);
            } else {
              console.log('✅ VERIFIED: Application', applicationId, 'no longer exists in database');
            }
            
            // Log what we deleted
            console.log('🗑️ DELETED APPLICATION:', {
              id: applicationId,
              email: application.applicant_email,
              name: application.applicant_name
            });
            
            // Try to update applicant status (silently, don't fail if RLS blocks it)
            await supabase
              .from('applicants')
              .update({ status: 'converted_to_tenant', updated_at: new Date().toISOString() })
              .eq('email', application.applicant_email.toLowerCase())
              .eq('property_id', application.property_id);
            console.log('ℹ️ Attempted to update applicant status for:', application.applicant_email);
          }
        }

        // Create the tenant record FIRST so the Edge Function can reference it
        // via FK when inserting into tenant_property_links (autoActivate: true).
        // Email is lowercased so the Edge Function's lookup (which normalizes
        // to lowercase) always finds this row.
        await addTenant({
          firstName: formData.firstName.trim(),
          lastName: formData.lastName.trim(),
          email: formData.email.trim().toLowerCase(),
          phone: formData.phone.trim(),
          propertyId: formData.propertyId,
          unitId: formData.unitId || undefined,
          unitName: unitName || undefined,
          startDate: formData.startDate || undefined,
          endDate: formData.endDate || undefined,
          rentAmount: formData.rentAmount ? parseFloat(formData.rentAmount) : undefined,
          photo: photoUrl || undefined,
          idProof1: idProof1Url || undefined,
          idProof2: idProof2Url || undefined,
        }, user?.id);

        console.log('🔧 Calling inviteTenantToProperty with params:', {
          propertyId: formData.propertyId,
          tenantEmail: formData.email.trim(),
          tenantName: `${formData.firstName.trim()} ${formData.lastName.trim()}`.trim(),
          unitId: formData.unitId || undefined,
          subUnitId: formData.subUnitId || undefined,
          autoActivate: true,
          rentAmount: formData.rentAmount ? parseFloat(formData.rentAmount) : undefined,
        });

        const inviteResult = await inviteTenantToProperty({
          propertyId: formData.propertyId,
          tenantEmail: formData.email.trim(),
          tenantName: `${formData.firstName.trim()} ${formData.lastName.trim()}`.trim(),
          unitId: formData.unitId || undefined,
          subUnitId: formData.subUnitId || undefined,
          autoActivate: true,
          rentAmount: formData.rentAmount ? parseFloat(formData.rentAmount) : undefined,
        });

        console.log('🔧 inviteTenantToProperty result:', inviteResult);

        // Force refresh both stores so the new tenant shows up immediately
        // everywhere (property cards, tenant lists, Tenant Detail button)
        await Promise.all([
          usePropertyStore.getState().loadFromSupabase(user?.id!, true),
          useTenantStore.getState().loadFromSupabase(user?.id!),
        ]);
        console.log('🔄 Property + tenant stores force refreshed after tenant addition');

        if (!inviteResult || inviteResult.error) {
          // The tenant row was already created, but the property assignment
          // (tenant_property_links) never happened — surface this clearly
          // instead of a misleading "Success" message, so the user knows to retry.
          console.warn('Invite failed but tenant record was saved:', inviteResult?.error);
          Alert.alert(
            'Tenant Saved, But Not Assigned',
            `${inviteResult?.error || 'An unknown error occurred.'}\n\nThe tenant was saved, but could not be linked to the property. Please edit the tenant and try again.`,
            [{ text: 'OK', onPress: () => router.back() }]
          );
          return;
        }

        // Show success message — note when email couldn't be sent
        // A new tenant has no password until they open the email link, so an in-app
        // notification alone can't reach them.
        const emailFailed =
          inviteResult?.emailQueued === false &&
          (inviteResult?.inviteFlow === 'applicant' || !inviteResult?.notificationQueued);
        const successMessage = emailFailed
          ? "Tenant has been saved, but the invite email could not be sent, so they can't sign in yet. Please follow up with them directly or resend later."
          : inviteResult?.notificationQueued
          ? 'Tenant has been assigned to the property. They can now view their property details in the app.'
          : 'Tenant has been assigned to the property and will receive an email confirmation.';

        Alert.alert('Success', successMessage, [
          {
            text: 'OK',
            onPress: () => {
              // Navigate back and trigger refresh
              router.back();
            }
          }
        ]);
        return;
      }
      
      // Edit mode - no success alert, just navigate back
      setTimeout(() => {
        router.back();
      }, 100);
    } catch (error) {
      console.error('Error saving tenant:', error);
      Alert.alert('Error', 'Failed to save tenant. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Build property options
  const propertyOptions = properties.map(p => ({
    id: p.id,
    label: `${p.address1 || 'Unknown'}, ${p.city}`,
    type: p.propertyType,
  }));

  const filteredPropertyOptions = propertySearch.trim()
    ? propertyOptions.filter(o => o.label.toLowerCase().includes(propertySearch.toLowerCase()))
    : propertyOptions;

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 12, borderBottomColor: borderColor }]}>
        <TouchableOpacity onPress={() => router.back()}>
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>
          {isEditing ? 'Edit Tenant' : 'New Tenant'}
        </ThemedText>
        <View style={{ width: 24 }} />
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardView}
        keyboardVerticalOffset={insets.top + 60}
      >
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 100 }]}
          showsVerticalScrollIndicator={false}
        >
          {/* Photo Upload */}
          <View style={styles.photoSection}>
            <View style={styles.photoContainer}>
              <TouchableOpacity onPress={pickImage}>
                {formData.photo ? (
                  <Image source={{ uri: formData.photo }} style={styles.photo} />
                ) : (
                  <View style={[styles.photoPlaceholder, { backgroundColor: isDark ? '#26282C' : '#E5E5E7', borderColor }]}>
                    <MaterialCommunityIcons name="camera-plus" size={48} color={secondaryTextColor} />
                  </View>
                )}
              </TouchableOpacity>
              {!!formData.photo && (
                <TouchableOpacity onPress={removePhoto} style={styles.removeBadge} hitSlop={8}>
                  <MaterialCommunityIcons name="close-circle" size={24} color="#ef4444" />
                </TouchableOpacity>
              )}
            </View>
            <ThemedText style={[styles.photoLabel, { color: secondaryTextColor }]}>
              Upload Photo (Optional)
            </ThemedText>
          </View>

          {/* ID Proofs */}
          <View style={[styles.formSection, { marginTop: 0 }]}>
            <ThemedText style={[styles.sectionTitle, { color: textColor }]}>ID Proofs (Optional)</ThemedText>
            <View style={styles.row}>
              {/* ID Proof 1 */}
              <View style={[styles.inputGroup, { flex: 1, alignItems: 'center' }]}>
                <View style={styles.idProofWrapper}>
                  <TouchableOpacity
                    onPress={() => pickIdProof(1)}
                    style={[styles.idProofContainer, { backgroundColor: isDark ? '#26282C' : '#E5E5E7', borderColor }]}
                  >
                    {formData.idProof1 ? (
                      <Image source={{ uri: formData.idProof1 }} style={styles.idProofImage} />
                    ) : (
                      <MaterialCommunityIcons name="card-account-details-outline" size={32} color={secondaryTextColor} />
                    )}
                  </TouchableOpacity>
                  {!!formData.idProof1 && (
                    <TouchableOpacity onPress={() => removeIdProof(1)} style={styles.removeBadge} hitSlop={8}>
                      <MaterialCommunityIcons name="close-circle" size={22} color="#ef4444" />
                    </TouchableOpacity>
                  )}
                </View>
                <ThemedText style={[styles.photoLabel, { color: secondaryTextColor, marginTop: 4 }]}>ID Proof 1</ThemedText>
              </View>
              {/* ID Proof 2 */}
              <View style={[styles.inputGroup, { flex: 1, alignItems: 'center' }]}>
                <View style={styles.idProofWrapper}>
                  <TouchableOpacity
                    onPress={() => pickIdProof(2)}
                    style={[styles.idProofContainer, { backgroundColor: isDark ? '#26282C' : '#E5E5E7', borderColor }]}
                  >
                    {formData.idProof2 ? (
                      <Image source={{ uri: formData.idProof2 }} style={styles.idProofImage} />
                    ) : (
                      <MaterialCommunityIcons name="card-account-details-outline" size={32} color={secondaryTextColor} />
                    )}
                  </TouchableOpacity>
                  {!!formData.idProof2 && (
                    <TouchableOpacity onPress={() => removeIdProof(2)} style={styles.removeBadge} hitSlop={8}>
                      <MaterialCommunityIcons name="close-circle" size={22} color="#ef4444" />
                    </TouchableOpacity>
                  )}
                </View>
                <ThemedText style={[styles.photoLabel, { color: secondaryTextColor, marginTop: 4 }]}>ID Proof 2</ThemedText>
              </View>
            </View>
          </View>

          {/* Form Fields */}
          <View style={styles.formSection}>
            {/* First Name and Last Name */}
            <View style={styles.row}>
              <View style={[styles.inputGroup, { flex: 1 }]}>
                <ThemedText style={[styles.label, { color: textColor }]}>First Name *</ThemedText>
                <TextInput
                  style={[styles.input, { backgroundColor: inputBgColor, borderColor, color: textColor }]}
                  placeholder="Enter first name"
                  placeholderTextColor={secondaryTextColor}
                  value={formData.firstName}
                  onChangeText={(text) => setFormData(prev => ({ ...prev, firstName: text }))}
                />
              </View>
              <View style={[styles.inputGroup, { flex: 1 }]}>
                <ThemedText style={[styles.label, { color: textColor }]}>Last Name</ThemedText>
                <TextInput
                  style={[styles.input, { backgroundColor: inputBgColor, borderColor, color: textColor }]}
                  placeholder="Enter last name"
                  placeholderTextColor={secondaryTextColor}
                  value={formData.lastName}
                  onChangeText={(text) => setFormData(prev => ({ ...prev, lastName: text }))}
                />
              </View>
            </View>

            {/* Email */}
            <View style={styles.inputGroup}>
              <ThemedText style={[styles.label, { color: textColor }]}>Email *</ThemedText>
              <TextInput
                style={[styles.input, { backgroundColor: inputBgColor, borderColor, color: textColor }]}
                placeholder="Enter email address"
                placeholderTextColor={secondaryTextColor}
                value={formData.email}
                onChangeText={(text) => setFormData(prev => ({ ...prev, email: text }))}
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>

            {/* Phone */}
            <View style={styles.inputGroup}>
              <ThemedText style={[styles.label, { color: textColor }]}>Phone</ThemedText>
              <TextInput
                style={[styles.input, { backgroundColor: inputBgColor, borderColor, color: textColor }]}
                placeholder="Enter phone number"
                placeholderTextColor={secondaryTextColor}
                value={formData.phone}
                onChangeText={(text) => setFormData(prev => ({ ...prev, phone: text }))}
                keyboardType="phone-pad"
              />
            </View>

            {/* Separator */}
            <View style={[styles.separator, { backgroundColor: borderColor }]} />

            {leaseLock ? (
              // Signed/active lease: tenancy terms are read-only here.
              <View style={[styles.lockCard, { backgroundColor: cardBgColor, borderColor }]}>
                <View style={styles.lockHeader}>
                  <MaterialCommunityIcons name="lock-outline" size={18} color={textColor} />
                  <ThemedText style={[styles.lockTitle, { color: textColor }]}>Set by the lease</ThemedText>
                </View>
                {[
                  { label: 'Property', value: selectedProperty?.address1 || selectedProperty?.name || '—' },
                  {
                    label: 'Unit / room',
                    value: (() => {
                      const unit = selectedProperty?.units?.find(u => u.id === activeLink?.unitId);
                      const room = unit?.subUnits?.find(s => s.id === activeLink?.subUnitId);
                      if (!activeLink) return '—';
                      if (!unit && !room) return 'Entire property';
                      return [unit?.name, room ? `Room ${room.name}` : null].filter(Boolean).join(' · ');
                    })(),
                  },
                  {
                    label: 'Monthly rent',
                    value: leaseLock.rent ? `$${leaseLock.rent.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—',
                  },
                  {
                    label: 'Lease dates',
                    value: `${leaseLock.startDate || '—'} → ${leaseLock.endDate && !isOpenEndedDate(leaseLock.endDate) ? leaseLock.endDate : 'ongoing'}`,
                  },
                ].map(row => (
                  <View key={row.label} style={[styles.lockRow, { borderTopColor: borderColor }]}>
                    <ThemedText style={[styles.lockLabel, { color: secondaryTextColor }]}>{row.label}</ThemedText>
                    <ThemedText style={[styles.lockValue, { color: textColor }]} numberOfLines={2}>{row.value}</ThemedText>
                  </View>
                ))}
                <ThemedText style={[styles.lockHint, { color: secondaryTextColor }]}>
                  To change the unit, room, rent or dates, create a new lease for this tenant.
                </ThemedText>
                <TouchableOpacity
                  style={[styles.lockButton, { borderColor }]}
                  onPress={() => router.push({ pathname: '/lease-detail', params: { id: leaseLock.leaseId } } as any)}
                  accessibilityRole="button"
                  accessibilityLabel="View lease"
                >
                  <ThemedText style={[styles.lockButtonText, { color: textColor }]}>View lease</ThemedText>
                  <MaterialCommunityIcons name="chevron-right" size={18} color={textColor} />
                </TouchableOpacity>
              </View>
            ) : (
            <>
            {/* CASCADING PROPERTY SELECTION */}
            
            {/* Property Selection — autocomplete */}
            <View style={styles.inputGroup}>
              <ThemedText style={[styles.label, { color: textColor }]}>Property Address *</ThemedText>
              <View style={[styles.select, { backgroundColor: inputBgColor, borderColor, paddingHorizontal: 0 }]}>
                <TextInput
                  style={[styles.autocompleteInput, { color: textColor }]}
                  placeholder={selectedProperty ? `${selectedProperty.address1}, ${selectedProperty.city}` : 'Search or select a property'}
                  placeholderTextColor={selectedProperty ? textColor : secondaryTextColor}
                  value={propertySearch}
                  onChangeText={(text) => {
                    setPropertySearch(text);
                    setShowPropertyDropdown(true);
                    setShowUnitDropdown(false);
                    setShowSubUnitDropdown(false);
                    if (!text) {
                      setFormData(prev => ({ ...prev, propertyId: '', unitId: '', subUnitId: '' }));
                    }
                  }}
                  onFocus={() => {
                    setShowPropertyDropdown(true);
                    setShowUnitDropdown(false);
                    setShowSubUnitDropdown(false);
                  }}
                />
                {formData.propertyId ? (
                  <TouchableOpacity
                    onPress={() => {
                      setFormData(prev => ({ ...prev, propertyId: '', unitId: '', subUnitId: '' }));
                      setPropertySearch('');
                      setShowPropertyDropdown(false);
                    }}
                    style={{ paddingHorizontal: 12 }}
                  >
                    <MaterialCommunityIcons name="close-circle" size={18} color={secondaryTextColor} />
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    onPress={() => setShowPropertyDropdown(v => !v)}
                    style={{ paddingHorizontal: 12 }}
                  >
                    <MaterialCommunityIcons name="chevron-down" size={20} color={secondaryTextColor} />
                  </TouchableOpacity>
                )}
              </View>
              {showPropertyDropdown && (
                <View style={[styles.dropdown, { backgroundColor: cardBgColor, borderColor }]}>
                  {filteredPropertyOptions.length === 0 ? (
                    <View style={[styles.dropdownItem, { borderBottomWidth: 0 }]}>
                      <ThemedText style={[styles.dropdownItemText, { color: secondaryTextColor }]}>
                        {propertyOptions.length === 0 ? 'No properties available. Add a property first.' : 'No match found'}
                      </ThemedText>
                    </View>
                  ) : (
                    <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ maxHeight: 220 }}>
                      {filteredPropertyOptions.map((option, index) => (
                        <TouchableOpacity
                          key={option.id}
                          style={[
                            styles.dropdownItem,
                            { borderBottomColor: borderColor },
                            index === filteredPropertyOptions.length - 1 && { borderBottomWidth: 0 }
                          ]}
                          onPress={() => handlePropertyChange(option.id)}
                        >
                          <View style={styles.dropdownItemContent}>
                            <ThemedText style={[styles.dropdownItemText, { color: textColor }]}>
                              {option.label}
                            </ThemedText>
                            <View style={[styles.propertyTypeBadge, { backgroundColor: isDark ? '#26282C' : '#E8E8EA' }]}>
                              <ThemedText style={[styles.propertyTypeText, { color: secondaryTextColor }]}>
                                {option.type === 'single_unit' ? 'Single' : 'Multi'}
                              </ThemedText>
                            </View>
                          </View>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  )}
                </View>
              )}
            </View>

            {/* Unit Selection (only for multi-unit properties) */}
            {selectedProperty?.propertyType === 'multi_unit' && availableUnits.length > 0 && (
              <View style={styles.inputGroup}>
                <ThemedText style={[styles.label, { color: textColor }]}>
                  {isEditing && activeLink?.wholeProperty ? 'Unit' : 'Select Unit *'}
                </ThemedText>
                <TouchableOpacity
                  style={[styles.select, { backgroundColor: inputBgColor, borderColor }]}
                  onPress={() => {
                    setShowUnitDropdown(!showUnitDropdown);
                    setShowPropertyDropdown(false);
                    setShowSubUnitDropdown(false);
                  }}
                >
                  <ThemedText
                    style={[
                      styles.selectText,
                      { color: formData.unitId || (isEditing && activeLink?.wholeProperty) ? textColor : secondaryTextColor },
                    ]}
                  >
                    {selectedUnit
                      ? selectedUnit.name
                      : isEditing && activeLink?.wholeProperty
                        ? 'Entire property'
                        : 'Select a unit'}
                  </ThemedText>
                  <MaterialCommunityIcons name="chevron-down" size={20} color={secondaryTextColor} />
                </TouchableOpacity>
                {showUnitDropdown && (
                  <View style={[styles.dropdown, { backgroundColor: cardBgColor, borderColor }]}>
                    {isEditing && activeLink?.wholeProperty && (
                      <TouchableOpacity
                        style={[styles.dropdownItem, { borderBottomColor: borderColor }]}
                        onPress={() => {
                          setFormData(prev => ({ ...prev, unitId: '', subUnitId: '' }));
                          setShowUnitDropdown(false);
                        }}
                      >
                        <ThemedText style={[styles.dropdownItemText, { color: textColor }]}>Entire property</ThemedText>
                      </TouchableOpacity>
                    )}
                    {availableUnits.map((unit, index) => (
                      <TouchableOpacity
                        key={unit.id}
                        style={[
                          styles.dropdownItem, 
                          { borderBottomColor: borderColor },
                          index === availableUnits.length - 1 && { borderBottomWidth: 0 }
                        ]}
                        onPress={() => handleUnitChange(unit.id)}
                      >
                        <View style={styles.dropdownItemContent}>
                          <View>
                            <ThemedText style={[styles.dropdownItemText, { color: textColor }]}>
                              {unit.name}
                            </ThemedText>
                            {unit.bedrooms && (
                              <ThemedText style={[styles.dropdownItemSubtext, { color: secondaryTextColor }]}>
                                {unit.bedrooms} bed • {unit.bathrooms || 1} bath
                              </ThemedText>
                            )}
                          </View>
                          <View style={[styles.propertyTypeBadge, { backgroundColor: unit.rentEntireUnit ? '#dcfce7' : '#fef3c7' }]}>
                            <ThemedText style={[styles.propertyTypeText, { color: unit.rentEntireUnit ? '#166534' : '#92400e' }]}>
                              {unit.rentEntireUnit ? 'Entire Unit' : 'By Room'}
                            </ThemedText>
                          </View>
                        </View>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              </View>
            )}

            {/* Sub-Unit/Room Selection (only if unit is rented by room) */}
            {selectedUnit && (!selectedUnit.rentEntireUnit || isByRoomProperty) && availableSubUnits.length > 0 && (
              <View style={styles.inputGroup}>
                <ThemedText style={[styles.label, { color: textColor }]}>Select Room *</ThemedText>
                <TouchableOpacity
                  style={[styles.select, { backgroundColor: inputBgColor, borderColor }]}
                  onPress={() => {
                    setShowSubUnitDropdown(!showSubUnitDropdown);
                    setShowPropertyDropdown(false);
                    setShowUnitDropdown(false);
                  }}
                >
                  <ThemedText style={[styles.selectText, { color: formData.subUnitId ? textColor : secondaryTextColor }]}>
                    {selectedSubUnit ? selectedSubUnit.name : 'Select a room'}
                  </ThemedText>
                  <MaterialCommunityIcons name="chevron-down" size={20} color={secondaryTextColor} />
                </TouchableOpacity>
                {showSubUnitDropdown && (
                  <View style={[styles.dropdown, { backgroundColor: cardBgColor, borderColor }]}>
                    {availableSubUnits.map((subUnit, index) => (
                      <TouchableOpacity
                        key={subUnit.id}
                        style={[
                          styles.dropdownItem, 
                          { borderBottomColor: borderColor },
                          index === availableSubUnits.length - 1 && { borderBottomWidth: 0 }
                        ]}
                        onPress={() => handleSubUnitChange(subUnit.id)}
                      >
                        <View style={styles.dropdownItemContent}>
                          <View>
                            <ThemedText style={[styles.dropdownItemText, { color: textColor }]}>
                              {subUnit.name}
                            </ThemedText>
                            {subUnit.rentPrice && (
                              <ThemedText style={[styles.dropdownItemSubtext, { color: secondaryTextColor }]}>
                                ${subUnit.rentPrice}/mo
                              </ThemedText>
                            )}
                          </View>
                          {subUnit.tenantName ? (
                            <View style={[styles.propertyTypeBadge, { backgroundColor: '#fee2e2' }]}>
                              <ThemedText style={[styles.propertyTypeText, { color: '#991b1b' }]}>
                                Occupied
                              </ThemedText>
                            </View>
                          ) : (
                            <View style={[styles.propertyTypeBadge, { backgroundColor: '#dcfce7' }]}>
                              <ThemedText style={[styles.propertyTypeText, { color: '#166534' }]}>
                                Available
                              </ThemedText>
                            </View>
                          )}
                        </View>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              </View>
            )}

            {/* Info Box showing what's selected */}
            {rentalInfo && rentalInfo.type !== 'select_unit' && rentalInfo.type !== 'select_room' && (
              <View style={[styles.infoBox, { backgroundColor: infoBgColor }]}>
                <MaterialCommunityIcons name="information-outline" size={20} color={infoTextColor} />
                <View style={styles.infoContent}>
                  <ThemedText style={[styles.infoTitle, { color: infoTextColor }]}>
                    Assigning to: {rentalInfo.name}
                  </ThemedText>
                  {rentalInfo.rent && (
                    <ThemedText style={[styles.infoText, { color: infoTextColor }]}>
                      Monthly Rent: ${rentalInfo.rent}
                    </ThemedText>
                  )}
                </View>
              </View>
            )}

            {/* Separator */}
            <View style={[styles.separator, { backgroundColor: borderColor }]} />

            {/* Start Date and End Date — calendar pickers */}
            <View style={styles.row}>
              <View style={[styles.inputGroup, { flex: 1 }]}>
                <ThemedText style={[styles.label, { color: textColor }]}>Lease Start *</ThemedText>
                <TouchableOpacity
                  style={[styles.input, { backgroundColor: inputBgColor, borderColor, justifyContent: 'center' }]}
                  onPress={() => { setShowEndDatePicker(false); setShowStartDatePicker(true); }}
                >
                  <ThemedText style={{ color: formData.startDate ? textColor : secondaryTextColor }}>
                    {formData.startDate || 'MM/DD/YYYY'}
                  </ThemedText>
                </TouchableOpacity>
              </View>
              <View style={[styles.inputGroup, { flex: 1 }]}>
                <ThemedText style={[styles.label, { color: textColor }]}>Lease End *</ThemedText>
                <TouchableOpacity
                  style={[
                    styles.input,
                    { backgroundColor: inputBgColor, borderColor, justifyContent: 'center' },
                    formData.isOpenEnded && { opacity: 0.5 },
                  ]}
                  disabled={formData.isOpenEnded}
                  onPress={() => { setShowStartDatePicker(false); setShowEndDatePicker(true); }}
                >
                  <ThemedText style={{ color: formData.endDate ? textColor : secondaryTextColor }}>
                    {formData.isOpenEnded ? 'No end date' : (formData.endDate || 'MM/DD/YYYY')}
                  </ThemedText>
                </TouchableOpacity>
              </View>
            </View>

            {/* Open-ended / month-to-month toggle */}
            <TouchableOpacity
              style={styles.checkboxRow}
              onPress={() => setFormData(prev => ({
                ...prev,
                isOpenEnded: !prev.isOpenEnded,
                endDate: !prev.isOpenEnded ? OPEN_ENDED_END_DATE : '',
              }))}
            >
              <View style={[
                styles.checkbox,
                {
                  borderColor: formData.isOpenEnded ? primaryColor : borderColor,
                  backgroundColor: formData.isOpenEnded ? primaryColor : 'transparent',
                },
              ]}>
                {formData.isOpenEnded && (
                  <MaterialCommunityIcons name="check" size={14} color={onPrimaryColor} />
                )}
              </View>
              <ThemedText style={[styles.checkboxLabel, { color: textColor }]}>
                No end date (month-to-month)
              </ThemedText>
            </TouchableOpacity>

            <AppDatePicker
              visible={showStartDatePicker}
              value={formData.startDate}
              onConfirm={(date) => {
                setFormData(prev => ({ ...prev, startDate: formatLeaseDate(date) }));
                setShowStartDatePicker(false);
              }}
              onCancel={() => setShowStartDatePicker(false)}
              title="Lease Start"
            />
            {!formData.isOpenEnded && (
              <AppDatePicker
                visible={showEndDatePicker}
                value={formData.endDate}
                onConfirm={(date) => {
                  setFormData(prev => ({ ...prev, endDate: formatLeaseDate(date) }));
                  setShowEndDatePicker(false);
                }}
                onCancel={() => setShowEndDatePicker(false)}
                title="Lease End"
              />
            )}

            {/* Rent Amount */}
            <View style={styles.inputGroup}>
              <ThemedText style={[styles.label, { color: textColor }]}>Rent Amount *</ThemedText>
              <View style={styles.currencyInput}>
                <MaterialCommunityIcons name="currency-usd" size={20} color={secondaryTextColor} style={styles.currencyIcon} />
                <TextInput
                  style={[styles.input, styles.inputWithCurrency, { backgroundColor: inputBgColor, borderColor, color: textColor }]}
                  placeholder="0.00"
                  placeholderTextColor={secondaryTextColor}
                  value={formData.rentAmount}
                  onChangeText={(text) => setFormData(prev => ({ ...prev, rentAmount: text }))}
                  keyboardType="decimal-pad"
                />
              </View>
            </View>
            </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Footer Submit Button */}
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16, borderTopColor: borderColor, backgroundColor: isDark ? bgColor : 'rgba(246, 247, 248, 0.95)' }]}>
        <TouchableOpacity
          style={[styles.submitButton, { backgroundColor: primaryColor, opacity: isSubmitting ? 0.7 : 1 }]}
          onPress={handleSubmit}
          disabled={isSubmitting}
        >
          {isSubmitting ? (
            <View style={styles.submitButtonContent}>
              <ActivityIndicator size="small" color={onPrimaryColor} />
              <ThemedText style={[styles.submitButtonText, { color: onPrimaryColor }]}>Saving...</ThemedText>
            </View>
          ) : (
            <ThemedText style={[styles.submitButtonText, { color: onPrimaryColor }]}>
              {isEditing ? 'Save Changes' : 'Add Tenant'}
            </ThemedText>
          )}
        </TouchableOpacity>
      </View>

      {/* Loading Overlay */}
      <Modal visible={isSubmitting} transparent animationType="fade">
        <View style={styles.loadingOverlay}>
          <View style={[styles.loadingCard, { backgroundColor: cardBgColor }]}>
            <ActivityIndicator size="large" color={primaryColor} />
            <ThemedText style={[styles.loadingText, { color: textColor }]}>
              Saving tenant...
            </ThemedText>
            <ThemedText style={[styles.loadingSubtext, { color: secondaryTextColor }]}>
              {formData.photo ? 'Uploading photo...' : 'Please wait'}
            </ThemedText>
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
  checkboxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
    marginBottom: 4,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxLabel: {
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
  keyboardView: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  photoSection: {
    alignItems: 'center',
    paddingVertical: 24,
  },
  photoContainer: {
    marginBottom: 12,
    position: 'relative',
    alignSelf: 'center',
  },
  removeBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    backgroundColor: '#fff',
    borderRadius: 12,
  },
  idProofWrapper: {
    position: 'relative',
  },
  photo: {
    width: 112,
    height: 112,
    borderRadius: 56,
    borderWidth: 4,
    borderColor: '#fff',
  },
  photoPlaceholder: {
    width: 112,
    height: 112,
    borderRadius: 56,
    borderWidth: 4,
    borderColor: '#fff',
    justifyContent: 'center',
    alignItems: 'center',
  },
  photoLabel: {
    fontSize: 14,
    textAlign: 'center',
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 8,
  },
  idProofContainer: {
    width: 120,
    height: 90,
    borderRadius: 10,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  idProofImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  formSection: {
    gap: 16,
  },
  row: {
    flexDirection: 'row',
    gap: 16,
  },
  inputGroup: {
    gap: 8,
  },
  label: {
    fontSize: 16,
    fontWeight: '500',
  },
  input: {
    height: 56,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    fontSize: 16,
  },
  select: {
    height: 56,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  selectText: {
    fontSize: 16,
    flex: 1,
  },
  autocompleteInput: {
    flex: 1,
    fontSize: 16,
    paddingHorizontal: 16,
    height: 56,
  },
  dropdown: {
    marginTop: 8,
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
    maxHeight: 250,
  },
  dropdownItem: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  dropdownItemContent: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  dropdownItemText: {
    fontSize: 16,
  },
  dropdownItemSubtext: {
    fontSize: 12,
    marginTop: 2,
  },
  propertyTypeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    marginLeft: 8,
  },
  propertyTypeText: {
    fontSize: 10,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  separator: {
    height: 1,
    marginVertical: 8,
  },
  lockCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 4,
  },
  lockHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  lockTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  lockRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  lockLabel: {
    fontSize: 14,
  },
  lockValue: {
    fontSize: 14,
    fontWeight: '500',
    flexShrink: 1,
    textAlign: 'right',
  },
  lockHint: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
  },
  lockButton: {
    marginTop: 12,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  lockButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  infoBox: {
    flexDirection: 'row',
    padding: 12,
    borderRadius: 12,
    gap: 12,
    alignItems: 'flex-start',
  },
  infoContent: {
    flex: 1,
  },
  infoTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  infoText: {
    fontSize: 13,
    marginTop: 2,
  },
  currencyInput: {
    flexDirection: 'row',
    alignItems: 'center',
    position: 'relative',
  },
  currencyIcon: {
    position: 'absolute',
    left: 16,
    zIndex: 1,
  },
  inputWithCurrency: {
    flex: 1,
    paddingLeft: 48,
  },
  footer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    paddingTop: 16,
    borderTopWidth: 1,
  },
  submitButton: {
    width: '100%',
    height: 56,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitButtonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  submitButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  loadingOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingCard: {
    padding: 32,
    borderRadius: 16,
    alignItems: 'center',
    gap: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 5,
  },
  loadingText: {
    fontSize: 18,
    fontWeight: '600',
  },
  loadingSubtext: {
    fontSize: 14,
  },
});
