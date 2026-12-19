import React, { useEffect, useState } from 'react';
import { StyleSheet, View, TouchableOpacity, FlatList, ActivityIndicator, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ChatAvatar, ChatHeader, EmptyState, useChatColors } from '@/components/messaging/chat-ui';
import messageService from '@/services/messageService';
import { useAuthStore } from '@/store/authStore';
import { supabase } from '@/lib/supabase';

interface LandlordContact {
  key: string;
  id: string;
  email: string;
  name: string;
  avatarUrl?: string;
  propertyId: string;
  propertyLabel: string;
  relationship: 'tenant' | 'applicant';
  role: 'landlord' | 'manager';
}

const ROLE_LABELS: Record<LandlordContact['role'], string> = {
  landlord: 'Landlord',
  manager: 'Property manager',
};

// Applicants whose application reached these stages may message the landlord before
// they become a tenant (no tenant_property_links / tenants row exists until move-in).
const MESSAGEABLE_APPLICATION_STATUSES = [
  'approved',
  'lease_ready',
  'lease_sent',
  'lease_signed',
  'move_in_approved',
];

export default function TenantStartChatScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const c = useChatColors();
  const { user } = useAuthStore();

  const [contacts, setContacts] = useState<LandlordContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [messagingKey, setMessagingKey] = useState<string | null>(null);

  useEffect(() => {
    loadLandlords();
  }, [user?.id]);

  const loadLandlords = async () => {
    try {
      setLoading(true);
      if (!user?.id) return;

      // The user's tenant records: by login id (set when they accept an invite) or by email
      // (the landlord may have typed a different-case email). Escape LIKE wildcards.
      const emailPattern = (user.email || '').trim().replace(/[\\%_]/g, (m) => `\\${m}`);
      const [{ data: recordsByUser, error: tenantError }, { data: recordsByEmail }, { data: applications, error: applicationsError }] =
        await Promise.all([
          supabase.from('tenants').select('id, property_id').eq('user_id', user.id),
          emailPattern
            ? supabase.from('tenants').select('id, property_id').ilike('email', emailPattern)
            : Promise.resolve({ data: [] as { id: string; property_id: string }[] }),
          // Approved applications (applicant not yet converted to tenant)
          supabase
            .from('applications')
            .select('property_id')
            .eq('user_id', user.id)
            .in('status', MESSAGEABLE_APPLICATION_STATUSES)
            .not('property_id', 'is', null),
        ]);

      if (tenantError) console.error('Error fetching tenant records:', tenantError);
      if (applicationsError) console.error('Error fetching applications:', applicationsError);

      const tenantRecords = [...(recordsByUser || []), ...(recordsByEmail || [])];
      const recordIds = [...new Set(tenantRecords.map((r: any) => r.id).filter(Boolean))];

      // Active tenancy: tenant_property_links.tenant_id is the tenant RECORD id (tenants.id).
      const { data: propertyLinks, error: linksError } = recordIds.length
        ? await supabase.from('tenant_property_links').select('property_id').in('tenant_id', recordIds).eq('status', 'active')
        : { data: [] as { property_id: string }[], error: null };
      if (linksError) console.error('Error fetching tenant_property_links:', linksError);

      // property id -> relationship (tenancy wins over application)
      const relationships = new Map<string, 'tenant' | 'applicant'>();
      (applications || []).forEach((row: any) => row.property_id && relationships.set(row.property_id, 'applicant'));
      [...(propertyLinks || []), ...(tenantRecords || [])].forEach(
        (row: any) => row.property_id && relationships.set(row.property_id, 'tenant')
      );

      if (relationships.size === 0) {
        setContacts([]);
        return;
      }

      const { data: propertyRows, error: propError } = await supabase
        .from('properties')
        .select('id, user_id, name, address1')
        .in('id', Array.from(relationships.keys()));

      if (propError) {
        console.error('Error fetching properties:', propError);
        return;
      }
      // Never offer a chat with yourself (a property you own).
      const properties = (propertyRows || []).filter((p: any) => p.user_id !== user.id);

      const landlordIds = [...new Set((properties || []).map((p: any) => p.user_id).filter(Boolean))];
      if (landlordIds.length === 0) {
        setContacts([]);
        return;
      }

      const { data: profiles, error: profileError } = await supabase
        .from('profiles')
        .select('id, email, full_name, avatar_url')
        .in('id', landlordIds);

      if (profileError) {
        console.error('Error fetching landlord profiles:', profileError);
        return;
      }

      // One row per property, so a tenant renting from (or applying to) several
      // properties of the same landlord can pick which one the chat is about.
      const list: LandlordContact[] = (properties || [])
        .map((property: any) => {
          const profile = (profiles || []).find((p: any) => p.id === property.user_id);
          if (!profile) return null;
          return {
            key: `${profile.id}-${property.id}`,
            id: profile.id,
            email: profile.email,
            name: profile.full_name || 'Landlord',
            avatarUrl: profile.avatar_url || undefined,
            propertyId: property.id,
            propertyLabel: property.name || property.address1 || 'Property',
            relationship: relationships.get(property.id) || 'tenant',
            role: 'landlord' as const,
          };
        })
        .filter(Boolean) as LandlordContact[];

      // Property managers (property_collaborators). Tenants can't read that table directly,
      // so this goes through the get_property_managers_for_tenant RPC. If the RPC isn't
      // deployed yet the list simply shows landlords, exactly as before.
      const { data: managers, error: managersError } = await supabase.rpc('get_property_managers_for_tenant', {
        p_property_ids: (properties || []).map((p: any) => p.id),
      });
      if (managersError) {
        if (managersError.code !== 'PGRST202') console.warn('Could not load property managers:', managersError);
      } else {
        (managers || []).forEach((m: any) => {
          const property = (properties || []).find((p: any) => p.id === m.property_id);
          // Skip if the manager is the owner, or already listed for this property.
          if (!property || m.manager_id === property.user_id) return;
          if (list.some((c) => c.id === m.manager_id && c.propertyId === m.property_id)) return;
          list.push({
            key: `${m.manager_id}-${m.property_id}`,
            id: m.manager_id,
            email: m.email,
            name: m.full_name || 'Property manager',
            avatarUrl: m.avatar_url || undefined,
            propertyId: m.property_id,
            propertyLabel: property.name || property.address1 || 'Property',
            relationship: relationships.get(m.property_id) || 'tenant',
            role: 'manager',
          });
        });
      }

      // Group by property, landlord first.
      list.sort(
        (a, b) =>
          a.propertyLabel.localeCompare(b.propertyLabel) ||
          (a.role === b.role ? 0 : a.role === 'landlord' ? -1 : 1) ||
          a.name.localeCompare(b.name)
      );

      setContacts(list);
    } catch (error) {
      console.error('❌ Error loading landlords:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleStartChat = async (contact: LandlordContact) => {
    if (!user) return;

    try {
      setMessagingKey(contact.key);
      // The contact (landlord or property manager) goes in the conversation's landlord slot —
      // the same shape a manager-started chat already uses — so both sides land in one thread.
      const conversation = await messageService.getOrCreateConversation(
        contact.propertyId,
        user.id,
        contact.id,
        user.name || user.email || 'Tenant',
        contact.name,
        undefined,
        undefined
      );
      router.push(`/chat/${conversation.id}`);
    } catch (error) {
      console.error('❌ Error starting chat:', error);
      Alert.alert('Could not start chat', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setMessagingKey(null);
    }
  };

  const renderContact = ({ item, index }: { item: LandlordContact; index: number }) => {
    const isLoading = messagingKey === item.key;
    const isFirst = index === 0;
    const isLast = index === contacts.length - 1;

    return (
      <TouchableOpacity
        onPress={() => handleStartChat(item)}
        disabled={!!messagingKey}
        activeOpacity={0.6}
        accessibilityRole="button"
        accessibilityLabel={`Message ${item.name}, ${ROLE_LABELS[item.role]}, about ${item.propertyLabel}`}
        style={[
          styles.row,
          { backgroundColor: c.card, opacity: messagingKey && !isLoading ? 0.5 : 1 },
          isFirst && styles.rowFirst,
          isLast && styles.rowLast,
        ]}>
        <ChatAvatar name={item.name} uri={item.avatarUrl} size={44} />
        <View
          style={[
            styles.rowBody,
            !isLast && { borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth },
          ]}>
          <View style={styles.rowText}>
            <View style={styles.nameLine}>
              <ThemedText numberOfLines={1} style={[styles.name, { color: c.textPrimary }]}>
                {item.name}
              </ThemedText>
              {item.relationship === 'applicant' && (
                <View style={[styles.chip, { backgroundColor: c.applicantBg }]}>
                  <ThemedText style={[styles.chipText, { color: c.applicant }]}>Application</ThemedText>
                </View>
              )}
            </View>
            <ThemedText numberOfLines={1} style={[styles.secondary, { color: c.textSecondary }]}>
              {ROLE_LABELS[item.role]} · {item.propertyLabel}
            </ThemedText>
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

  return (
    <ThemedView style={[styles.container, { backgroundColor: c.bg }]}>
      <ChatHeader title="New Message" onBack={() => router.back()} />

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={c.primary} />
        </View>
      ) : (
        <FlatList
          data={contacts}
          renderItem={renderContact}
          keyExtractor={(item) => item.key}
          contentContainerStyle={
            contacts.length === 0 ? styles.emptyContent : [styles.listContent, { paddingBottom: insets.bottom + 16 }]
          }
          ListEmptyComponent={
            <EmptyState
              icon="home-search-outline"
              title="No one to message yet"
              message="Once your application is approved or you're assigned to a home, your landlord and property manager will appear here."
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
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  emptyContent: {
    flexGrow: 1,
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
});
