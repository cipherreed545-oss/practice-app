// The medicine list and consent notices through the API. Dummy medicine names only.
// Uses practice B for writes, so practice A's list stays as other tests expect.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;
const B_P001 = 'b2000000-0000-0000-0000-000000000001';
let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
function as(key: string) {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
    patch: (url: string, payload: object) => t.app.inject({ method: 'PATCH', url, headers, payload }),
  };
}
const list = (org: string, retired = false) => `/api/practices/${org}/formulary${retired ? '?includeRetired=true' : ''}`;
const names = async (key: string, org: string, retired = false) =>
  ((await as(key).get(list(org, retired))).json().medicines as { name: string; active: boolean }[]);

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'b_admin', 'b_pract', 'b_entry']) tokens.set(k, await t.login(k));
});
afterAll(() => t.close());

describe('medicine list', () => {
  it('adds pasted names, tidying spaces and skipping repeats', async () => {
    const res = await as('b_pract').post(list(B), { names: ['  Dummy   Churna  One ', 'Dummy Vati Two', '', 'Dummy Churna One', 'Dummy Vati Two'] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ added: ['Dummy Churna One', 'Dummy Vati Two'], skipped: ['Dummy Churna One', 'Dummy Vati Two'] });
    expect((await names('b_entry', B)).map((m) => m.name)).toEqual(expect.arrayContaining(['Dummy Churna One', 'Dummy Vati Two']));
  });

  it('lets admins manage it too, but not data entry', async () => {
    expect((await as('b_admin').post(list(B), { names: ['Dummy Taila Three'] })).statusCode).toBe(200);
    const res = await as('b_entry').post(list(B), { names: ['Dummy Ghrita'] });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Only admins and practitioners can change the medicine list.');
    expect((await as('b_entry').patch(list(B), { name: 'Dummy Taila Three', active: false })).statusCode).toBe(403);
  });

  it('renames, retires and restores, never deletes', async () => {
    await as('b_pract').post(list(B), { names: ['Dummy Kashaya Four'] });
    const renamed = await as('b_pract').patch(list(B), { name: 'Dummy Kashaya Four', newName: 'Dummy Kashaya 4' });
    expect(renamed.json()).toMatchObject({ name: 'Dummy Kashaya 4', active: true });
    expect((await as('b_pract').patch(list(B), { name: 'Dummy Kashaya 4', active: false })).json().active).toBe(false);
    expect((await names('b_pract', B)).some((m) => m.name === 'Dummy Kashaya 4')).toBe(false);
    expect((await names('b_pract', B, true)).find((m) => m.name === 'Dummy Kashaya 4')?.active).toBe(false);
    expect((await as('b_admin').patch(list(B), { name: 'Dummy Kashaya 4', active: true })).json().active).toBe(true);
    const del = await t.app.inject({ method: 'DELETE', url: list(B), headers: bearer(tokens.get('b_admin')!) });
    expect(del.statusCode).toBe(404);
  });

  it('refuses a rename onto an existing name, and unknown medicines', async () => {
    await as('b_pract').post(list(B), { names: ['Dummy Bhasma Five', 'Dummy Bhasma Six'] });
    expect((await as('b_pract').patch(list(B), { name: 'Dummy Bhasma Five', newName: 'Dummy Bhasma Six' })).statusCode).toBe(409);
    expect((await as('b_pract').patch(list(B), { name: 'Not on the list', active: false })).statusCode).toBe(404);
    expect((await as('b_pract').post(list(B), { names: ['  ', '\n'] })).statusCode).toBe(400);
    expect((await as('b_pract').post(list(B), { names: ['x'.repeat(121)] })).statusCode).toBe(400);
  });

  it("practice A cannot see or change practice B's list, through either address", async () => {
    await as('b_pract').post(list(B), { names: ['Dummy B Only Seven'] });
    expect((await as('a_pract').get(list(B))).statusCode).toBe(404);
    expect((await as('a_pract').post(list(B), { names: ['Sneaked In'] })).statusCode).toBe(404);
    expect((await as('a_pract').patch(list(B), { name: 'Dummy B Only Seven', active: false })).statusCode).toBe(404);
    expect((await names('a_pract', A)).some((m) => m.name === 'Dummy B Only Seven')).toBe(false);
    expect((await as('a_pract').patch(list(A), { name: 'Dummy B Only Seven', active: false })).statusCode).toBe(404);
    expect((await names('b_pract', B)).find((m) => m.name === 'Dummy B Only Seven')?.active).toBe(true);
    expect((await names('b_pract', B)).some((m) => m.name === 'Sneaked In')).toBe(false);
  });
});

describe('consent notices', () => {
  const consents = `/api/practices/${B}/patients/${B_P001}/consents`;
  const consent = { purpose: 'care_record', status: 'given', givenBy: 'parent_or_guardian' };

  it('records consent only under a current notice version', async () => {
    expect((await as('b_pract').post(consents, { ...consent, noticeVersion: 'draft-2026-11' })).json()).toMatchObject({ noticeVersion: 'draft-2026-11', givenBy: 'parent_or_guardian' });
    const res = await as('b_pract').post(consents, { ...consent, noticeVersion: 'made-up' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Choose a current consent notice (draft-2026-11).');
  });
});
