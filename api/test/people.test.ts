// Managing people through the API, with the local stand-in for Cognito. Dummy people only.
// These tests work in practice B, so they never change practice A's staff list that other files check.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp, user } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;
let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
let n = 0;

function as(token: string) {
  const headers = bearer(token);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload?: object) => t.app.inject({ method: 'POST', url, headers, ...(payload ? { payload } : {}) }),
    patch: (url: string, payload: object) => t.app.inject({ method: 'PATCH', url, headers, payload }),
  };
}
const asKey = (key: string) => as(tokens.get(key)!);
const members = (org: string) => `/api/practices/${org}/members`;

async function invite(role = 'data_entry', name = 'Invited (dummy)') {
  n += 1;
  const email = `invited${n}.${Date.now()}@example.test`;
  const res = await asKey('b_admin').post(members(B), { email, displayName: name, roles: [role] });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { userId: string; email: string; roles: string[]; status: string };
}

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'b_admin', 'b_pract', 'b_entry']) tokens.set(k, await t.login(k));
});
afterAll(() => t.close());

describe('inviting', () => {
  it('creates the sign-in account and the membership; the new person can then sign in and work', async () => {
    const m = await invite('practitioner', 'Dr Invited (dummy)');
    expect(m).toMatchObject({ displayName: 'Dr Invited (dummy)', roles: ['practitioner'], status: 'active' });
    const accounts = (await t.app.inject({ method: 'GET', url: '/api/dev/accounts' })).json().accounts;
    expect(accounts).toContainEqual({ id: m.userId, label: `${m.email} (invited)` });
    const token = await t.loginAs(m.userId);
    expect((await as(token).get('/api/me')).json().practices).toEqual([{ id: B, name: 'Practice B (dummy)', roles: ['practitioner'], registration: null }]);
    expect((await as(token).get(`/api/practices/${B}/patients`)).statusCode).toBe(200);
    expect((await as(token).get(`/api/practices/${B}/staff`)).json().staff).toContainEqual({ userId: m.userId, displayName: 'Dr Invited (dummy)' });
  });

  it('lists the practice people with emails, for admins', async () => {
    const res = await asKey('b_admin').get(members(B));
    expect(res.statusCode).toBe(200);
    expect(res.json().members).toContainEqual(expect.objectContaining({ userId: user('b_pract'), email: 'b.practitioner@example.test', roles: ['practitioner'], status: 'active' }));
    expect(res.body).not.toContain('a.admin@example.test');
  });

  it.each([['b_pract'], ['b_entry']])('refuses %s', async (key) => {
    expect((await asKey(key).get(members(B))).statusCode).toBe(403);
    const res = await asKey(key).post(members(B), { email: 'x@example.test', displayName: 'X', roles: ['admin'] });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Only admins can manage the people of a practice.');
  });

  it('checks the details before creating any account', async () => {
    for (const body of [{ email: 'not-an-email', displayName: 'X', roles: ['admin'] }, { email: 'ok@example.test', displayName: '   ', roles: ['admin'] },
      { email: 'ok@example.test', displayName: 'X', roles: ['owner'] }, { email: 'ok@example.test', displayName: 'X', roles: ['admin'], orgId: A }]) {
      expect((await asKey('b_admin').post(members(B), body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    const accounts = (await t.app.inject({ method: 'GET', url: '/api/dev/accounts' })).json().accounts;
    expect(accounts.some((a: { label: string }) => a.label.startsWith('ok@'))).toBe(false);
  });

  it('refuses someone already in the practice', async () => {
    const m = await invite();
    const again = await asKey('b_admin').post(members(B), { email: m.email, displayName: 'Again', roles: ['admin'] });
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toMatch(/already in the practice/);
  });
});

describe('roles and removing', () => {
  it('changes a role and a display name', async () => {
    const m = await invite('data_entry');
    const res = await asKey('b_admin').patch(`${members(B)}/${m.userId}`, { roles: ['practitioner'], displayName: 'Renamed (dummy)' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ roles: ['practitioner'], displayName: 'Renamed (dummy)' });
  });

  it('keeps at least one admin', async () => {
    for (const res of [await asKey('b_admin').patch(`${members(B)}/${user('b_admin')}`, { roles: ['practitioner'] }),
      await asKey('b_admin').post(`${members(B)}/${user('b_admin')}/remove`)]) {
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('A practice must keep at least one admin');
    }
  });

  it("ends a removed person's access at once, with the token they already hold", async () => {
    const m = await invite('data_entry', 'Leaver (dummy)');
    const token = await t.loginAs(m.userId);
    expect((await as(token).get(`/api/practices/${B}/patients`)).statusCode).toBe(200);
    const res = await asKey('b_admin').post(`${members(B)}/${m.userId}/remove`);
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('removed');
    expect((await as(token).get(`/api/practices/${B}/patients`)).statusCode).toBe(404);
    expect((await as(token).get('/api/me')).json().practices).toEqual([]);
    // Their name stays for the history.
    expect((await asKey('b_pract').get(`/api/practices/${B}/staff`)).json().staff).toContainEqual({ userId: m.userId, displayName: 'Leaver (dummy)' });
  });

  it('can invite a removed person back', async () => {
    const m = await invite('data_entry');
    await asKey('b_admin').post(`${members(B)}/${m.userId}/remove`);
    const back = await asKey('b_admin').post(members(B), { email: m.email, displayName: 'Returner (dummy)', roles: ['practitioner'] });
    expect(back.statusCode).toBe(201);
    expect(back.json()).toMatchObject({ userId: m.userId, status: 'active', roles: ['practitioner'] });
  });

  it('has no delete route', async () => {
    const m = await invite();
    const res = await t.app.inject({ method: 'DELETE', url: `${members(B)}/${m.userId}`, headers: bearer(tokens.get('b_admin')!) });
    expect(res.statusCode).toBe(404);
  });
});

describe("practice A's admin cannot manage practice B", () => {
  it('gets Not found for every people action on B', async () => {
    const target = user('b_pract');
    const results = [
      await asKey('a_admin').get(members(B)),
      await asKey('a_admin').post(members(B), { email: 'sneak@example.test', displayName: 'Sneak', roles: ['admin'] }),
      await asKey('a_admin').patch(`${members(B)}/${target}`, { roles: ['admin'] }),
      await asKey('a_admin').post(`${members(B)}/${target}/remove`),
    ];
    for (const res of results) expect(res.statusCode).toBe(404);
    const after = (await asKey('b_admin').get(members(B))).json().members.find((m: { userId: string }) => m.userId === target);
    expect(after).toMatchObject({ roles: ['practitioner'], status: 'active' });
  });

  it("cannot reach B's people through A's address either", async () => {
    const res = await asKey('a_admin').patch(`${members(A)}/${user('b_pract')}`, { roles: ['admin'] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('This person is not in the practice');
  });
});
