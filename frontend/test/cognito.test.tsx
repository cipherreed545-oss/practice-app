// Sign-in with Cognito (Phase 7.4b), against a stand-in for Cognito. Dummy accounts only.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api.ts';
import { browser } from '../src/cognito.ts';
import { A, fakeApi, meA, renderAt } from './helpers.tsx';

const DOMAIN = 'practice-test.auth.ap-south-1.amazoncognito.com';
const REDIRECT = 'http://localhost:5173/signed-in';
let went: string[] = [];

beforeEach(() => {
  vi.stubEnv('VITE_COGNITO_DOMAIN', DOMAIN);
  vi.stubEnv('VITE_COGNITO_CLIENT_ID', 'test-client');
  vi.stubEnv('VITE_SIGNIN_REDIRECT', REDIRECT);
  went = [];
  vi.spyOn(browser, 'go').mockImplementation((url) => { went.push(url); });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

async function sha256url(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function signedInWithCognito(expiresInMs: number) {
  sessionStorage.setItem('practice.accessToken', 'old-access');
  sessionStorage.setItem('practice.refreshToken', 'the-refresh-token');
  sessionStorage.setItem('practice.expiresAt', String(Date.now() + expiresInMs));
}

describe('signing in with Cognito', () => {
  it('sends people to Cognito with a PKCE fingerprint and a random state, never the secret itself', async () => {
    fakeApi({});
    renderAt('/sign-in');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(went).toHaveLength(1));
    const url = new URL(went[0]!);
    expect(url.origin + url.pathname).toBe(`https://${DOMAIN}/oauth2/authorize`);
    const q = url.searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe('test-client');
    expect(q.get('redirect_uri')).toBe(REDIRECT);
    expect(q.get('scope')).toBe('openid email');
    expect(q.get('code_challenge_method')).toBe('S256');
    const pending = JSON.parse(sessionStorage.getItem('practice.signInPending')!) as { verifier: string; state: string };
    expect(q.get('state')).toBe(pending.state);
    expect(q.get('code_challenge')).toBe(await sha256url(pending.verifier));
    expect(went[0]).not.toContain(pending.verifier);
  });

  it('refuses a return whose state is not the one it sent', async () => {
    const calls = fakeApi({});
    sessionStorage.setItem('practice.signInPending', JSON.stringify({ verifier: 'v', state: 'ours' }));
    window.history.replaceState(null, '', '/signed-in?code=abc&state=forged');
    renderAt('/signed-in');
    expect(await screen.findByRole('alert')).toHaveTextContent('This sign-in link is not valid here. Please sign in again.');
    expect(calls).toHaveLength(0);
    expect(sessionStorage.getItem('practice.accessToken')).toBeNull();
    expect(sessionStorage.getItem('practice.signInPending')).toBeNull();
  });

  it('swaps the code and the secret for tokens, removes the code from the address, and signs in', async () => {
    const calls = fakeApi({
      'POST /oauth2/token': { body: { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 900, token_type: 'Bearer' } },
      'GET /api/me': { body: meA },
    });
    sessionStorage.setItem('practice.signInPending', JSON.stringify({ verifier: 'the-verifier', state: 'ours' }));
    window.history.replaceState(null, '', '/signed-in?code=one-time-code&state=ours');
    renderAt('/signed-in');
    expect(await screen.findByRole('heading', { name: 'Patients' })).toBeInTheDocument();   // one practice: straight to its patients
    const token = calls.find((c) => c.url.pathname === '/oauth2/token')!;
    expect(token.url.host).toBe(DOMAIN);
    expect(Object.fromEntries(new URLSearchParams(token.body as string))).toEqual({
      client_id: 'test-client', grant_type: 'authorization_code', code: 'one-time-code', redirect_uri: REDIRECT, code_verifier: 'the-verifier',
    });
    expect(window.location.search).toBe('');
    expect(sessionStorage.getItem('practice.accessToken')).toBe('new-access');
    expect(sessionStorage.getItem('practice.refreshToken')).toBe('new-refresh');
    expect(calls.find((c) => c.url.pathname === '/api/me')?.auth).toBe('Bearer new-access');
  });
});

describe('while signed in with Cognito', () => {
  it('renews the access token just before it runs out, then uses the new one', async () => {
    const calls = fakeApi({
      'POST /oauth2/token': { body: { access_token: 'renewed-access', expires_in: 900, token_type: 'Bearer' } },
      'GET /api/me': { body: meA },
    });
    signedInWithCognito(30_000);   // 30 seconds left
    await api('/api/me');
    const renewal = calls.find((c) => c.url.pathname === '/oauth2/token')!;
    expect(Object.fromEntries(new URLSearchParams(renewal.body as string))).toEqual({
      client_id: 'test-client', grant_type: 'refresh_token', refresh_token: 'the-refresh-token',
    });
    expect(calls.find((c) => c.url.pathname === '/api/me')?.auth).toBe('Bearer renewed-access');
    expect(sessionStorage.getItem('practice.refreshToken')).toBe('the-refresh-token');
  });

  it('does not renew while the token still has time', async () => {
    const calls = fakeApi({ 'GET /api/me': { body: meA } });
    signedInWithCognito(10 * 60_000);
    await api('/api/me');
    expect(calls.map((c) => c.url.pathname)).toEqual(['/api/me']);
  });

  it('signs out when renewal is refused', async () => {
    fakeApi({ 'POST /oauth2/token': { status: 400, body: { error: 'invalid_grant' } }, 'POST /oauth2/revoke': { body: {} } });
    signedInWithCognito(10_000);
    await expect(api('/api/me')).rejects.toThrow();
    expect(sessionStorage.getItem('practice.accessToken')).toBeNull();
  });

  it('signing out revokes the refresh token, clears the tab and passes through Cognito sign-out', async () => {
    const calls = fakeApi({
      'GET /api/me': { body: meA },
      [`GET /api/practices/${A}/patients`]: { body: { patients: [], nextAfter: null } },
      'POST /oauth2/revoke': { body: {} },
    });
    signedInWithCognito(10 * 60_000);
    renderAt(`/practices/${A}/patients`);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(went).toHaveLength(1));
    const revoke = calls.find((c) => c.url.pathname === '/oauth2/revoke')!;
    expect(Object.fromEntries(new URLSearchParams(revoke.body as string))).toEqual({ client_id: 'test-client', token: 'the-refresh-token' });
    const out = new URL(went[0]!);
    expect(out.origin + out.pathname).toBe(`https://${DOMAIN}/logout`);
    expect(out.searchParams.get('logout_uri')).toBe('http://localhost:5173/');
    for (const k of ['practice.accessToken', 'practice.refreshToken', 'practice.expiresAt']) expect(sessionStorage.getItem(k), k).toBeNull();
  });
});
