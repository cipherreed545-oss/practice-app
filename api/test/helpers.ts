import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import type pg from 'pg';
import { DEV_USERS } from '@practice/shared';
import { buildApp } from '../src/app.ts';
import { createDevAuth, createVerifier } from '../src/auth.ts';
import { loadAiSettings, type Config, type DbSettings } from '../src/config.ts';
import type { ScanReader } from '../src/ai/reader.ts';
import { createDb, createPool } from '../src/db.ts';
import { s3Storage } from '../src/storage.ts';
import { devIdentityProvider, type IdentityProvider } from '../src/idp.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_DB } from './globalSetup.ts';
import { localStorage } from './storageEnv.ts';

const storageSettings = localStorage();
export const storageForTests = { settings: storageSettings, storage: s3Storage(storageSettings) };

export const dbSettings: DbSettings = {
  host: process.env.PGHOST ?? '',
  port: Number(process.env.PGPORT ?? 5432),
  database: TEST_DB,
  user: 'practice_app',
  password: process.env.PGPASSWORD || undefined,
};

export function user(key: string): string {
  const u = DEV_USERS.find((d) => d.key === key);
  if (!u) throw new Error(`unknown dummy user ${key}`);
  return u.id;
}

const baseConfig = (authMode: 'dev' | 'cognito'): Config => ({
  appEnv: 'test', authMode, host: '127.0.0.1', port: 0, db: dbSettings, storage: storageSettings, ai: loadAiSettings({}, 'test'),
});

/** An app in development-login mode, with a pool the test can inspect. */
export async function devApp(opts: {
  poolSize?: number; logger?: object; rateLimit?: { max: number; windowMs: number }; trustedProxies?: string[];
  /** Replace some sign-in provider calls, for example to record them or make them fail. */
  idp?: Partial<IdentityProvider>;
  /** Reading scanned pages (step 5): a fake reader, and settings such as the daily limit. */
  scanReader?: ScanReader;
  ai?: Partial<Config['ai']>;
} = {}) {
  const pool = createPool(dbSettings, opts.poolSize ?? 5);
  const dev = await createDevAuth();
  // Each test app gets its own throwaway stand-in for Cognito.
  const local = devIdentityProvider(join(mkdtempSync(join(tmpdir(), 'practice-idp-')), 'accounts.json'));
  const idp = { ...local, ...opts.idp };
  const config = baseConfig('dev');
  const app = buildApp({ config: { ...config, trustedProxies: opts.trustedProxies, ai: { ...config.ai, ...opts.ai } }, db: createDb(pool), storage: storageForTests.storage, idp, verifier: dev.verifier,
    scanReader: opts.scanReader,
    devSign: dev.sign, devAccounts: idp.accounts, devIsDisabled: idp.isDisabled, logger: opts.logger ?? false, rateLimit: opts.rateLimit ?? { max: 100_000, windowMs: 60_000 } });
  const login = async (key: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/dev/login', payload: { userId: user(key) } });
    return (res.json() as { accessToken: string }).accessToken;
  };
  const loginAs = async (userId: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/dev/login', payload: { userId } });
    return (res.json() as { accessToken: string }).accessToken;
  };
  return { app, pool, login, loginAs, close: async () => { await app.close(); await pool.end(); } };
}

// A stand-in for Cognito: our own key pair served as a key set, with Cognito-shaped tokens.
// The API uses the same createVerifier() for real Cognito; only the key source differs.
export const FAKE_COGNITO_ISSUER = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TESTPOOL';
export const FAKE_CLIENT_ID = 'test-client-id';

export async function cognitoLikeApp() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const verifier = createVerifier({ issuer: FAKE_COGNITO_ISSUER, clientId: FAKE_CLIENT_ID, key: createLocalJWKSet({ keys: [jwk] }) });
  const pool: pg.Pool = createPool(dbSettings, 2);
  const notUsed = async () => { throw new Error('not used in these tests'); };
  const idp = { createUser: notUsed, disableUser: notUsed, enableUser: notUsed };
  const app = buildApp({ config: baseConfig('cognito'), db: createDb(pool), storage: storageForTests.storage, idp, verifier, logger: false });

  async function token(
    claims: Record<string, unknown> = {},
    opts: { sub?: string; issuer?: string; expiresIn?: string | number; key?: CryptoKey; kid?: string } = {},
  ) {
    const jwt = new SignJWT({ token_use: 'access', client_id: FAKE_CLIENT_ID, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: opts.kid ?? 'test-key' })
      .setIssuer(opts.issuer ?? FAKE_COGNITO_ISSUER)
      .setIssuedAt()
      .setExpirationTime(opts.expiresIn ?? '1h');
    if (opts.sub !== '') jwt.setSubject(opts.sub ?? user('a_entry'));
    return jwt.sign(opts.key ?? privateKey);
  }
  return { app, token, close: async () => { await app.close(); await pool.end(); } };
}

export const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
