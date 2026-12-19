import React, { useEffect, useMemo, useState } from 'react';
import {
  StyleSheet,
  View,
  TouchableOpacity,
  SectionList,
  ActivityIndicator,
  TextInput,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ChatAvatar, ChatHeader, EmptyState, useChatColors } from '@/components/messaging/chat-ui';
import { useTenantStore } from '@/store/tenantStore';
import { usePropertyStore } from '@/store/propertyStore';
import messageService from '@/services/messageService';
import { useAuthStore } from '@/store/authStore';
import { supabase, fetchManagedPropertyIds } from '@/lib/supabase';
import { resolveTenantLogin, findProfileIdByEmail } from '@/lib/tenantLogin';

interface TenantListItem {
  id: string;
  userId?: string; // Auth user ID if tenant has signed up
  firstName: string;
  lastName: string;
  email: string;
  propertyId: string;
  propertyName?: string;
  phone?: string;
  source: 'tenant' | 'applicant';
  applicationId?: string;
  applicationStatus?: string;
}

// Applicants the landlord can message: anyone with a live (not rejected/withdrawn) application.
const MESSAGEABLE_APPLICATION_STATUSES = [
  'submitted',
  'under_review',
  'approved',
  'lease_ready',
  'lease_sent',
  'lease_signed',
  'move_in_approved',
];

const STATUS_LABELS: Record<string, string> = {
  submitted: 'Applied',
  under_review: 'In review',
  approved: 'Approved',
  lease_ready: 'Lease ready',
  lease_sent: 'Lease sent',
  lease_signed: 'Lease signed',
  move_in_approved: 'Moving in',
};

export default function StartChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const c = useChatColors();

  const [applicants, setApplicants] = useState<TenantListItem[]>([]);
  const [applicantsLoaded, setApplicantsLoaded] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [messagingId, setMessagingId] = useState<string | null>(null);

  const { tenants: allTenants, loadFromSupabase: loadTenantsFromSupabase } = useTenantStore();
  const { getPropertyById, loadFromSupabase: loadPropertiesFromSupabase } = usePropertyStore();
  const { user } = useAuthStore();

  useEffect(() => {
    if (!user?.id) return;
    Promise.all([loadPropertiesFromSupabase(user.id), loadTenantsFromSupabase(user.id)]).catch((err) =>
      console.error('Error loading store data:', err)
    );
    loadApplicants(user.id);
  }, [user?.id]);

  const loadApplicants = async (landlordId: string) => {
    try {
      // Property managers also see applicants on the properties they manage (none for landlords).
      const managedIds = await fetchManagedPropertyIds(landlordId);
      const propertyQuery = supabase.from('properties').select('id, name, address1');
      const { data: propertyRows } = await (managedIds.length > 0
        ? propertyQuery.or(`user_id.eq.${landlordId},id.in.(${managedIds.join(',')})`)
        : propertyQuery.eq('user_id', landlordId));

      const propertyIds = (propertyRows || []).map((p: any) => p.id);
      if (propertyIds.length === 0) {
        setApplicants([]);
        return;
      }
      const propertyLabel = (id: string) => {
        const p = (propertyRows || []).find((row: any) => row.id === id);
        return p?.name || p?.address1 || 'Property';
      };

      const { data, error } = await supabase
        .from('applications')
        .select('id, user_id, property_id, applicant_name, applicant_email, status')
        .in('status', MESSAGEABLE_APPLICATION_STATUSES)
        .in('property_id', propertyIds)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Error loading applicants:', error);
        return;
      }

      setApplicants(
        (data || [])
          .filter((app: any) => !!app.applicant_email || !!app.user_id)
          .map((app: any) => {
            const names = (app.applicant_name || '').trim().split(/\s+/).filter(Boolean);
            return {
              id: `app-${app.id}`,
              userId: app.user_id || undefined,
              firstName: names[0] || app.applicant_email || 'Applicant',
              lastName: names.slice(1).join(' '),
              email: app.applicant_email || '',
              propertyId: app.property_id,
              propertyName: propertyLabel(app.property_id),
              source: 'applicant' as const,
              applicationId: app.id,
              applicationStatus: app.status,
            };
          })
      );
    } catch (error) {
      console.error('Error loading applicants:', error);
    } finally {
      setApplicantsLoaded(true);
    }
  };

  const tenants = useMemo<TenantListItem[]>(
    () =>
      allTenants.map((tenant) => {
        const property = getPropertyById(tenant.propertyId);
        return {
          id: tenant.id,
          userId: (tenant as any).userId,
          firstName: tenant.firstName,
          lastName: tenant.lastName,
          email: tenant.email,
          phone: tenant.phone,
          propertyId: tenant.propertyId,
          propertyName: property?.name || property?.address1 || 'Property',
          source: 'tenant' as const,
        };
      }),
    [allTenants, getPropertyById]
  );

  const sections = useMemo(() => {
    const search = searchText.trim().toLowerCase();
    const matches = (p: TenantListItem) =>
      !search ||
      `${p.firstName} ${p.lastName}`.toLowerCase().includes(search) ||
      p.email.toLowerCase().includes(search) ||
      (p.propertyName || '').toLowerCase().includes(search);

    // Someone who is already a tenant of a property shouldn't also be listed as its applicant.
    const tenantKeys = new Set(tenants.map((t) => `${t.email.toLowerCase()}|${t.propertyId}`));
    const seenApplicants = new Set<string>();
    const uniqueApplicants = applicants.filter((a) => {
      const key = `${(a.userId || a.email).toLowerCase()}|${a.propertyId}`;
      if (tenantKeys.has(`${a.email.toLowerCase()}|${a.propertyId}`) || seenApplicants.has(key)) return false;
      seenApplicants.add(key);
      return true;
    });

    return [
      { title: 'Tenants', data: tenants.filter(matches) },
      { title: 'Applicants', data: uniqueApplicants.filter(matches) },
    ].filter((section) => section.data.length > 0);
  }, [tenants, applicants, searchText]);

  const handleStartChat = async (person: TenantListItem) => {
    if (!user) return;

    try {
      setMessagingId(person.id);

      let tenantUserId = person.userId;
      let propertyId = person.propertyId;
      if (person.source === 'tenant') {
        // Same lookup as Tenant Detail: the tenant row's login, or their email's profile.
        const resolved = await resolveTenantLogin(person.id, user.id);
        tenantUserId = resolved.userId ?? undefined;
        propertyId = resolved.propertyId || person.propertyId;
      } else if (!tenantUserId && person.email) {
        tenantUserId = (await findProfileIdByEmail(person.email)) ?? undefined;
      }

      if (!tenantUserId) {
        Alert.alert(
          'Account not activated',
          person.source === 'applicant'
            ? "This applicant hasn't activated their account yet. Send them an invitation first."
            : "This tenant hasn't signed up yet. They need to create an account before you can message them."
        );
        return;
      }

      const conversation = await messageService.getOrCreateConversation(
        propertyId,
        tenantUserId,
        user.id,
        `${person.firstName} ${person.lastName}`.trim(),
        user.name || 'Landlord'
      );

      router.push(`/chat/${conversation.id}`);
    } catch (error) {
      console.error('Error starting chat:', error);
      Alert.alert('Could not start conversation', 'Please try again.');
    } finally {
      setMessagingId(null);
    }
  };

  const renderPerson = ({ item, index, section }: { item: TenantListItem; index: number; section: { data: TenantListItem[] } }) => {
    const isLoading = messagingId === item.id;
    const fullName = `${item.firstName} ${item.lastName}`.trim();
    const isFirst = index === 0;
    const isLast = index === section.data.length - 1;

    return (
      <TouchableOpacity
        onPress={() => handleStartChat(item)}
        disabled={!!messagingId}
        activeOpacity={0.6}
        accessibilityRole="button"
        accessibilityLabel={`Message ${fullName}, ${item.source}, ${item.propertyName || ''}`}
        style={[
          styles.row,
          { backgroundColor: c.card, opacity: messagingId && !isLoading ? 0.5 : 1 },
          isFirst && styles.rowFirst,
          isLast && styles.rowLast,
        ]}>
        <ChatAvatar name={fullName} size={44} />
        <View
          style={[
            styles.rowBody,
            !isLast && { borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth },
          ]}>
          <View style={styles.rowText}>
            <View style={styles.nameLine}>
              <ThemedText numberOfLines={1} style={[styles.name, { color: c.textPrimary }]}>
                {fullName}
              </ThemedText>
              {item.source === 'applicant' && (
                <View style={[styles.chip, { backgroundColor: c.applicantBg }]}>
                  <ThemedText style={[styles.chipText, { color: c.applicant }]}>
                    {STATUS_LABELS[item.applicationStatus || ''] || 'Applicant'}
                  </ThemedText>
                </View>
              )}
            </View>
            <ThemedText numberOfLines={1} style={[styles.secondary, { color: c.textSecondary }]}>
              {item.propertyName}
            </ThemedText>
            {!!item.email && (
              <ThemedText numberOfLines={1} style={[styles.tertiary, { color: c.textSecondary }]}>
                {item.email}
              </ThemedText>
            )}
          </View>
          {isLoading ? (
            <ActivityIndicator size="small" color={c.primary} />
          ) : (
            <MaterialCommunityIcons name="message-text-outline" size={22} color={c.textSecondary} />
          )}
        </View>
      </TouchableOpacity>
    );
  };

  const loading = !applicantsLoaded && tenants.length === 0;

  return (
    <ThemedView style={[styles.container, { backgroundColor: c.bg }]}>
      <ChatHeader title="New Message" onBack={() => router.back()} />

      <View style={styles.searchWrap}>
        <View style={[styles.searchBox, { backgroundColor: c.card, borderColor: c.border }]}>
          <MaterialCommunityIcons name="magnify" size={20} color={c.textSecondary} />
          <TextInput
            style={[styles.searchInput, { color: c.textPrimary }]}
            placeholder="Search by name, email or property"
            placeholderTextColor={c.textSecondary}
            value={searchText}
            onChangeText={setSearchText}
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="while-editing"
            accessibilityLabel="Search people"
          />
        </View>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={c.primary} />
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item) => item.id}
          renderItem={renderPerson}
          renderSectionHeader={({ section }) => (
            <ThemedText style={[styles.sectionTitle, { color: c.textSecondary }]}>
              {section.title.toUpperCase()}
            </ThemedText>
          )}
          stickySectionHeadersEnabled={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={
            sections.length === 0 ? styles.emptyContent : [styles.listContent, { paddingBottom: insets.bottom + 16 }]
          }
          ListEmptyComponent={
            <EmptyState
              icon={searchText ? 'account-search-outline' : 'account-multiple-outline'}
              title={searchText ? 'No matches' : 'No one to message yet'}
              message={
                searchText
                  ? `Nobody matches “${searchText}”.`
                  : 'Tenants and applicants for your properties will appear here.'
              }
            />
          }
        />
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  searchWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
    paddingVertical: 10,
  },
  listContent: {
    paddingHorizontal: 16,
  },
  emptyContent: {
    flexGrow: 1,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.5,
    marginTop: 20,
    marginBottom: 8,
    marginLeft: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 14,
    gap: 12,
  },
  rowFirst: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
  },
  rowLast: {
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
  },
  rowBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingRight: 14,
    minHeight: 68,
  },
  rowText: {
    flex: 1,
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  name: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '600',
  },
  chip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
  },
  chipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  secondary: {
    fontSize: 14,
    marginTop: 2,
  },
  tertiary: {
    fontSize: 13,
    marginTop: 1,
  },
});
