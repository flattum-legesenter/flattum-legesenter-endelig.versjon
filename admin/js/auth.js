/* ==========================================================================
   Google sign-in through Supabase Auth (OAuth 2.0 authorization code + PKCE).

   * The code verifier never leaves this tab; the authorization code is useless
     without it.
   * Tokens live in sessionStorage: gone when the tab closes, not shared with
     other tabs. (HttpOnly cookies need a server on this domain; GitHub Pages
     has none – see docs/ADMIN.md.)
   * Access tokens are short-lived and refreshed in the background.
   * Idle sessions are signed out locally and on the server.
   ========================================================================== */
import { CONFIG } from './config.js';

const STORE = 'flattum-admin-session';
const VERIFIER = 'flattum-admin-pkce';
const authUrl = (path) => `${CONFIG.supabaseUrl}/auth/v1${path}`;

let session = null;
let refreshTimer = null;
let idleTimer = null;
const listeners = new Set();

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function save(s) {
  session = s;
  try { s ? sessionStorage.setItem(STORE, JSON.stringify(s)) : sessionStorage.removeItem(STORE); } catch { /* private mode */ }
  scheduleRefresh();
  listeners.forEach((fn) => fn(session));
}

function fromTokenResponse(data) {
  if (!data?.access_token || !data?.refresh_token) throw new Error('Ugyldig svar fra innloggingen.');
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at ? data.expires_at * 1000 : Date.now() + (data.expires_in || 3600) * 1000,
    user: { id: data.user?.id, email: data.user?.email },
  };
}

async function tokenRequest(grant, body) {
  const res = await fetch(authUrl(`/token?grant_type=${grant}`), {
    method: 'POST',
    headers: { apikey: CONFIG.supabaseAnonKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error_description || data.msg || 'Innloggingen feilet.'); e.status = res.status; throw e; }
  return fromTokenResponse(data);
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (!session) return;
  const wait = Math.max(5_000, session.expires_at - Date.now() - 60_000);
  refreshTimer = setTimeout(() => refresh().catch(() => signOut({ reason: 'expired' })), wait);
}

export async function refresh() {
  if (!session) throw new Error('Ikke innlogget.');
  save(await tokenRequest('refresh_token', { refresh_token: session.refresh_token }));
  return session;
}

/** Starts Google sign-in. Never returns (the page navigates away). */
export async function signIn() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem(VERIFIER, verifier);
  const params = new URLSearchParams({
    provider: 'google',
    redirect_to: CONFIG.siteUrl + CONFIG.adminPath,
    code_challenge: challenge,
    code_challenge_method: 's256',
    prompt: 'select_account',        // always let people pick an account (shared computers)
  });
  location.assign(authUrl(`/authorize?${params}`));
}

/**
 * Called on page load. Completes a sign-in redirect if there is one.
 * @returns {{ error?: string }}
 */
export async function init() {
  const url = new URL(location.href);
  const query = url.searchParams;
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const error = query.get('error_description') || hash.get('error_description') || query.get('error');
  const code = query.get('code');
  if (error || code) {
    history.replaceState(null, '', CONFIG.adminPath);          // remove code/error from the address bar
  }
  if (error) return { error: error.includes('tilgang') || /signup|not allowed|403/i.test(error)
    ? 'Denne Google-kontoen har ikke tilgang til adminpanelet.' : 'Innloggingen ble avbrutt.' };

  if (code) {
    const verifier = sessionStorage.getItem(VERIFIER);
    sessionStorage.removeItem(VERIFIER);
    if (!verifier) return { error: 'Innloggingen må startes fra denne fanen. Prøv igjen.' };
    try { save(await tokenRequest('pkce', { auth_code: code, code_verifier: verifier })); }
    catch (e) { return { error: e.status === 403 ? 'Denne Google-kontoen har ikke tilgang til adminpanelet.' : 'Innloggingen feilet. Prøv igjen.' }; }
  } else {
    try {
      const stored = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (stored?.refresh_token) {
        session = stored;
        if (session.expires_at - Date.now() < 60_000) await refresh(); else scheduleRefresh();
      }
    } catch { save(null); }
  }
  if (session) startIdleWatch();
  return {};
}

export async function signOut({ everywhere = false, reason } = {}) {
  const token = session?.access_token;
  save(null);
  clearTimeout(idleTimer);
  if (token) {
    try {
      await fetch(authUrl(`/logout?scope=${everywhere ? 'global' : 'local'}`), {
        method: 'POST', headers: { apikey: CONFIG.supabaseAnonKey, authorization: `Bearer ${token}` },
      });
    } catch { /* already signed out locally */ }
  }
  if (reason) sessionStorage.setItem('flattum-admin-signout-reason', reason);
}

export function takeSignOutReason() {
  const r = sessionStorage.getItem('flattum-admin-signout-reason');
  sessionStorage.removeItem('flattum-admin-signout-reason');
  return r;
}

export const getSession = () => session;
export const accessToken = () => session?.access_token || null;
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

function startIdleWatch() {
  const reset = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => signOut({ reason: 'idle' }), CONFIG.idleMinutes * 60_000);
  };
  ['pointerdown', 'keydown', 'scroll', 'visibilitychange'].forEach((e) => addEventListener(e, reset, { passive: true }));
  reset();
}
