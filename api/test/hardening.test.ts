// Protective headers, the per-person request limit, and the multi-factor sign-in check.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { createRateLimiter } from '../src/hardening.ts';
import { MfaNotRequired, assertMfaRequired } from '../src/idp.ts';
import { bearer, devApp } from './helpers.ts';

const A = DEV_PRACTICES.A;
let t: Awaited<ReturnType<typeof devApp>>;
let token = '';
beforeAll(async () => {
  t = await devApp();
  token = await t.login('a_pract');
});
afterAll(() => t.close());

describe('protective headers', () => {
  it.each([
    ['a reply with patient data', `/api/practices/${A}/patients`, true],
    ['a refusal', `/api/practices/${A}/patients`, false],
    ['an unknown address', '/api/nothing-here', false],
    ['the health check', '/api/health', false],
  ])('are on %s', async (_name, url, signedIn) => {
    const res = await t.app.inject({ method: 'GET', url, headers: signedIn ? bearer(token) : {} });
    expect(res.headers['cache-control']).toBe('no-store, private');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['strict-transport-security']).toBeUndefined();   // local and test have no HTTPS
  });
});

describe('request limit per person', () => {
  it('refuses requests over the limit until the minute is up, for that person only', () => {
    let clock = 0;
    const check = createRateLimiter({ max: 3, windowMs: 60_000, now: () => clock });
    for (let i = 0; i < 3; i++) check('person-1');
    expect(() => check('person-1')).toThrow('Too many requests. Wait a minute and try again.');
    check('person-2');   // someone else is not affected
    clock = 60_000;
    check('person-1');   // a new minute
  });

  it('answers 429 with a plain message through the API', async () => {
    const limited = await devApp({ rateLimit: { max: 2, windowMs: 60_000 } });
    try {
      const tok = await limited.login('a_entry');
      const get = () => limited.app.inject({ method: 'GET', url: '/api/me', headers: bearer(tok) });
      expect((await get()).statusCode).toBe(200);
      expect((await get()).statusCode).toBe(200);
      const third = await get();
      expect(third.statusCode).toBe(429);
      expect(third.json()).toEqual({ error: 'Too many requests. Wait a minute and try again.' });
      const other = await limited.login('a_pract');
      expect((await limited.app.inject({ method: 'GET', url: '/api/me', headers: bearer(other) })).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });
});

describe('multi-factor sign-in', () => {
  const cognito = { region: 'ap-south-1', userPoolId: 'ap-south-1_TEST', clientId: 'c' };

  it('lets the API start only when Cognito requires a second factor for everyone', async () => {
    await expect(assertMfaRequired(cognito, async () => ({ MfaConfiguration: 'ON' }))).resolves.toBeUndefined();
    for (const setting of ['OFF', 'OPTIONAL', undefined]) {
      await expect(assertMfaRequired(cognito, async () => ({ MfaConfiguration: setting }))).rejects.toBeInstanceOf(MfaNotRequired);
    }
  });
});
