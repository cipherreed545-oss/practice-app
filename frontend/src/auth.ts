// Who is signed in. The browser holds only a short-lived access token, never database settings.
//
// Development builds (the Vite dev server and tests) offer a "choose a dummy user" sign-in that
// asks the local API for a token. Production builds never include it: `import.meta.env.DEV` is
// false there, so the bundler drops that code. Cognito sign-in arrives in Phase 7.
import type { DevLoginResponse } from '@practice/shared';

const KEY = 'practice.accessToken';
const listeners = new Set<() => void>();

export const devLoginAvailable: boolean = import.meta.env.DEV;

export function getToken(): string | null {
  return sessionStorage.getItem(KEY);
}

function setToken(token: string | null): void {
  if (token) sessionStorage.setItem(KEY, token);
  else sessionStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

export function onTokenChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export type SignOutReason = 'idle';
let lastReason: SignOutReason | null = null;

export function signOut(reason?: SignOutReason): void {
  lastReason = reason ?? null;
  setToken(null);
}

/** Why the last sign-out happened, once (the sign-in page shows it). */
export function takeSignOutReason(): SignOutReason | null {
  const r = lastReason;
  lastReason = null;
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
