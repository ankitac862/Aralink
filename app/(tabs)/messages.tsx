import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  StyleSheet,
  View,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  RefreshControl,
  AppState,
  AppStateStatus,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import {
  ChatAvatar,
  ChatHeader,
  EmptyState,
  HeaderIconButton,
  formatListTime,
  useChatColors,
} from '@/components/messaging/chat-ui';
import messageService, { Conversation } from '@/services/messageService';
import { useUserRole } from '@/hooks/use-user-role';
import { useAuth } from '@/hooks/use-auth';
import { supabase } from '@/lib/supabase';
import { useUnreadMessagesStore } from '@/store/unreadMessagesStore';

export default function MessagesScreen() {
  const router = useRouter();
  const userRole = useUserRole();
  const { user } = useAuth();
  const c = useChatColors();

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [propertyLabels, setPropertyLabels] = useState<Record<string, string>>({});
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const hasLoadedOnce = useRef(false);
  const conversationIdsRef = useRef<string[]>([]);

  // conversations.*_unread_count is never maintained by the database, so count
  // unread messages addressed to the current user directly.
  const loadUnreadCounts = useCallback(async (ids: string[]) => {
    if (!user?.id || ids.length === 0) {
      setUnreadCounts({});
      return;
    }
    const { data, error } = await supabase
      .from('messages')
      .select('conversation_id')
      .in('conversation_id', ids)
      .eq('is_read', false)
      .neq('sender_id', user.id);
    if (error) {
      console.error('Error loading unread counts:', error);
      return;
    }
    const counts: Record<string, number> = {};
    (data || []).forEach((row: { conversation_id: string }) => {
      counts[row.conversation_id] = (counts[row.conversation_id] || 0) + 1;
    });
    setUnreadCounts(counts);
  }, [user?.id]);

  const loadPropertyLabels = useCallback(async (list: Conversation[]) => {
    const ids = [...new Set(list.map((conv) => conv.property_id).filter(Boolean))];
    if (ids.length === 0) return;
    const { data } = await supabase.from('properties').select('id, name, address1').in('id', ids);
    const labels: Record<string, string> = {};
    (data || []).forEach((p: { id: string; name?: string; address1?: string }) => {
      labels[p.id] = p.name || p.address1 || '';
    });
    setPropertyLabels(labels);
  }, []);

  const clearConversations = useCallback(() => {
    setConversations([]);
    setUnreadCounts({});
    setPropertyLabels({});
    conversationIdsRef.current = [];
  }, []);

  const loadConversations = useCallback(async () => {
    // This tab stays mounted behind other screens, so refresh triggers (focus,
    // app resume, unread changes) can fire while signing out. Nothing to load then.
    if (!user?.id) {
      clearConversations();
      return;
    }
    try {
      // Only block the screen with a spinner on the very first load; later
      // refreshes (focus, app resume) update the list in place.
      if (!hasLoadedOnce.current) setLoading(true);
      const data = await messageService.getConversations();
      setConversations(data);
      conversationIdsRef.current = data.map((conv) => conv.id);
      await Promise.all([loadUnreadCounts(conversationIdsRef.current), loadPropertyLabels(data)]);
    } catch (error) {
      // The session can end a moment before the auth store clears `user`.
      if (error instanceof Error && error.message === 'User not authenticated') {
        clearConversations();
        return;
      }
      console.error('❌ Error loading conversations:', error);
    } finally {
      hasLoadedOnce.current = true;
      setLoading(false);
    }
  }, [user?.id, loadUnreadCounts, loadPropertyLabels, clearConversations]);

  // Reload when the tab gains focus (e.g. returning from a chat marks messages read)
  useFocusEffect(
    useCallback(() => {
      loadConversations();
    }, [loadConversations])
  );

  // Reload when app returns from background
  useEffect(() => {
    let current = AppState.currentState;
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (current.match(/inactive|background/) && next === 'active') {
        loadConversations();
      }
      current = next;
    });
    return () => sub.remove();
  }, [loadConversations]);

  // `conversations` isn't in the realtime publication, but `messages` is: the app-wide
  // unread store tells us when a message arrives or gets read, so refresh in place.
  const lastIncomingAt = useUnreadMessagesStore((s) => s.lastIncomingAt);
  const totalUnread = useUnreadMessagesStore((s) => s.count);
  useEffect(() => {
    if (hasLoadedOnce.current) loadConversations();
  }, [lastIncomingAt, totalUnread, loadConversations]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadConversations();
    setRefreshing(false);
  };

  const handleStartNewChat = () => {
    if (userRole === 'tenant') {
      router.push('/tenant-start-chat');
    } else {
      router.push('/start-chat');
    }
  };

  const getCounterpart = (item: Conversation) => {
    if (user?.id === item.tenant_id) {
      return {
        name: item.landlord_name || item.manager_name || 'Landlord',
        avatarUrl: item.landlord_avatar_url || item.manager_avatar_url,
      };
    }
    return { name: item.tenant_name || 'Tenant', avatarUrl: item.tenant_avatar_url };
  };

  const renderConversation = ({ item, index }: { item: Conversation; index: number }) => {
    const { name, avatarUrl } = getCounterpart(item);
    const unread = unreadCounts[item.id] || 0;
    const hasUnread = unread > 0;
    const propertyLabel = propertyLabels[item.property_id];
    const sentByMe = !!item.last_message && item.last_message_by === user?.id;
    const preview = item.last_message ? `${sentByMe ? 'You: ' : ''}${item.last_message}` : 'No messages yet';
    const isLast = index === conversations.length - 1;

    return (
      <TouchableOpacity
        onPress={() => router.push(`/chat/${item.id}`)}
        activeOpacity={0.6}
        accessibilityRole="button"
        accessibilityLabel={`Conversation with ${name}${propertyLabel ? `, ${propertyLabel}` : ''}${hasUnread ? `, ${unread} unread` : ''}`}
        style={[styles.row, { backgroundColor: c.card }]}>
        <ChatAvatar name={name} uri={avatarUrl} size={52} />

        <View style={[styles.rowBody, !isLast && { borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
          <View style={styles.rowTop}>
            <ThemedText
              numberOfLines={1}
              style={[styles.name, { color: c.textPrimary, fontWeight: hasUnread ? '700' : '600' }]}>
              {name}
            </ThemedText>
            <ThemedText style={[styles.time, { color: hasUnread ? c.unread : c.textSecondary }]}>
              {formatListTime(item.last_message_at || item.created_at)}
            </ThemedText>
          </View>

          {!!propertyLabel && (
            <ThemedText numberOfLines={1} style={[styles.property, { color: c.textSecondary }]}>
              {propertyLabel}
            </ThemedText>
          )}

          <View style={styles.rowBottom}>
            <ThemedText
              numberOfLines={1}
              style={[
                styles.preview,
                {
                  color: hasUnread ? c.textPrimary : c.textSecondary,
                  fontWeight: hasUnread ? '600' : '400',
                  fontStyle: item.last_message ? 'normal' : 'italic',
                },
              ]}>
              {preview}
            </ThemedText>
            {hasUnread && (
              <View style={[styles.badge, { backgroundColor: c.unread }]}>
                <ThemedText style={styles.badgeText}>{unread > 99 ? '99+' : unread}</ThemedText>
              </View>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <ThemedView style={[styles.container, { backgroundColor: c.bg }]}>
      <ChatHeader
        title="Messages"
        large
        right={<HeaderIconButton icon="message-plus-outline" label="Start a new conversation" onPress={handleStartNewChat} />}
      />

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={c.primary} />
        </View>
      ) : (
        <FlatList
          data={conversations}
          renderItem={renderConversation}
          keyExtractor={(item) => item.id}
          contentContainerStyle={conversations.length === 0 ? styles.emptyContent : styles.listContent}
          ListEmptyComponent={
            <EmptyState
              icon="message-text-outline"
              title="No conversations yet"
              message={
                userRole === 'tenant'
                  ? 'Message your landlord about your home or application.'
                  : 'Start a conversation with a tenant or applicant.'
              }
              actionLabel="Start a conversation"
              onAction={handleStartNewChat}
            />
          }
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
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
    marginTop: 12,
    marginHorizontal: 16,
    borderRadius: 16,
    overflow: 'hidden',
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
  rowBody: {
    flex: 1,
    paddingVertical: 12,
    paddingRight: 14,
    minHeight: 76,
    justifyContent: 'center',
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  name: {
    flex: 1,
    fontSize: 16,
  },
  time: {
    fontSize: 13,
  },
  property: {
    fontSize: 13,
    marginTop: 1,
  },
  rowBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  preview: {
    flex: 1,
    fontSize: 14,
  },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 16,
  },
});
