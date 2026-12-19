-- Let the app receive live inserts/updates on notifications (Notifications tab badge + dashboard bells).
-- RLS still applies: each user only receives events for their own rows ("Users can view their own notifications").
alter publication supabase_realtime add table public.notifications;
