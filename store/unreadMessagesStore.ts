import { create } from 'zustand';
import type { RealtimeChannel } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

// App-wide count of unread chat messages addressed to the signed-in user, kept live via
// Supabase Realtime. Drives the Messages tab badge and refreshes the conversation list.

interface UnreadMessagesState {
  count: number;
  /** Bumps whenever someone else sends the user a message; screens can react to it. */
  lastIncomingAt: number;
  userId: string | null;
  start: (userId: string) => void;
  stop: () => void;
  refresh: () => Promise<void>;
}

let channel: RealtimeChannel | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

export const useUnreadMessagesStore = create<UnreadMessagesState>((set, get) => ({
  count: 0,
  lastIncomingAt: 0,
  userId: null,

  refresh: async () => {
    const userId = get().userId;
    if (!userId) return;
    // RLS limits messages to conversations the user belongs to.
    const { count, error } = await supabase
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('is_read', false)
      .neq('sender_id', userId);
    if (error) {
      console.error('Error counting unread messages:', error);
      return;
    }
    if (get().userId === userId) set({ count: count ?? 0 });
  },

  start: (userId) => {
    if (get().userId === userId && channel) return;
    get().stop();
    set({ userId, count: 0 });

    // Coalesce bursts (e.g. "mark all read" updates many rows at once) into one query.
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        get().refresh();
      }, 300);
    };

    channel = supabase
      .channel(`unread-messages:${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
        const message = payload.new as { sender_id?: string };
        if (message.sender_id && message.sender_id !== userId) {
          set({ lastIncomingAt: Date.now() });
          scheduleRefresh();
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, scheduleRefresh)
      .subscribe();

    get().refresh();
  },

  stop: () => {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    if (channel) {
      supabase.removeChannel(channel);
      channel = null;
    }
    set({ userId: null, count: 0 });
  },
}));
