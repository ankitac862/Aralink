import { Session, User } from '@supabase/supabase-js';
import { Platform } from 'react-native';
import { create } from 'zustand';

import { clearCorruptedSession, getUserProfile, supabase, upsertUserProfile, UserProfile } from '@/lib/supabase';
import { unregisterPushToken } from '@/lib/pushTokens';

export type UserRole = 'landlord' | 'tenant' | 'manager' | 'ara_partner' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  phone?: string;
  avatarUrl?: string;
  isSocialLogin: boolean;
  socialProvider?: 'google' | null;
  emailVerified: boolean;
}

interface PendingOAuthSession {
  user: User;
  session: Session;
  provider: 'google';
}

interface AuthState {
  user: AuthUser | null;
  session: Session | null;
  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;
  pendingVerificationEmail: string | null;
  pendingOAuthSession: PendingOAuthSession | null;

  // Actions
  initialize: () => Promise<void>;
  signUp: (identifier: string, password: string, name: string, role: UserRole) => Promise<{ success: boolean; error?: string; needsVerification?: boolean; verificationType?: 'email' | 'phone'; verificationTarget?: string }>;
  signIn: (identifier: string, password: string) => Promise<{ success: boolean; error?: string; user?: AuthUser }>;
  signOut: () => Promise<void>;
  signInWithGoogle: (role?: UserRole) => Promise<{ success: boolean; isNewUser?: boolean; error?: string }>;
  completeSocialSignIn: (role: UserRole) => Promise<{ success: boolean; error?: string }>;
  updateUserRole: (role: UserRole) => Promise<{ success: boolean; error?: string }>;
  updateAvatar: (avatarUrl: string) => Promise<{ success: boolean; error?: string }>;
  updateProfile: (fields: { name?: string; phone?: string }) => Promise<{ success: boolean; error?: string }>;
  resetPassword: (email: string) => Promise<{ success: boolean; error?: string }>;
  clearError: () => void;
  setPendingVerificationEmail: (email: string | null) => void;
}

// Platform-specific storage helper
const getStorageValue = async (key: string): Promise<string | null> => {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
      return null;
    }
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
};

const setStorageValue = async (key: string, value: string): Promise<void> => {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
      }
      return;
    }
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    await AsyncStorage.setItem(key, value);
  } catch (error) {
    console.error('Error setting storage value:', error);
  }
};

const removeStorageValue = async (key: string): Promise<void> => {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(key);
      }
      return;
    }
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    await AsyncStorage.removeItem(key);
  } catch (error) {
    console.error('Error removing storage value:', error);
  }
};

const isEmailIdentifier = (value: string): boolean => {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
};

const normalizePhoneIdentifier = (value: string): string | null => {
  const raw = value.trim();
  if (!raw) return null;

  const startsWithPlus = raw.startsWith('+');
  const digitsOnly = raw.replace(/\D/g, '');

  if (startsWithPlus) {
    if (digitsOnly.length < 8) return null;
    return `+${digitsOnly}`;
  }

  if (digitsOnly.length === 10) {
    return `+1${digitsOnly}`;
  }

  if (digitsOnly.length === 11 && digitsOnly.startsWith('1')) {
    return `+${digitsOnly}`;
  }

  if (digitsOnly.length >= 8) {
    return `+${digitsOnly}`;
  }

  return null;
};

const resolveAuthIdentifier = (identifier: string): { type: 'email' | 'phone'; value: string; error?: string } => {
  const trimmed = identifier.trim();

  if (!trimmed) {
    return { type: 'email', value: '', error: 'Email or phone number is required' };
  }

  if (isEmailIdentifier(trimmed)) {
    return { type: 'email', value: trimmed.toLowerCase() };
  }

  const normalizedPhone = normalizePhoneIdentifier(trimmed);
  if (normalizedPhone) {
    return { type: 'phone', value: normalizedPhone };
  }

  return { type: 'email', value: '', error: 'Please enter a valid email or phone number' };
};

// ── Realtime profile subscription ──────────────────────────────────────────
// Watches the current user's row in `profiles` for role changes
// (e.g. landlord converts applicant → tenant). When user_type changes the
// auth store is updated instantly so the app re-routes without a logout/login.
let _profileChannel: ReturnType<typeof supabase.channel> | null = null;

function subscribeToProfileChanges(userId: string) {
  if (_profileChannel) {
    supabase.removeChannel(_profileChannel);
    _profileChannel = null;
  }
  _profileChannel = supabase
    .channel(`profile-role:${userId}`)
    .on(
      'postgres_changes' as const,
      { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` },
      async (payload: { new: Record<string, unknown> }) => {
        const newRole = payload.new['user_type'] as UserRole | undefined;
        if (!newRole) return;
        const currentUser = useAuthStore.getState().user;
        if (currentUser && newRole !== currentUser.role) {
          console.log(`🔄 Role changed via realtime: ${currentUser.role} → ${newRole}`);
          await setStorageValue('userRole', newRole);
          useAuthStore.setState({ user: { ...currentUser, role: newRole } });
        }
      }
    )
    .subscribe();
}

function unsubscribeFromProfileChanges() {
  if (_profileChannel) {
    supabase.removeChannel(_profileChannel);
    _profileChannel = null;
  }
}
// ───────────────────────────────────────────────────────────────────────────

// Helper to convert Supabase user and profile to AuthUser
const toAuthUser = (user: User, profile: UserProfile | null, defaultRole?: UserRole): AuthUser => {
  const role = profile?.user_type || 
    (user.user_metadata?.role as UserRole) || 
    (user.user_metadata?.user_type as UserRole) || 
    defaultRole || 
    'tenant';

  const provider = user.app_metadata?.provider;
  const isSocialLogin = profile?.is_social_login || provider === 'google' || false;

  return {
    id: user.id,
    email: user.email || '',
    name: profile?.full_name || user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split('@')[0] || '',
    role: role,
    phone: profile?.phone || user.phone || undefined,
    avatarUrl: profile?.avatar_url || user.user_metadata?.avatar_url || user.user_metadata?.picture || undefined,
    isSocialLogin: isSocialLogin,
    socialProvider: profile?.social_provider || 
      (isSocialLogin ? (provider as 'google' | 'apple' | 'facebook') : null),
    emailVerified: user.email_confirmed_at !== null,
  };
};

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  session: null,
  isLoading: false,
  isInitialized: false,
  error: null,
  pendingVerificationEmail: null,
  pendingOAuthSession: null,

  setPendingVerificationEmail: (email) => {
    set({ pendingVerificationEmail: email });
  },

  initialize: async () => {
    // Guard: don't re-initialize
    if (get().isInitialized) return;

    set({ isLoading: true });

    // Shared auth state listener — registered regardless of session state
    const registerListener = () => {
      // supabase-js awaits this callback while holding its auth lock; any Supabase call
      // awaited here (e.g. getUserProfile) needs that lock too and deadlocks every request.
      // Defer the work so it runs after the lock is released.
      supabase.auth.onAuthStateChange((event, newSession) => {
        setTimeout(() => { void handleAuthEvent(event, newSession); }, 0);
      });
    };

    const handleAuthEvent = async (event: string, newSession: Session | null) => {
      try {
        // Skip SIGNED_IN when a sign-in action is already in progress — the action
        // itself will set the user state after completing its own checks (e.g. role
        // detection for new social users). Allowing the listener to run concurrently
        // causes a race where the user lands on the dashboard before role selection.
        if (event === 'SIGNED_IN' && get().isLoading) return;

        if (event === 'SIGNED_IN' && newSession?.user) {
          const profile = await getUserProfile(newSession.user.id);
          const role = (await getStorageValue('userRole')) as UserRole | null;
          const authUser = toAuthUser(newSession.user, profile, role ?? undefined);
          await setStorageValue('userRole', authUser.role);
          set({ user: authUser, session: newSession });
          subscribeToProfileChanges(newSession.user.id);
        } else if (event === 'TOKEN_REFRESHED' && newSession?.user) {
          // Use the in-memory role as primary source to prevent role flipping
          const currentRole = get().user?.role;
          const profile = await getUserProfile(newSession.user.id);
          const authUser = toAuthUser(newSession.user, profile, currentRole ?? undefined);
          set({ user: authUser, session: newSession });
        } else if (event === 'SIGNED_OUT' || (event === 'TOKEN_REFRESHED' && !newSession)) {
          // TOKEN_REFRESHED with no session = refresh token was invalid/expired
          unsubscribeFromProfileChanges();
          set({ user: null, session: null });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('Refresh Token Not Found') || msg.includes('Invalid Refresh Token')) {
          console.warn('Auth: refresh token expired, signing out.');
          set({ user: null, session: null });
          try { await clearCorruptedSession(); } catch { /* ignore */ }
        } else {
          console.warn('Auth state change error:', msg);
        }
      }
    };

    // ── Step 1: Read local session from AsyncStorage (fast, no network) ──
    let rawSession: Session | null = null;
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        const isExpiredToken =
          error.message.includes('Refresh Token Not Found') ||
          error.message.includes('Invalid Refresh Token');
        if (isExpiredToken) {
          console.warn('Session expired, clearing and redirecting to login.');
        } else {
          console.warn('Session read error, clearing:', error.message);
        }
        try { await clearCorruptedSession(); } catch { /* ignore */ }
        set({ isInitialized: true, isLoading: false });
        registerListener();
        return;
      }
      rawSession = data?.session ?? null;
    } catch (sessionError: unknown) {
      const msg = sessionError instanceof Error ? sessionError.message : '';
      const isExpiredToken =
        msg.includes('Refresh Token Not Found') ||
        msg.includes('Invalid Refresh Token');
      if (isExpiredToken) {
        console.warn('Session expired (thrown), clearing and redirecting to login.');
      } else {
        console.warn('Error getting session:', msg);
      }
      try { await clearCorruptedSession(); } catch { /* ignore */ }
      set({ isInitialized: true, isLoading: false });
      registerListener();
      return;
    }

    // ── Step 2: No session — mark ready and listen for future sign-ins ──
    if (!rawSession) {
      set({ isInitialized: true, isLoading: false });
      registerListener();
      return;
    }

    // ── Step 3: Session exists — capture into a const so TS keeps narrowing ──
    const activeSession: Session = rawSession;
    const sessionUser = activeSession.user;

    const savedRole = (await getStorageValue('userRole')) as UserRole | null;

    // ── Step 4: Load DB profile before initializing so navigation uses the correct role ──
    // Awaiting here adds ~200ms but prevents routing to the wrong dashboard when a role
    // has been changed in the DB since the last session.
    const profile = await getUserProfile(sessionUser.id).catch(() => null);
    const authUser = toAuthUser(sessionUser, profile, savedRole ?? undefined);

    // Keep AsyncStorage in sync so the next cold start also has the right role
    await setStorageValue('userRole', authUser.role);

    set({
      user: authUser,
      session: activeSession,
      isInitialized: true,
      isLoading: false,
    });

    // Subscribe to profile changes for already-logged-in users so a role
    // change (e.g. applicant → tenant) is reflected immediately on their device.
    subscribeToProfileChanges(sessionUser.id);

    // ── Step 5: Register auth state listener ──
    registerListener();
  },

  signUp: async (identifier, password, name, role) => {
    try {
      set({ isLoading: true, error: null });

      // Prevent tenant self-signup - tenants must be invited
      if (role === 'tenant') {
        const errorMessage = 'Tenant accounts can only be created via invitation. Contact your landlord for access.';
        set({ isLoading: false, error: errorMessage });
        return { success: false, error: errorMessage };
      }

      const resolved = resolveAuthIdentifier(identifier);
      if (resolved.error) {
        set({ isLoading: false, error: resolved.error });
        return { success: false, error: resolved.error };
      }

      const signUpPayload = {
        password,
        options: {
          emailRedirectTo: 'aralink://',
          data: {
            full_name: name,
            role: role,
            user_type: role,
          },
        },
      };

      const { data, error } = await supabase.auth.signUp(
        resolved.type === 'email'
          ? { ...signUpPayload, email: resolved.value }
          : { ...signUpPayload, phone: resolved.value }
      );

      if (error) {
        // "Error sending confirmation email" means the user account WAS created in Supabase
        // but the email provider failed (e.g. no SMTP configured, rate-limited).
        // Treat it as a successful signup that needs email verification.
        if (
          error.message.toLowerCase().includes('error sending confirmation email') ||
          error.message.toLowerCase().includes('sending confirmation email')
        ) {
          await setStorageValue('userRole', role);
          await setStorageValue('userName', name);
          set({ isLoading: false, pendingVerificationEmail: resolved.value });
          return {
            success: true,
            needsVerification: true,
            verificationType: resolved.type,
            verificationTarget: resolved.value,
          };
        }

        // Handle specific error cases
        let errorMessage = error.message;

        // Check for duplicate credential error
        if (error.message.includes('User already registered') ||
            error.message.includes('already been registered') ||
            error.message.includes('already exists')) {
          errorMessage = resolved.type === 'phone'
            ? 'An account with this phone number already exists. Please login instead.'
            : 'An account with this email already exists. Please login instead.';
        }

        set({ isLoading: false, error: errorMessage });
        return { success: false, error: errorMessage };
      }

      // Supabase returns a user even for existing emails with email confirmation disabled
      // Check if user.identities is empty (indicates user already exists)
      if (data.user && data.user.identities && data.user.identities.length === 0) {
        const errorMessage = resolved.type === 'phone'
          ? 'An account with this phone number already exists. Please login instead.'
          : 'An account with this email already exists. Please login instead.';
        set({ isLoading: false, error: errorMessage });
        return { success: false, error: errorMessage };
      }

      if (data.user) {
        // NOTE: Profile creation is handled by the database trigger (handle_new_user)
        // which runs with SECURITY DEFINER to bypass RLS.
        // DO NOT call upsertUserProfile here - the user is not authenticated yet
        // (email not verified), so RLS would block the insert.

        // Save role to storage for local use
        await setStorageValue('userRole', role);
        await setStorageValue('userName', name);

        // Check if email confirmation is required
        // If user.identities is empty or email is not confirmed, verification is needed
        const needsVerification = resolved.type === 'phone'
          ? !data.user.phone_confirmed_at
          : !data.user.email_confirmed_at;

        if (needsVerification) {
          set({ 
            isLoading: false, 
            pendingVerificationEmail: resolved.value,
          });
          return {
            success: true,
            needsVerification: true,
            verificationType: resolved.type,
            verificationTarget: resolved.value,
          };
        }

        // If no verification needed, set user
        const authUser: AuthUser = {
          id: data.user.id,
          email: data.user.email || (resolved.type === 'email' ? resolved.value : ''),
          name: name,
          role: role,
          phone: data.user.phone || (resolved.type === 'phone' ? resolved.value : undefined),
          isSocialLogin: false,
          emailVerified: data.user.email_confirmed_at !== null,
        };

        set({ user: authUser, session: data.session, isLoading: false });
        return {
          success: true,
          needsVerification: false,
          verificationType: resolved.type,
          verificationTarget: resolved.value,
        };
      }

      set({ isLoading: false });
      return { success: false, error: 'Failed to create account' };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred';
      set({ isLoading: false, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  signIn: async (identifier, password) => {
    try {
      set({ isLoading: true, error: null });

      const resolved = resolveAuthIdentifier(identifier);
      if (resolved.error) {
        set({ isLoading: false, error: resolved.error });
        return { success: false, error: resolved.error };
      }

      const { data, error } = await supabase.auth.signInWithPassword(
        resolved.type === 'email'
          ? { email: resolved.value, password }
          : { phone: resolved.value, password }
      );

      if (error) {
        set({ isLoading: false, error: error.message });
        return { success: false, error: error.message };
      }

      if (data.user) {
        const profile = await getUserProfile(data.user.id);

        if (profile?.account_status === 'suspended') {
          await supabase.auth.signOut();
          const suspendedMessage =
            'This account is not active. Please contact your landlord/property manager for a new invitation.';
          set({ isLoading: false, error: suspendedMessage, user: null, session: null });
          return { success: false, error: suspendedMessage };
        }

        const savedRole = await getStorageValue('userRole') as UserRole | null;
        const savedName = await getStorageValue('userName');
        
        const authUser = toAuthUser(data.user, profile, savedRole || undefined);
        
        if (!authUser.name && savedName) {
          authUser.name = savedName;
        }

        if (authUser.role) {
          await setStorageValue('userRole', authUser.role);
        }

        set({ user: authUser, session: data.session, isLoading: false });
        return { success: true, user: authUser };
      }

      set({ isLoading: false });
      return { success: false, error: 'Failed to sign in' };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred';
      set({ isLoading: false, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  signOut: async () => {
    unsubscribeFromProfileChanges();
    // Before signing out (it needs the session): stop this phone getting this account's pushes.
    await unregisterPushToken();
    try {
      await supabase.auth.signOut();
    } catch (error) {
      console.warn('signOut error (clearing local state anyway):', error);
    } finally {
      try { await removeStorageValue('userRole'); } catch { /* ignore */ }
      try { await removeStorageValue('userName'); } catch { /* ignore */ }
      try { await removeStorageValue('pendingUserRole'); } catch { /* ignore */ }
      set({ user: null, session: null, isLoading: false, pendingVerificationEmail: null });
    }
  },

  signInWithGoogle: async (role?: UserRole) => {
    console.log('[GoogleAuth] signInWithGoogle: start', { role });
    try {
      set({ isLoading: true, error: null });

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: 'aralink://oauth-redirect',
          queryParams: { access_type: 'offline', prompt: 'consent' },
          skipBrowserRedirect: true,
        },
      });

      console.log('[GoogleAuth] signInWithOAuth result', {
        hasUrl: !!data?.url,
        url: data?.url,
        error: error?.message,
      });

      if (error || !data?.url) {
        set({ isLoading: false, error: error?.message || 'Failed to get Google sign-in URL' });
        return { success: false, error: error?.message || 'Failed to get Google sign-in URL' };
      }

      // Open in-app browser and wait for redirect
      const { openAuthSessionAsync } = await import('expo-web-browser');
      console.log('[GoogleAuth] opening auth session...');
      const result = await openAuthSessionAsync(data.url, 'aralink://oauth-redirect');
      console.log('[GoogleAuth] openAuthSessionAsync result', {
        type: result.type,
        url: 'url' in result ? result.url : undefined,
      });

      if (result.type !== 'success' || !result.url) {
        set({ isLoading: false });
        console.log('[GoogleAuth] sign-in cancelled or dismissed', { type: result.type });
        return { success: false, error: 'Google sign-in was cancelled' };
      }

      return await completeOAuthRedirect(result.url, role);
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred';
      console.error('[GoogleAuth] signInWithGoogle: error', errorMessage, error);
      set({ isLoading: false, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  completeSocialSignIn: async (role: UserRole) => {
    const pending = get().pendingOAuthSession;
    if (!pending) return { success: false, error: 'No pending social session' };

    try {
      set({ isLoading: true });

      await upsertUserProfile({
        id: pending.user.id,
        user_type: role,
        full_name: pending.user.user_metadata?.full_name || pending.user.user_metadata?.name || pending.user.email?.split('@')[0] || '',
        is_social_login: true,
        social_provider: pending.provider,
      });

      const profile = await getUserProfile(pending.user.id);
      const authUser = toAuthUser(pending.user, profile, role);
      set({ user: authUser, session: pending.session, pendingOAuthSession: null, isLoading: false });
      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to complete sign-in';
      set({ isLoading: false, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  updateAvatar: async (avatarUrl: string) => {
    const currentUser = get().user;
    if (!currentUser) {
      return { success: false, error: 'No user logged in' };
    }

    try {
      // Update profile in database — always include NOT NULL columns
      const result = await upsertUserProfile({
        id: currentUser.id,
        user_type: currentUser.role,
        full_name: currentUser.name ?? '',
        avatar_url: avatarUrl,
      });

      if (result) {
        // Update local state
        set({ 
          user: { 
            ...currentUser, 
            avatarUrl 
          } 
        });
        return { success: true };
      }

      return { success: false, error: 'Failed to update avatar' };
    } catch (error) {
      console.error('Error updating avatar:', error);
      return { success: false, error: 'Failed to update avatar' };
    }
  },

  updateProfile: async (fields: { name?: string; phone?: string }) => {
    const currentUser = get().user;
    if (!currentUser) return { success: false, error: 'No user logged in' };

    try {
      const result = await upsertUserProfile({
        id: currentUser.id,
        // Always include NOT NULL columns so the upsert succeeds even when
        // the INSERT path is taken (profile row missing).
        user_type: currentUser.role,
        full_name: fields.name ?? currentUser.name ?? '',
        ...(fields.phone !== undefined ? { phone: fields.phone } : {}),
      });

      if (result) {
        set({
          user: {
            ...currentUser,
            ...(fields.name !== undefined ? { name: fields.name } : {}),
            ...(fields.phone !== undefined ? { phone: fields.phone } : {}),
          },
        });
        return { success: true };
      }

      return { success: false, error: 'Failed to update profile' };
    } catch (error) {
      console.error('Error updating profile:', error);
      return { success: false, error: 'Failed to update profile' };
    }
  },

  updateUserRole: async (role: UserRole) => {
    try {
      set({ isLoading: true, error: null });

      const { user } = get();
      if (!user) {
        set({ isLoading: false });
        return { success: false, error: 'No user logged in' };
      }

      const { error } = await supabase
        .from('profiles')
        .update({ user_type: role, updated_at: new Date().toISOString() })
        .eq('id', user.id);

      if (error && error.code !== 'PGRST205') {
        set({ isLoading: false, error: error.message });
        return { success: false, error: error.message };
      }

      await setStorageValue('userRole', role);
      set({ 
        user: { ...user, role },
        isLoading: false 
      });

      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred';
      set({ isLoading: false, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  resetPassword: async (email: string) => {
    try {
      set({ isLoading: true, error: null });

      const redirectTo = 'https://www.aaralink.ca/invite-auth';
      const supabaseUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
      const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';

      // Call the raw REST endpoint to avoid PKCE — the SDK stores the verifier on-device
      // which means the web browser clicking the email link can't complete the exchange.
      const res = await fetch(`${supabaseUrl}/auth/v1/recover`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
        },
        body: JSON.stringify({ email, redirect_to: redirectTo }),
      });

      const error = res.ok ? null : await res.text();

      if (error) {
        set({ isLoading: false, error });
        return { success: false, error };
      }

      set({ isLoading: false });
      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred';
      set({ isLoading: false, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  },

  clearError: () => {
    set({ error: null });
  },
}));

// Some Android builds deliver the `aralink://oauth-redirect` deep link both to
// `openAuthSessionAsync` (inside `signInWithGoogle`) AND to the `/oauth-redirect`
// route directly, so `completeOAuthRedirect` can be called twice with the same
// one-time PKCE code. Only the first call may exchange the code; the second must
// reuse that result instead of failing with "auth code and code verifier should
// be non-empty".
const oauthRedirectInFlight = new Map<string, Promise<{ success: boolean; isNewUser?: boolean; error?: string }>>();

// Exchange the redirect URL from a social OAuth flow (Google, etc.) for a Supabase
// session and update the auth store. Shared by `signInWithGoogle` (when
// `openAuthSessionAsync` resolves directly) and the `/oauth-redirect` screen
// (the fallback when the OS opens that deep link in the app instead).
export const completeOAuthRedirect = async (
  redirectUrl: string,
  role?: UserRole
): Promise<{ success: boolean; isNewUser?: boolean; error?: string }> => {
  // Supabase uses PKCE flow (returns ?code=) on mobile but may fall back to
  // implicit flow (returns #access_token=) in some configs.
  const queryString = redirectUrl.includes('?') ? redirectUrl.split('?')[1].split('#')[0] : '';
  const hashString = redirectUrl.includes('#') ? redirectUrl.split('#')[1] : '';
  const queryParams = new URLSearchParams(queryString);
  const hashParams = new URLSearchParams(hashString);
  const dedupeKey = queryParams.get('code') || hashParams.get('access_token') || redirectUrl;

  const existing = oauthRedirectInFlight.get(dedupeKey);
  if (existing) {
    console.log('[GoogleAuth] completeOAuthRedirect: duplicate redirect for same code, reusing in-flight result', { dedupeKey });
    return existing;
  }

  const promise = runCompleteOAuthRedirect(redirectUrl, role, queryParams, hashParams);
  oauthRedirectInFlight.set(dedupeKey, promise);
  promise.finally(() => oauthRedirectInFlight.delete(dedupeKey));
  return promise;
};

const runCompleteOAuthRedirect = async (
  redirectUrl: string,
  role: UserRole | undefined,
  queryParams: URLSearchParams,
  hashParams: URLSearchParams
): Promise<{ success: boolean; isNewUser?: boolean; error?: string }> => {
  console.log('[GoogleAuth] completeOAuthRedirect: start', { redirectUrl, role });
  try {
    const oauthError = queryParams.get('error_description') || hashParams.get('error_description') || queryParams.get('error') || hashParams.get('error');
    if (oauthError) {
      console.log('[GoogleAuth] completeOAuthRedirect: oauth error in redirect', oauthError);
      useAuthStore.setState({ isLoading: false, error: oauthError });
      return { success: false, error: oauthError };
    }

    const code = queryParams.get('code');
    const accessToken = hashParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token');

    console.log('[GoogleAuth] completeOAuthRedirect: parsed redirect', {
      hasCode: !!code,
      hasAccessToken: !!accessToken,
      hasRefreshToken: !!refreshToken,
    });

    let sessionData: any;
    let sessionError: any;

    if (code) {
      // PKCE flow — exchange the one-time code for a session
      console.log('[GoogleAuth] completeOAuthRedirect: exchanging code for session (PKCE)');
      const res = await supabase.auth.exchangeCodeForSession(code);
      sessionData = res.data;
      sessionError = res.error;
    } else if (accessToken) {
      // Implicit flow — set session directly from tokens in hash
      console.log('[GoogleAuth] completeOAuthRedirect: setting session from tokens (implicit)');
      const res = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken || '',
      });
      sessionData = res.data;
      sessionError = res.error;
    } else {
      console.log('[GoogleAuth] completeOAuthRedirect: no code or access_token in redirect URL');
      useAuthStore.setState({ isLoading: false, error: 'No auth code or token in redirect' });
      return { success: false, error: 'No auth code or token in redirect' };
    }

    console.log('[GoogleAuth] completeOAuthRedirect: session result', {
      hasUser: !!sessionData?.user,
      hasSession: !!sessionData?.session,
      userId: sessionData?.user?.id,
      email: sessionData?.user?.email,
      error: sessionError?.message,
    });

    if (sessionError) {
      useAuthStore.setState({ isLoading: false, error: sessionError.message });
      return { success: false, error: sessionError.message };
    }

    const profile = sessionData?.user ? await getUserProfile(sessionData.user.id) : null;
    const isNewUser = !profile?.user_type;

    console.log('[GoogleAuth] completeOAuthRedirect: profile lookup', {
      hasProfile: !!profile,
      userType: profile?.user_type,
      isNewUser,
    });

    if (isNewUser && !role && sessionData?.user && sessionData?.session) {
      // New social user — hold the session and ask them to pick a role
      console.log('[GoogleAuth] completeOAuthRedirect: new user, awaiting role selection');
      useAuthStore.setState({
        pendingOAuthSession: {
          user: sessionData.user,
          session: sessionData.session,
          provider: 'google',
        },
        isLoading: false,
      });
      return { success: true, isNewUser: true };
    }

    if (role) await setStorageValue('pendingUserRole', role);

    const authUser = sessionData?.user ? toAuthUser(sessionData.user, profile, role) : null;
    console.log('[GoogleAuth] completeOAuthRedirect: success, signed in', {
      userId: authUser?.id,
      role: authUser?.role,
    });
    useAuthStore.setState({ user: authUser, session: sessionData?.session, isLoading: false });

    return { success: true, isNewUser: false };
  } catch (error: any) {
    const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred';
    console.error('[GoogleAuth] completeOAuthRedirect: error', errorMessage, error);
    useAuthStore.setState({ isLoading: false, error: errorMessage });
    return { success: false, error: errorMessage };
  }
};

// Export helper hooks
export const useIsAuthenticated = () => {
  const user = useAuthStore((state) => state.user);
  return !!user;
};

export const useUserRole = () => {
  const user = useAuthStore((state) => state.user);
  return user?.role || null;
};
