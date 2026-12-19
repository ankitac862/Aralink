/**
 * send-push-notification: who may call it, and how pushes go to Expo.
 * No imports, so it can be tested outside Deno.
 */

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

/** Expo errors that mean a token is dead: its push_tokens row is removed. */
export const REMOVE_TOKEN_ERRORS = new Set(['DeviceNotRegistered', 'InvalidCredentials']);

export interface PushContent {
  title: string;
  body: string;
  data: Record<string, unknown>;
  channelId: string;
}

export interface DeviceResult {
  token: string;
  ok: boolean;
  error?: string;
}

/** The token from an `Authorization: Bearer …` header ('' if missing). */
export function bearerToken(header: string | null): string {
  return (header || '').replace(/^Bearer\s+/i, '').trim();
}

/**
 * Allowed callers: other edge functions (they send the service key) and the app with a
 * signed-in user (it sends the user's session token). Anyone else, including the app's
 * public key when signed out, is refused.
 */
export async function isAllowedCaller(
  token: string,
  serviceKey: string,
  getUserId: (jwt: string) => Promise<string | null>,
): Promise<boolean> {
  if (!token) return false;
  if (serviceKey && token === serviceKey) return true;
  try {
    return !!(await getUserId(token));
  } catch {
    return false;
  }
}

/**
 * Sends one request per device. Expo rejects a whole request when its devices belong to
 * different app builds (PUSH_TOO_MANY_EXPERIENCE_IDS), so batching made one old install
 * cost the user every push. Never throws: each device gets its own result.
 */
export async function sendToDevices(
  tokens: string[],
  content: PushContent,
  fetchFn: typeof fetch,
): Promise<DeviceResult[]> {
  return Promise.all(
    tokens.map(async (token): Promise<DeviceResult> => {
      try {
        const response = await fetchFn(EXPO_PUSH_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Accept-Encoding': 'gzip, deflate',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify([
            {
              to: token,
              sound: 'default',
              title: content.title,
              body: content.body,
              data: content.data,
              priority: 'high',
              channelId: content.channelId,
            },
          ]),
        });
        const json = await response.json().catch(() => null);
        const requestError = json?.errors?.[0];
        if (requestError) {
          return { token, ok: false, error: requestError.code || requestError.message || 'Request rejected' };
        }
        const ticket = Array.isArray(json?.data) ? json.data[0] : json?.data;
        if (ticket?.status === 'ok') return { token, ok: true };
        return { token, ok: false, error: ticket?.details?.error || ticket?.message || `HTTP ${response.status}` };
      } catch (error) {
        return { token, ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
}
