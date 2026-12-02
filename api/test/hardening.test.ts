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

describe('image processing', () => {
  it('runs at most two at once; the rest wait their turn and all finish', async () => {
    const { createSlots } = await import('../src/images.ts');
    const run = createSlots(2);
    let now = 0;
    let most = 0;
    const work = (ms: number) => run(async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, ms));
      now -= 1;
      return ms;
    });
    const results = await Promise.all([30, 10, 20, 5, 15].map(work));
    expect(results).toEqual([30, 10, 20, 5, 15]);
    expect(most).toBe(2);
  });

  it('keeps to the limit when jobs queue up and new ones arrive as others finish', async () => {
    const { createSlots } = await import('../src/images.ts');
    const run = createSlots(1);
    let now = 0;
    let most = 0;
    const job = () => run(async () => { now += 1; most = Math.max(most, now); await Promise.resolve(); now -= 1; });
    const first = job();
    const waiting = job();                      // queued behind the first
    await first;
    const newcomer = job();                     // arrives exactly as the first finishes
    await Promise.all([waiting, newcomer]);
    expect(most).toBe(1);
  });

  it('frees the slot when the work fails', async () => {
    const { createSlots } = await import('../src/images.ts');
    const run = createSlots(1);
    await expect(run(async () => { throw new Error('bad image'); })).rejects.toThrow('bad image');
    await expect(run(async () => 'next')).resolves.toBe('next');
  });
});

// Security review F21: behind the AWS load balancer, the client's address and HTTPS come from the
// headers the load balancer adds; the same headers from anyone else are ignored.
describe('forwarded headers', () => {
  async function seen(trustedProxies: string[] | undefined, remoteAddress: string) {
    const t = await devApp({ trustedProxies });
    t.app.get('/test/seen', { config: { public: true } }, async (req) => ({ ip: req.ip, protocol: req.protocol }));
    try {
      const res = await t.app.inject({
        method: 'GET', url: '/test/seen', remoteAddress,
        headers: { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' },
      });
      return res.json() as { ip: string; protocol: string };
    } finally {
      await t.close();
    }
  }

  it('are used when they come from the load balancer subnets', async () => {
    expect(await seen(['10.20.0.0/24', '10.20.1.0/24'], '10.20.1.15')).toEqual({ ip: '203.0.113.7', protocol: 'https' });
  });

  it('are ignored from anywhere else', async () => {
    expect(await seen(['10.20.0.0/24', '10.20.1.0/24'], '10.20.10.4')).toEqual({ ip: '10.20.10.4', protocol: 'http' });
  });

  it('are ignored when no proxy is trusted (local development)', async () => {
    expect(await seen(undefined, '127.0.0.1')).toEqual({ ip: '127.0.0.1', protocol: 'http' });
  });
});
