/**
 * Supabase Edge Function: Send Push Notification (Generic / Reusable)
 *
 * Called by other edge functions (with the service key) AND by the client app (with the
 * signed-in user's session) to deliver a push notification to every registered device of a
 * given user. Any other caller gets 401.
 *
 * Payload:
 *   { userId, title, body, data?, channelId? }
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { bearerToken, isAllowedCaller, sendToDevices, REMOVE_TOKEN_ERRORS } from './push.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

interface SendPushRequest {
  userId: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  channelId?: string;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Only other edge functions (service key) or a signed-in app user may send pushes.
    const allowed = await isAllowedCaller(
      bearerToken(req.headers.get('Authorization')),
      supabaseServiceKey,
      async (jwt) => {
        const { data, error } = await supabase.auth.getUser(jwt);
        return error ? null : data?.user?.id ?? null;
      },
    );
    if (!allowed) {
      console.warn('⛔ Refused push request: caller is not signed in');
      return json({ success: false, error: 'Unauthorized' }, 401);
    }

    const { userId, title, body, data = {}, channelId = 'default' }: SendPushRequest =
      await req.json();

    if (!userId || !title || !body) {
      return json({ success: false, error: 'Missing required fields: userId, title, body' }, 400);
    }

    console.log(`📬 Sending push to user: ${userId} | title: "${title}"`);

    // Look up all push tokens for this user
    const { data: tokens, error: tokensError } = await supabase
      .from('push_tokens')
      .select('token, platform')
      .eq('user_id', userId);

    if (tokensError) {
      console.error('Error fetching push tokens:', tokensError);
      return json({ success: false, error: 'Failed to fetch push tokens' }, 500);
    }

    if (!tokens || tokens.length === 0) {
      console.log('⚠️ No push tokens found for user:', userId);
      return json({ success: true, sent: 0, reason: 'No registered devices' });
    }

    console.log(`📱 Found ${tokens.length} device(s) for user`);

    const results = await sendToDevices(
      tokens.map(({ token }: { token: string }) => token),
      { title, body, data, channelId },
      fetch,
    );

    for (const result of results) {
      if (result.ok) continue;
      console.error(`❌ Push to device ${result.token.substring(0, 22)}… failed: ${result.error}`);
      if (result.error && REMOVE_TOKEN_ERRORS.has(result.error)) {
        console.log('🗑️ Removing invalid token:', result.token.substring(0, 20) + '...');
        await supabase.from('push_tokens').delete().eq('token', result.token).eq('user_id', userId);
      }
    }

    const sent = results.filter((r) => r.ok).length;
    const failed = results.length - sent;
    console.log(`✅ Push delivered to Expo for ${sent}/${results.length} device(s)`);

    return json({ success: failed === 0, sent, failed, devices: results.length });
  } catch (error) {
    console.error('❌ Unexpected error in send-push-notification:', error);
    return json({ success: false, error: (error as Error).message }, 500);
  }
});
