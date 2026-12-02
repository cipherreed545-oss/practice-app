// Reads settings from environment variables and refuses unsafe combinations.
// This is the only file (with server.ts) that reads process.env.
import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';

export type AuthMode = 'dev' | 'cognito';

export interface DbSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
  /** Deployed only: TLS with the certificate and the server name checked (libpq "verify-full"). */
  ssl?: { ca: string; rejectUnauthorized: true };
}

export interface CognitoSettings {
  region: string;
  userPoolId: string;
  clientId: string;
}

/** Where scan images are kept: S3 in AWS, SeaweedFS (same S3 interface) on a developer's machine. */
export interface StorageSettings {
  bucket: string;
  region: string;
  /** Only for local storage; in AWS the S3 address comes from the region. */
  endpoint?: string;
}

export interface Config {
  appEnv: string;
  authMode: AuthMode;
  host: string;
  port: number;
  db: DbSettings;
  storage: StorageSettings;
  cognito?: CognitoSettings;
  /** Development login only: where the local stand-in for Cognito keeps invited dummy people. */
  devIdpFile?: string;
  /** Deployed only: the load balancer's address ranges. Forwarded headers from anywhere else are ignored. */
  trustedProxies?: string[];
}

export class ConfigError extends Error {}

const APP_ENVS = ['local', 'test', 'staging', 'production'];
// The development login exists only on a developer's own machine and in automated tests.
const DEV_LOGIN_ENVS = ['local', 'test'];
// Running in AWS (security review F14, F19, F21).
const DEPLOYED_ENVS = ['staging', 'production'];

/** Private IPv4 address ranges only (10/8, 172.16/12, 192.168/16), such as the load balancer's subnets. */
function privateRange(entry: string): boolean {
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(entry);
  if (!m || !isIPv4(m[1]!) || Number(m[2]) < 8 || Number(m[2]) > 32) return false;
  const [a, b] = m[1]!.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new ConfigError(`${name} must be set`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const appEnv = required(env, 'APP_ENV');
  if (!APP_ENVS.includes(appEnv)) throw new ConfigError(`APP_ENV must be one of ${APP_ENVS.join(', ')}`);

  // The container image sets NODE_ENV=production; such a process may only run as staging or production,
  // so a deployed image can never be started as "local" or "test" (security review F19).
  if (env.NODE_ENV === 'production' && !DEPLOYED_ENVS.includes(appEnv)) {
    throw new ConfigError('This build is for AWS: APP_ENV must be staging or production');
  }

  const authMode = required(env, 'AUTH_MODE');
  if (authMode !== 'dev' && authMode !== 'cognito') throw new ConfigError('AUTH_MODE must be dev or cognito');
  if (authMode === 'dev' && (!DEV_LOGIN_ENVS.includes(appEnv) || env.NODE_ENV === 'production')) {
    throw new ConfigError('The development login is only allowed when APP_ENV is local or test');
  }

  const config: Config = {
    appEnv,
    authMode,
    host: env.API_HOST?.trim() || '127.0.0.1',
    port: Number(env.API_PORT ?? 3000),
    db: {
      host: required(env, 'APP_DB_HOST'),
      port: Number(env.APP_DB_PORT ?? 5432),
      database: required(env, 'APP_DB_NAME'),
      user: required(env, 'APP_DB_USER'),
      password: env.APP_DB_PASSWORD || undefined,
    },
    storage: {
      bucket: required(env, 'S3_BUCKET'),
      region: env.S3_REGION?.trim() || 'ap-south-1',
      endpoint: env.S3_ENDPOINT?.trim() || undefined,
    },
  };
  if (config.storage.endpoint && !DEV_LOGIN_ENVS.includes(appEnv)) {
    // In AWS the API must talk to real S3 in its region, never to another storage service.
    throw new ConfigError('S3_ENDPOINT is only allowed when APP_ENV is local or test');
  }
  if (config.db.user !== 'practice_app') {
    // Any other role could be the table owner or a superuser; the API must run under row-level security.
    throw new ConfigError('APP_DB_USER must be practice_app');
  }
  if (authMode === 'dev') {
    config.devIdpFile = env.DEV_IDP_FILE?.trim() || '/tmp/practice-dev-idp.json';
  }
  if (authMode === 'cognito') {
    config.cognito = {
      region: env.COGNITO_REGION?.trim() || 'ap-south-1',
      userPoolId: required(env, 'COGNITO_USER_POOL_ID'),
      clientId: required(env, 'COGNITO_CLIENT_ID'),
    };
  }
  if (DEPLOYED_ENVS.includes(appEnv)) {
    // F14: the database connection is encrypted and the server's certificate and name are checked.
    const caFile = required(env, 'APP_DB_CA_FILE');
    let ca: string;
    try {
      ca = readFileSync(caFile, 'utf8');
    } catch {
      throw new ConfigError(`APP_DB_CA_FILE cannot be read: ${caFile}`);
    }
    if (!ca.includes('-----BEGIN CERTIFICATE-----')) throw new ConfigError('APP_DB_CA_FILE holds no certificates');
    config.db.ssl = { ca, rejectUnauthorized: true };
    // F21: only the load balancer's own address ranges are trusted for forwarded headers.
    const proxies = required(env, 'TRUSTED_PROXIES').split(',').map((s) => s.trim()).filter(Boolean);
    if (proxies.length === 0 || !proxies.every(privateRange)) {
      throw new ConfigError('TRUSTED_PROXIES must list the load balancer subnets as private address ranges, such as 10.20.0.0/24');
    }
    config.trustedProxies = proxies;
  }
  if (!Number.isInteger(config.port) || !Number.isInteger(config.db.port)) throw new ConfigError('Ports must be numbers');
  return config;
}
