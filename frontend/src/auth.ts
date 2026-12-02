// Who is signed in. The browser holds only short-lived tokens, never database settings.
//
// - Production builds sign in with Amazon Cognito (cognito.ts): a 15-minute access token, renewed
//   quietly with the refresh token while the app is in use, both kept in this tab only (sessionStorage,
//   cleared when the tab closes). Signing out revokes the refresh token and passes through Cognito's
//   sign-out page.
// - Development builds (the Vite dev server and tests) also offer a "choose a dummy user" sign-in that
//   asks the local API for a token. Production builds never include it: `import.meta.env.DEV` is
//   false there, so the bundler drops that code.
import type { DevLoginResponse } from '@practice/shared';
import { cognitoConfig, refreshTokens, revokeRefreshToken, signOutAtCognito, type Tokens } from './cognito.ts';

const KEY = 'practice.accessToken';
const REFRESH = 'practice.refreshToken';
const EXPIRES = 'practice.expiresAt';
const REASON = 'practice.signOutReason';   // survives the trip through Cognito's sign-out page
const listeners = new Set<() => void>();

export const devLoginAvailable: boolean = import.meta.env.DEV;

/** Renew this long before the access token runs out. */
const RENEW_BEFORE_MS = 60_000;

export function getToken(): string | null {
  return sessionStorage.getItem(KEY);
}

function notify(): void {
  listeners.forEach((l) => l());
}

function setToken(token: string | null): void {
  if (token) sessionStorage.setItem(KEY, token);
  else sessionStorage.removeItem(KEY);
  notify();
}

/** After a Cognito sign-in or renewal. */
export function setTokens(t: Tokens): void {
  if (t.refreshToken) sessionStorage.setItem(REFRESH, t.refreshToken);
  sessionStorage.setItem(EXPIRES, String(t.expiresAt));
  setToken(t.accessToken);
}

export function onTokenChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let renewing: Promise<string | null> | null = null;

/**
 * The access token to send with a request, renewed first if it is about to run out. Requests only
 * happen while the app is in use, and the 15-minute idle sign-out ends everything, so a forgotten
 * tab is never kept signed in by renewals.
 */
export async function freshToken(): Promise<string | null> {
  const token = getToken();
  const refresh = sessionStorage.getItem(REFRESH);
  const expiresAt = Number(sessionStorage.getItem(EXPIRES) ?? 0);
  const c = cognitoConfig();
  if (!token || !refresh || !c || expiresAt - Date.now() > RENEW_BEFORE_MS) return token;
  renewing ??= refreshTokens(c, refresh)
    .then((t) => { setTokens(t); return t.accessToken; })
    .catch(() => { signOut(); return null; })
    .finally(() => { renewing = null; });
  return renewing;
}

export type SignOutReason = 'idle';

/**
 * Sign out of this tab. With Cognito, also revoke the refresh token (it can never be used again,
 * security review F9) and pass through Cognito's sign-out page, so the next person at a shared
 * computer cannot be signed straight back in.
 */
export function signOut(reason?: SignOutReason): void {
  const refresh = sessionStorage.getItem(REFRESH);
  sessionStorage.removeItem(REFRESH);
  sessionStorage.removeItem(EXPIRES);
  if (reason) sessionStorage.setItem(REASON, reason);
  else sessionStorage.removeItem(REASON);
  setToken(null);
  const c = cognitoConfig();
  if (c && refresh) void revokeRefreshToken(c, refresh).finally(() => signOutAtCognito(c));
}

/** Why the last sign-out happened, once (the sign-in page shows it). */
export function takeSignOutReason(): SignOutReason | null {
  const r = sessionStorage.getItem(REASON) as SignOutReason | null;
  sessionStorage.removeItem(REASON);
  return r;
}

export async function signInAsDummyUser(userId: string): Promise<void> {
  if (!devLoginAvailable) throw new Error('Development sign-in is not available in this build.');
  const res = await fetch('/api/dev/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  if (!res.ok) throw new Error('Sign-in failed. Is the API running? (make api)');
  const body = (await res.json()) as DevLoginResponse;
  setToken(body.accessToken);
}
