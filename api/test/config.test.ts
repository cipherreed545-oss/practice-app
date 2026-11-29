// The API must refuse to start with unsafe settings.
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';

const base = { APP_DB_HOST: '/tmp/x', APP_DB_NAME: 'practice_dev', APP_DB_USER: 'practice_app', S3_BUCKET: 'b' };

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
    const c = loadConfig({ ...base, APP_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'p', COGNITO_CLIENT_ID: 'c' });
    expect(c.cognito).toEqual({ region: 'ap-south-1', userPoolId: 'p', clientId: 'c' });
  });

  it('only connects as the restricted application role', () => {
    expect(() => loadConfig({ ...base, APP_DB_USER: 'postgres', APP_ENV: 'local', AUTH_MODE: 'dev' })).toThrow(/practice_app/);
  });

  it('needs a storage bucket, and allows another storage address only locally', () => {
    const { S3_BUCKET: _, ...noBucket } = base;
    expect(() => loadConfig({ ...noBucket, APP_ENV: 'local', AUTH_MODE: 'dev' })).toThrow(/S3_BUCKET/);
    expect(loadConfig({ ...base, APP_ENV: 'local', AUTH_MODE: 'dev', S3_ENDPOINT: 'http://127.0.0.1:18333' }).storage.endpoint).toBe('http://127.0.0.1:18333');
    expect(() => loadConfig({ ...base, APP_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'p', COGNITO_CLIENT_ID: 'c', S3_ENDPOINT: 'http://evil.example' }))
      .toThrow(/S3_ENDPOINT is only allowed/);
    expect(loadConfig({ ...base, APP_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'p', COGNITO_CLIENT_ID: 'c' }).storage)
      .toEqual({ bucket: 'b', region: 'ap-south-1', endpoint: undefined });
  });
});
