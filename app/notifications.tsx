import React from 'react';

import NotificationsScreen from '@/components/notifications/notifications-screen';

// "View All" from the dashboards: same list as the Notifications tab, with a back button.
export default function NotificationsRoute() {
  return <NotificationsScreen showBack />;
}
