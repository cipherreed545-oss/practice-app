// The API must refuse to start with unsafe settings.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';

const base = { APP_DB_HOST: '/tmp/x', APP_DB_NAME: 'practice_dev', APP_DB_USER: 'practice_app', S3_BUCKET: 'b' };

// A stand-in certificate file (its content is never used to connect in these tests).
const dir = mkdtempSync(join(tmpdir(), 'practice-config-'));
const CA = join(dir, 'ca.pem');
writeFileSync(CA, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
const NOT_CA = join(dir, 'not-ca.txt');
writeFileSync(NOT_CA, 'hello');
/** What every deployed (staging or production) API needs besides the basics. */
const deployed = { APP_DB_CA_FILE: CA, TRUSTED_PROXIES: '10.20.0.0/24,10.20.1.0/24' };
const cognito = { AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'p', COGNITO_CLIENT_ID: 'c' };

describe('settings', () => {
  it.each(['staging', 'production'])('refuses the development login when APP_ENV is %s', (APP_ENV) => {
    expect(() => loadConfig({ ...base, APP_ENV, AUTH_MODE: 'dev' })).toThrow(ConfigError);
  });

  it('refuses the development login when NODE_ENV is production', () => {
    expect(() => loadConfig({ ...base, APP_ENV: 'local', AUTH_MODE: 'dev', NODE_ENV: 'production' })).toThrow(ConfigError);
  });

  it('allows the development login locally', () => {
    expect(loadConfig({ ...base, APP_ENV: 'local', AUTH_MODE: 'dev' }).authMode).toBe('dev');
  });

  it('has no default sign-in mode', () => {
    expect(() => loadConfig({ ...base, APP_ENV: 'local' })).toThrow(/AUTH_MODE/);
  });

  it('needs the Cognito pool and app ids in Cognito mode', () => {
    expect(() => loadConfig({ ...base, APP_ENV: 'production', AUTH_MODE: 'cognito' })).toThrow(/COGNITO_USER_POOL_ID/);
    const c = loadConfig({ ...base, ...deployed, APP_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'p', COGNITO_CLIENT_ID: 'c' });
    expect(c.cognito).toEqual({ region: 'ap-south-1', userPoolId: 'p', clientId: 'c' });
  });

  it('only connects as the restricted application role', () => {
    expect(() => loadConfig({ ...base, APP_DB_USER: 'postgres', APP_ENV: 'local', AUTH_MODE: 'dev' })).toThrow(/practice_app/);
  });

  it('needs a storage bucket, and allows another storage address only locally', () => {
    const { S3_BUCKET: _, ...noBucket } = base;
    expect(() => loadConfig({ ...noBucket, APP_ENV: 'local', AUTH_MODE: 'dev' })).toThrow(/S3_BUCKET/);
    expect(loadConfig({ ...base, APP_ENV: 'local', AUTH_MODE: 'dev', S3_ENDPOINT: 'http://127.0.0.1:18333' }).storage.endpoint).toBe('http://127.0.0.1:18333');
    expect(() => loadConfig({ ...base, ...deployed, APP_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'p', COGNITO_CLIENT_ID: 'c', S3_ENDPOINT: 'http://evil.example' }))
      .toThrow(/S3_ENDPOINT is only allowed/);
    expect(loadConfig({ ...base, ...deployed, APP_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'p', COGNITO_CLIENT_ID: 'c' }).storage)
      .toEqual({ bucket: 'b', region: 'ap-south-1', endpoint: undefined });
  });

  // Security review F19: the container image (NODE_ENV=production) only runs as staging or production.
  it.each(['local', 'test'])('refuses to run a deployed build as %s', (APP_ENV) => {
    expect(() => loadConfig({ ...base, ...deployed, ...cognito, APP_ENV, NODE_ENV: 'production' })).toThrow(/This build is for AWS/);
  });

  it('runs a deployed build as staging or production', () => {
    for (const APP_ENV of ['staging', 'production']) {
      expect(loadConfig({ ...base, ...deployed, ...cognito, APP_ENV, NODE_ENV: 'production' }).appEnv).toBe(APP_ENV);
    }
  });

  // Security review F14: an encrypted database connection that checks the certificate and server name.
  it('needs a readable certificate file when deployed, and checks the database server with it', () => {
    const { APP_DB_CA_FILE: _, ...noCa } = deployed;
    expect(() => loadConfig({ ...base, ...noCa, ...cognito, APP_ENV: 'staging' })).toThrow(/APP_DB_CA_FILE must be set/);
    expect(() => loadConfig({ ...base, ...deployed, ...cognito, APP_ENV: 'staging', APP_DB_CA_FILE: join(dir, 'missing.pem') })).toThrow(/cannot be read/);
    expect(() => loadConfig({ ...base, ...deployed, ...cognito, APP_ENV: 'staging', APP_DB_CA_FILE: NOT_CA })).toThrow(/no certificates/);
    const ssl = loadConfig({ ...base, ...deployed, ...cognito, APP_ENV: 'staging' }).db.ssl;
    expect(ssl?.rejectUnauthorized).toBe(true);
    expect(ssl?.ca).toContain('BEGIN CERTIFICATE');
  });

  it('keeps the local database connection as it is', () => {
    expect(loadConfig({ ...base, APP_ENV: 'local', AUTH_MODE: 'dev' }).db.ssl).toBeUndefined();
  });

  // Security review F21: forwarded headers are trusted from the load balancer's subnets only.
  it('needs the load balancer subnets when deployed, as private address ranges', () => {
    const { TRUSTED_PROXIES: _, ...noProxies } = deployed;
    expect(() => loadConfig({ ...base, ...noProxies, ...cognito, APP_ENV: 'production' })).toThrow(/TRUSTED_PROXIES must be set/);
    for (const bad of ['0.0.0.0/0', '10.20.0.0', '8.8.8.0/24', '10.20.0.0/24,1.2.3.4/32', 'loopback', '10.0.0.0/4', '999.1.1.1/24']) {
      expect(() => loadConfig({ ...base, ...deployed, ...cognito, APP_ENV: 'production', TRUSTED_PROXIES: bad }), bad).toThrow(/TRUSTED_PROXIES must list/);
    }
    expect(loadConfig({ ...base, ...deployed, ...cognito, APP_ENV: 'production', TRUSTED_PROXIES: ' 10.20.0.0/24 , 172.16.5.0/24,192.168.1.0/24' }).trustedProxies)
      .toEqual(['10.20.0.0/24', '172.16.5.0/24', '192.168.1.0/24']);
    expect(loadConfig({ ...base, APP_ENV: 'local', AUTH_MODE: 'dev' }).trustedProxies).toBeUndefined();
  });
});
