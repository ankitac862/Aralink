import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  FlatList,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ChatHeader, EmptyState, formatDayLabel, useChatColors } from '@/components/messaging/chat-ui';
import { useAuthStore } from '@/store/authStore';
import { useUnreadMessagesStore } from '@/store/unreadMessagesStore';
import messageService, { Message } from '@/services/messageService';
import { supabase } from '@/lib/supabase';

type ListItem =
  | { type: 'day'; key: string; label: string }
  | { type: 'message'; key: string; message: Message; isOwn: boolean; groupedWithPrev: boolean; groupedWithNext: boolean };

const GROUP_WINDOW_MS = 5 * 60 * 1000;

const dayKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

export default function ChatScreen() {
  const { id } = useLocalSearchParams();
  const conversationId = Array.isArray(id) ? id[0] : id;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const c = useChatColors();
  const { user } = useAuthStore();
  const userId = user?.id;

  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [counterpart, setCounterpart] = useState<{ name: string; avatarUrl?: string }>({ name: '' });
  const [propertyLabel, setPropertyLabel] = useState('');
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const flatListRef = useRef<FlatList<ListItem>>(null);

  // Drop the home-indicator inset while the keyboard covers it.
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hide = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const addMessage = (incoming: Message) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [...prev, incoming].sort(
        (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
    });
  };

  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;

    const load = async () => {
      try {
        setLoading(true);
        const [messageData, { data: conv }] = await Promise.all([
          messageService.getMessages(conversationId),
          supabase.from('conversations').select('*').eq('id', conversationId).single(),
        ]);
        if (cancelled) return;
        setMessages(messageData);

        if (conv) {
          const isTenant = userId === conv.tenant_id;
          const otherId = isTenant ? conv.landlord_id || conv.manager_id : conv.tenant_id;
          setCounterpart({
            name: isTenant ? conv.landlord_name || conv.manager_name || 'Landlord' : conv.tenant_name || 'Tenant',
          });

          const [{ data: profile }, { data: property }] = await Promise.all([
            otherId
              ? supabase.from('profiles').select('avatar_url').eq('id', otherId).maybeSingle()
              : Promise.resolve({ data: null }),
            conv.property_id
              ? supabase.from('properties').select('name, address1').eq('id', conv.property_id).maybeSingle()
              : Promise.resolve({ data: null }),
          ]);
          if (cancelled) return;
          if (profile?.avatar_url) setCounterpart((prev) => ({ ...prev, avatarUrl: profile.avatar_url }));
          setPropertyLabel(property?.name || property?.address1 || '');

          await messageService.markAllAsRead(conversationId);
          useUnreadMessagesStore.getState().refresh();
        }
      } catch (error) {
        console.error('Error loading conversation:', error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();

    const sub = messageService.subscribeToMessages(conversationId, (newMessage) => {
      addMessage(newMessage);
      if (newMessage.sender_id !== userId && !newMessage.is_read) {
        messageService
          .markAllAsRead(conversationId)
          .then(() => useUnreadMessagesStore.getState().refresh());
      }
    });

    return () => {
      cancelled = true;
      messageService.unsubscribe(sub);
    };
  }, [conversationId, userId]);

  const items = useMemo<ListItem[]>(() => {
    const result: ListItem[] = [];
    messages.forEach((message, i) => {
      const prev = messages[i - 1];
      const next = messages[i + 1];
      const time = new Date(message.created_at).getTime();
      const newDay = !prev || dayKey(prev.created_at) !== dayKey(message.created_at);
      if (newDay) {
        result.push({ type: 'day', key: `day-${dayKey(message.created_at)}`, label: formatDayLabel(message.created_at) });
      }
      const groupedWithPrev =
        !newDay &&
        !!prev &&
        prev.sender_id === message.sender_id &&
        time - new Date(prev.created_at).getTime() < GROUP_WINDOW_MS;
      const groupedWithNext =
        !!next &&
        next.sender_id === message.sender_id &&
        dayKey(next.created_at) === dayKey(message.created_at) &&
        new Date(next.created_at).getTime() - time < GROUP_WINDOW_MS;
      result.push({
        type: 'message',
        key: message.id,
        message,
        isOwn: message.sender_id === userId,
        groupedWithPrev,
        groupedWithNext,
      });
    });
    return result;
  }, [messages, userId]);

  const handleSendMessage = async () => {
    const trimmedText = text.trim();
    if (!trimmedText || !conversationId || sending) return;

    try {
      setSending(true);
      setText('');
      const sent = await messageService.sendMessage(conversationId, trimmedText);
      // Show it immediately; the realtime event for the same id is ignored.
      if (sent) addMessage(sent);
    } catch (error) {
      console.error('Error sending message:', error);
      setText(trimmedText);
      Alert.alert('Message not sent', 'Check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  const renderItem = ({ item }: { item: ListItem }) => {
    if (item.type === 'day') {
      return (
        <View style={styles.dayRow}>
          <View style={[styles.dayPill, { backgroundColor: c.card }]}>
            <ThemedText style={[styles.dayText, { color: c.textSecondary }]}>{item.label}</ThemedText>
          </View>
        </View>
      );
    }

    const { message, isOwn, groupedWithPrev, groupedWithNext } = item;
    const time = new Date(message.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const big = 18;
    const small = 6;
    const bubbleShape = isOwn
      ? {
          borderTopRightRadius: groupedWithPrev ? small : big,
          borderBottomRightRadius: groupedWithNext ? small : big,
        }
      : {
          borderTopLeftRadius: groupedWithPrev ? small : big,
          borderBottomLeftRadius: groupedWithNext ? small : big,
        };

    return (
      <View
        style={[
          styles.messageRow,
          isOwn ? styles.ownRow : styles.otherRow,
          { marginTop: groupedWithPrev ? 2 : 10 },
        ]}>
        <View
          style={[
            styles.bubble,
            bubbleShape,
            isOwn
              ? { backgroundColor: c.primary }
              : { backgroundColor: c.card, borderColor: c.border, borderWidth: StyleSheet.hairlineWidth },
          ]}>
          <ThemedText selectable style={[styles.messageText, { color: isOwn ? c.onPrimary : c.textPrimary }]}>
            {message.text}
          </ThemedText>
        </View>
        {!groupedWithNext && (
          <View style={[styles.metaRow, isOwn ? styles.ownMeta : styles.otherMeta]}>
            <ThemedText style={[styles.metaText, { color: c.textSecondary }]}>{time}</ThemedText>
            {isOwn && (
              <MaterialCommunityIcons
                name={message.is_read ? 'check-all' : 'check'}
                size={14}
                color={message.is_read ? c.unread : c.textSecondary}
                accessibilityLabel={message.is_read ? 'Read' : 'Sent'}
              />
            )}
          </View>
        )}
      </View>
    );
  };

  const canSend = text.trim().length > 0 && !sending;

  return (
    <ThemedView style={[styles.container, { backgroundColor: c.bg }]}>
      <ChatHeader
        title={loading && !counterpart.name ? 'Loading…' : counterpart.name}
        subtitle={propertyLabel}
        avatar={counterpart.name ? { name: counterpart.name, uri: counterpart.avatarUrl } : undefined}
        onBack={() => router.back()}
      />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}>
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={c.primary} />
          </View>
        ) : (
          <FlatList
            ref={flatListRef}
            data={items}
            renderItem={renderItem}
            keyExtractor={(item) => item.key}
            contentContainerStyle={items.length === 0 ? styles.emptyContent : styles.messagesList}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => flatListRef.current?.scrollToEnd({ animated: false })}
            ListEmptyComponent={
              <EmptyState
                icon="hand-wave-outline"
                title="Say hello"
                message={counterpart.name ? `Send ${counterpart.name} your first message.` : 'Send the first message.'}
              />
            }
          />
        )}

        <View
          style={[
            styles.composer,
            {
              backgroundColor: c.bg,
              borderTopColor: c.border,
              paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 8),
            },
          ]}>
          <TextInput
            style={[styles.input, { color: c.textPrimary, backgroundColor: c.card, borderColor: c.border }]}
            placeholder="Message"
            placeholderTextColor={c.textSecondary}
            value={text}
            onChangeText={setText}
            multiline
            maxLength={1000}
            accessibilityLabel="Message"
          />
          <TouchableOpacity
            onPress={handleSendMessage}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityState={{ disabled: !canSend }}
            style={[styles.sendButton, { backgroundColor: c.primary, opacity: canSend || sending ? 1 : 0.35 }]}>
            {sending ? (
              <ActivityIndicator size="small" color={c.onPrimary} />
            ) : (
              <MaterialCommunityIcons name="arrow-up" size={22} color={c.onPrimary} />
            )}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  messagesList: {
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 12,
  },
  emptyContent: {
    flexGrow: 1,
  },
  dayRow: {
    alignItems: 'center',
    marginTop: 16,
    marginBottom: 4,
  },
  dayPill: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
  },
  dayText: {
    fontSize: 12,
    fontWeight: '600',
  },
  messageRow: {
    maxWidth: '80%',
  },
  ownRow: {
    alignSelf: 'flex-end',
    alignItems: 'flex-end',
  },
  otherRow: {
    alignSelf: 'flex-start',
    alignItems: 'flex-start',
  },
  bubble: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 18,
  },
  messageText: {
    fontSize: 16,
    lineHeight: 22,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginTop: 4,
    paddingHorizontal: 4,
  },
  ownMeta: {
    justifyContent: 'flex-end',
  },
  otherMeta: {
    justifyContent: 'flex-start',
  },
  metaText: {
    fontSize: 12,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 16,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
