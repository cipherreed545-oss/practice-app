// Sign-in: which tokens the API accepts and which it refuses.
import { generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, cognitoLikeApp, devApp, user } from './helpers.ts';

describe('Cognito-style tokens', () => {
  let t: Awaited<ReturnType<typeof cognitoLikeApp>>;
  beforeAll(async () => { t = await cognitoLikeApp(); });
  afterAll(() => t.close());

  const me = async (headers: Record<string, string> = {}) => t.app.inject({ method: 'GET', url: '/api/me', headers });

  it('accepts a valid access token and returns only that user\'s practice', async () => {
    const res = await me(bearer(await t.token()));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      userId: user('a_entry'),
      email: 'a.entry@example.test',
      practices: [{ id: DEV_PRACTICES.A, name: 'Practice A (dummy)', roles: ['data_entry'], registration: null }],
    });
  });

  it('refuses a request with no token', async () => {
    const res = await me();
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'Please sign in again.' });
  });

  it.each([
    ['not a bearer header', { authorization: 'Basic abc' }],
    ['a malformed token', { authorization: 'Bearer not.a.token' }],
  ])('refuses %s', async (_name, headers) => {
    expect((await me(headers)).statusCode).toBe(401);
  });

  it('refuses an expired token', async () => {
    const res = await me(bearer(await t.token({}, { expiresIn: Math.floor(Date.now() / 1000) - 60 })));
    expect(res.statusCode).toBe(401);
  });

  it('refuses a token from another issuer', async () => {
    const other = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_OTHERPOOL';
    expect((await me(bearer(await t.token({}, { issuer: other })))).statusCode).toBe(401);
  });

  it('refuses a token for another app (client id)', async () => {
    expect((await me(bearer(await t.token({ client_id: 'someone-else' })))).statusCode).toBe(401);
  });

  it('refuses an ID token in place of an access token', async () => {
    expect((await me(bearer(await t.token({ token_use: 'id' })))).statusCode).toBe(401);
  });

  it('refuses a token signed with a different key', async () => {
    const { privateKey } = await generateKeyPair('RS256');
    expect((await me(bearer(await t.token({}, { key: privateKey })))).statusCode).toBe(401);
  });

  it('refuses a token with an unsigned ("none") algorithm', async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${enc({ alg: 'none' })}.${enc({ sub: user('a_admin'), iss: 'x', token_use: 'access', exp: now + 600 })}.`;
    expect((await me(bearer(unsigned))).statusCode).toBe(401);
  });

  it('refuses a token without a user id, or with one that is not a uuid', async () => {
    expect((await me(bearer(await t.token({}, { sub: '' })))).statusCode).toBe(401);
    expect((await me(bearer(await t.token({}, { sub: "x'; drop table users; --" })))).statusCode).toBe(401);
  });

  it('refuses with 403 a valid token for someone not in our users table', async () => {
    const res = await me(bearer(await t.token({}, { sub: 'd1000000-0000-0000-0000-000000000001' })));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(/not set up/);
  });

  it('has no development login', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/dev/login', payload: { userId: user('a_admin') } });
    expect(res.statusCode).toBe(404);
  });

  it('answers the health check without a token', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ status: 'ok' });
  });
});

describe('development login', () => {
  let t: Awaited<ReturnType<typeof devApp>>;
  beforeAll(async () => { t = await devApp(); });
  afterAll(() => t.close());

  it('gives a token that works for the chosen dummy user', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(await t.login('b_pract')) });
    expect(res.statusCode).toBe(200);
    expect(res.json().practices).toEqual([{ id: DEV_PRACTICES.B, name: 'Practice B (dummy)', roles: ['practitioner'], registration: 'checked' }]);
  });

  it('shows no practices to a signed-in user without one', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(await t.login('nobody')) });
    expect(res.json().practices).toEqual([]);
  });

  it('refuses unexpected fields and ids that are not uuids', async () => {
    const extra = await t.app.inject({ method: 'POST', url: '/api/dev/login', payload: { userId: user('a_admin'), role: 'admin' } });
    expect(extra.statusCode).toBe(400);
    const bad = await t.app.inject({ method: 'POST', url: '/api/dev/login', payload: { userId: 'a_admin' } });
    expect(bad.statusCode).toBe(400);
  });

  it('answers 404 for unknown routes', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/nothing-here' })).statusCode).toBe(404);
  });
});
