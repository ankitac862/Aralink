import * as Device from 'expo-device';
import { Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

// A phone gets the pushes of the account signed in on it, and nobody else's.
// Saving the token takes the phone off any other account (register_push_token);
// signing out takes it off this one.

let thisPhoneToken: string | null = null;

/** Saves this phone's push token for the signed-in user. Never throws. */
export async function savePushToken(token: string, userId: string): Promise<void> {
  thisPhoneToken = token;
  const platform = Platform.OS;
  const deviceId = Device.modelName || 'unknown';

  try {
    const { error } = await supabase.rpc('register_push_token', {
      p_token: token,
      p_platform: platform,
      p_device_id: deviceId,
    });
    if (!error) {
      console.log('✅ Push token saved');
      return;
    }
    // PGRST202: the database function isn't there yet (migration not run). Save it the old way.
    if (error.code !== 'PGRST202') {
      // console.warn, not console.error: a few older accounts have no profiles row, and a red
      // LogBox for that in development isn't useful.
      console.warn('⚠️ Error saving push token:', error.message || error);
      return;
    }
  } catch (error) {
    console.warn('⚠️ Error saving push token exception:', error);
    return;
  }

  try {
    const { error } = await supabase
      .from('push_tokens')
      .upsert(
        {
          user_id: userId,
          token,
          platform,
          device_id: deviceId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,token' }
      );
    if (error) console.warn('⚠️ Error saving push token:', error.message || error);
    else console.log('✅ Push token saved');
  } catch (error) {
    console.warn('⚠️ Error saving push token exception:', error);
  }
}

/**
 * Stops this phone getting the signed-in account's pushes. Call it before signing out: it needs
 * the session. Never throws, and gives up after 3 seconds so sign-out isn't held up offline.
 */
export async function unregisterPushToken(): Promise<void> {
  const token = thisPhoneToken;
  if (!token) return;
  try {
    // Row security limits the delete to the signed-in user's own row.
    const remove = Promise.resolve(supabase.from('push_tokens').delete().eq('token', token)).then(
      ({ error }) => {
        if (error) console.warn('⚠️ Could not unregister this phone for push:', error.message || error);
      }
    );
    await Promise.race([remove, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  } catch (error) {
    console.warn('⚠️ Could not unregister this phone for push:', error);
  }
}
