// Sign-in with Amazon Cognito (Phase 7.4b), using Cognito's own sign-in pages ("managed login").
//
// The standard flow for browser apps, "authorization code with PKCE" (no secret in the browser):
// 1. startSignIn: make a one-time secret (the PKCE verifier) and a random `state`, keep both in this
//    tab, and send the person to Cognito with only a fingerprint of the secret.
// 2. Cognito signs them in (password, authenticator app code) and sends them back to /signed-in.
// 3. completeSignIn: check the returned `state` is ours (stops forged returns), then swap the one-time
//    code plus the secret for tokens. Only this tab, which holds the secret, can do that.
// Tokens: an access token for 15 minutes, renewed quietly with the refresh token while the person
// is using the app (up to 12 hours). Signing out revokes the refresh token and passes through
// Cognito's sign-out page, so the next person at a shared computer must sign in again.
//
// Settings come in at build time (step 7.6 fills them in from the Terraform outputs):
//   VITE_COGNITO_DOMAIN     e.g. practice-staging.auth.ap-south-1.amazoncognito.com
//   VITE_COGNITO_CLIENT_ID  the web app client id
//   VITE_SIGNIN_REDIRECT    e.g. https://<web address>/signed-in

export interface CognitoConfig {
  domain: string;
  clientId: string;
  redirectUri: string;
  /** Where Cognito sends people after signing out: the site's home address. */
  logoutUri: string;
}

/** Null when this build has no Cognito settings (development, tests, or not set up yet). */
export function cognitoConfig(): CognitoConfig | null {
  const domain = import.meta.env.VITE_COGNITO_DOMAIN as string | undefined;
  const clientId = import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined;
  const redirectUri = import.meta.env.VITE_SIGNIN_REDIRECT as string | undefined;
  if (!domain || !clientId || !redirectUri) return null;
  return { domain, clientId, redirectUri, logoutUri: new URL('/', redirectUri).toString() };
}

/** Leaving the app for Cognito's pages. Replaceable in tests. */
export const browser = { go: (url: string) => window.location.assign(url) };

const PENDING = 'practice.signInPending';   // { verifier, state } while away at Cognito

export interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  /** Milliseconds since 1970 when the access token stops working. */
  expiresAt: number;
}

function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** Go to Cognito's sign-in page. */
export async function startSignIn(c: CognitoConfig): Promise<void> {
  const verifier = randomString();
  const state = randomString(16);
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state }));
  const url = new URL(`https://${c.domain}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    scope: 'openid email',
    state,
    code_challenge: await challengeFor(verifier),
    code_challenge_method: 'S256',
  }).toString();
  browser.go(url.toString());
}

export class SignInFailed extends Error {}

async function tokenRequest(c: CognitoConfig, body: Record<string, string>): Promise<Tokens> {
  let res: Response;
  try {
    res = await fetch(`https://${c.domain}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.clientId, ...body }).toString(),
    });
  } catch {
    throw new SignInFailed('Cannot reach the sign-in service. Check your connection and try again.');
  }
  if (!res.ok) throw new SignInFailed('Sign-in did not complete. Please sign in again.');
  const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!t.access_token || !t.expires_in) throw new SignInFailed('Sign-in did not complete. Please sign in again.');
  return { accessToken: t.access_token, refreshToken: t.refresh_token ?? null, expiresAt: Date.now() + t.expires_in * 1000 };
}

/** Back from Cognito with ?code=...&state=...: check the state is ours, then fetch the tokens. */
export async function completeSignIn(c: CognitoConfig, search: string): Promise<Tokens> {
  const params = new URLSearchParams(search);
  const pending = sessionStorage.getItem(PENDING);
  sessionStorage.removeItem(PENDING);   // one use only
  const saved = pending ? (JSON.parse(pending) as { verifier: string; state: string }) : null;
  const code = params.get('code');
  if (params.get('error')) throw new SignInFailed('Sign-in was cancelled or refused. Please sign in again.');
  if (!saved || !code || params.get('state') !== saved.state) {
    throw new SignInFailed('This sign-in link is not valid here. Please sign in again.');
  }
  return tokenRequest(c, { grant_type: 'authorization_code', code, redirect_uri: c.redirectUri, code_verifier: saved.verifier });
}

/** A new access token from the refresh token (the refresh token itself stays the same). */
export async function refreshTokens(c: CognitoConfig, refreshToken: string): Promise<Tokens> {
  const t = await tokenRequest(c, { grant_type: 'refresh_token', refresh_token: refreshToken });
  return { ...t, refreshToken: t.refreshToken ?? refreshToken };
}

/** End the refresh token at Cognito, so it can never be used again (security review F9). */
export async function revokeRefreshToken(c: CognitoConfig, refreshToken: string): Promise<void> {
  try {
    await fetch(`https://${c.domain}/oauth2/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.clientId, token: refreshToken }).toString(),
    });
  } catch {
    // The token still expires on its own within 12 hours; signing out locally goes ahead.
  }
}

/** Cognito's sign-out page, which also ends its own sign-in session, then back to the site. */
export function signOutAtCognito(c: CognitoConfig): void {
  const url = new URL(`https://${c.domain}/logout`);
  url.search = new URLSearchParams({ client_id: c.clientId, logout_uri: c.logoutUri }).toString();
  browser.go(url.toString());
}
