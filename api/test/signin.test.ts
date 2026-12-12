// Security review F17: removing a person also turns off their sign-in account, unless they still work
// at another practice; re-inviting turns it back on. The sign-in service is the local stand-in, with
// its calls recorded (and made to fail when a test needs that). Dummy people and practices only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const B = DEV_PRACTICES.B;
// A practice of its own for these tests, so no other test file's counts change.
const X = 'f1700000-0000-0000-0000-00000000000f';
const X_ADMIN = 'f1700000-0000-0000-0000-0000000000a1';

const calls: string[] = [];
let failNextDisable = false;
let failNextEnable = false;
let t: Awaited<ReturnType<typeof devApp>>;
const admins: Record<string, string> = {};   // practice -> its admin's token
let n = 0;

const post = (org: string, path: string, payload?: object) =>
  t.app.inject({ method: 'POST', url: `/api/practices/${org}${path}`, headers: bearer(admins[org]!), ...(payload ? { payload } : {}) });
const remove = (org: string, userId: string) => post(org, `/members/${userId}/remove`);

async function invite(org: string, email?: string) {
  n += 1;
  const res = await post(org, '/members', { email: email ?? `f17.${n}.${Date.now()}@example.test`, displayName: `F17 person ${n} (dummy)`, roles: ['data_entry'] });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { userId: string; email: string };
}

beforeAll(async () => {
  // Practice X and its own dummy admin (set up directly, as an administrator would).
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c',
    `insert into organizations(id, name) values ('${X}', 'Practice X (dummy, sign-in tests)') on conflict do nothing;
     insert into users(id, email) values ('${X_ADMIN}', 'x.admin@example.test') on conflict do nothing;
     insert into memberships(user_id, org_id, roles) values ('${X_ADMIN}', '${X}', '{admin}') on conflict do nothing;`]);
  t = await devApp({
    idp: {
      disableUser: async (id) => {
        if (failNextDisable) { failNextDisable = false; throw new Error('sign-in service unreachable (test)'); }
        calls.push(`disable ${id}`);
      },
      enableUser: async (id) => {
        if (failNextEnable) { failNextEnable = false; throw new Error('sign-in service unreachable (test)'); }
        calls.push(`enable ${id}`);
      },
    },
  });
  admins[B] = await t.login('b_admin');
  admins[X] = await t.loginAs(X_ADMIN);
});
afterAll(() => t.close());

describe('sign-in accounts when people are removed', () => {
  it('turns off the account of someone removed from their only practice', async () => {
    const m = await invite(B);
    calls.length = 0;
    const res = await remove(B, m.userId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('removed');
    expect(calls).toEqual([`disable ${m.userId}`]);
  });

  it('keeps the account of someone still working at another practice, until they leave that too', async () => {
    const m = await invite(B);
    await invite(X, m.email);   // the same person, invited to practice X
    calls.length = 0;
    expect((await remove(B, m.userId)).statusCode).toBe(200);
    expect(calls).toEqual([]);
    expect((await remove(X, m.userId)).statusCode).toBe(200);
    expect(calls).toEqual([`disable ${m.userId}`]);
  });

  it('says so plainly when the sign-in service fails, and Remove again retries only that step', async () => {
    const m = await invite(B);
    calls.length = 0;
    failNextDisable = true;
    const first = await remove(B, m.userId);
    expect(first.statusCode).toBe(502);
    expect(first.json().error).toBe('Removed from the practice, but their sign-in account could not be turned off. Try removing them again.');
    const again = await remove(B, m.userId);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().status).toBe('removed');
    expect(calls).toEqual([`disable ${m.userId}`]);
  });

  it('turns the account back on when a removed person is invited again', async () => {
    const m = await invite(B);
    await remove(B, m.userId);
    calls.length = 0;
    const back = await post(B, '/members', { email: m.email, displayName: 'F17 returner (dummy)', roles: ['practitioner'] });
    expect(back.statusCode, back.body).toBe(201);
    expect(calls).toEqual([`enable ${m.userId}`]);
  });

  it('adds nobody when the account cannot be turned on, so inviting again simply retries', async () => {
    const m = await invite(B);
    await remove(B, m.userId);
    failNextEnable = true;
    const first = await post(B, '/members', { email: m.email, displayName: 'F17 retry (dummy)', roles: ['data_entry'] });
    expect(first.statusCode).toBe(502);
    expect(first.json().error).toBe('Their sign-in account could not be turned on, so they were not added. Try again.');
    const list = (await t.app.inject({ method: 'GET', url: `/api/practices/${B}/members`, headers: bearer(admins[B]!) })).json().members;
    expect(list.find((x: { userId: string }) => x.userId === m.userId).status).toBe('removed');
    const again = await post(B, '/members', { email: m.email, displayName: 'F17 retry (dummy)', roles: ['data_entry'] });
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().status).toBe('active');
  });

  it('only lets an admin of that practice remove, as before', async () => {
    const m = await invite(B);
    const res = await t.app.inject({ method: 'POST', url: `/api/practices/${B}/members/${m.userId}/remove`, headers: bearer(await t.login('b_pract')) });
    expect(res.statusCode).toBe(403);
  });
});

describe('the local stand-in for Cognito', () => {
  it('hides turned-off accounts from the dev sign-in and refuses them', async () => {
    const local = await devApp();   // the real stand-in, nothing replaced
    try {
      const adminToken = await local.login('b_admin');
      const res = await local.app.inject({ method: 'POST', url: `/api/practices/${B}/members`, headers: bearer(adminToken),
        payload: { email: `f17.local.${Date.now()}@example.test`, displayName: 'F17 local (dummy)', roles: ['data_entry'] } });
      const id = res.json().userId as string;
      const listed = async () => (await local.app.inject({ method: 'GET', url: '/api/dev/accounts' })).json().accounts.map((a: { id: string }) => a.id);
      expect(await listed()).toContain(id);
      await local.app.inject({ method: 'POST', url: `/api/practices/${B}/members/${id}/remove`, headers: bearer(adminToken) });
      expect(await listed()).not.toContain(id);
      const login = await local.app.inject({ method: 'POST', url: '/api/dev/login', payload: { userId: id } });
      expect(login.statusCode).toBe(403);
      expect(login.json().error).toBe('This account has been turned off.');
    } finally {
      await local.close();
    }
  });
});
