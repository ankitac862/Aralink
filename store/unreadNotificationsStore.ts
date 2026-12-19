import { create } from 'zustand';
import type { RealtimeChannel } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

// App-wide count of unread notifications for the signed-in user. Drives the Notifications
// tab badge and the bell on both dashboards so every place shows the same number.
// Kept fresh by: Supabase Realtime (once `notifications` is in the realtime publication),
// explicit refresh after read/delete actions (see lib/supabase.ts), tab switches and app resume.

interface UnreadNotificationsState {
  count: number;
  /** Bumps whenever a new notification arrives; badges use it to animate. */
  lastIncomingAt: number;
  userId: string | null;
  start: (userId: string) => void;
  stop: () => void;
  refresh: () => Promise<void>;
}

let channel: RealtimeChannel | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

export const useUnreadNotificationsStore = create<UnreadNotificationsState>((set, get) => ({
  count: 0,
  lastIncomingAt: 0,
  userId: null,

  refresh: async () => {
    const userId = get().userId;
    if (!userId) return;
    const { count, error } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('is_read', false);
    if (error) {
      console.error('Error counting unread notifications:', error);
      return;
    }
    if (get().userId !== userId) return;
    const next = count ?? 0;
    const prev = get().count;
    // A higher count than before means something new arrived → animate.
    set(next > prev ? { count: next, lastIncomingAt: Date.now() } : { count: next });
  },

  start: (userId) => {
    if (get().userId === userId && channel) return;
    get().stop();
    set({ userId, count: 0 });

    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        get().refresh();
      }, 300);
    };

    channel = supabase
      .channel(`unread-notifications:${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        scheduleRefresh
      )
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
