// Branches through the API, and the branch each visit records. Writes use practice B, so practice A
// stays as other tests expect. Dummy data only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;
const A_MAIN = 'a6000000-0000-0000-0000-000000000001';
const B_MAIN = 'b6000000-0000-0000-0000-000000000001';

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
function as(key: string) {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
    patch: (url: string, payload: object) => t.app.inject({ method: 'PATCH', url, headers, payload }),
    delete: (url: string) => t.app.inject({ method: 'DELETE', url, headers }),
  };
}
const branches = (org: string) => `/api/practices/${org}/branches`;
const newVisit = (over: Record<string, unknown> = {}) => ({
  visitDate: '2021-01-10', visitType: 'first_visit', entryMode: 'historical', schemaVersion: '2.0',
  data: { complaints: { items: [{ complaint: 'cough', duration: 'weeks_1_to_4', severity: 'mild', trend: 'new' }], notes: null } },
  ...over,
});
async function addBranch(name: string) {
  const res = await as('b_admin').post(branches(B), { name });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

let bPatient = '';
beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_entry', 'b_admin', 'b_pract', 'b_entry', 'nobody']) tokens.set(k, await t.login(k));
  const res = await as('b_entry').post(`/api/practices/${B}/patients`, { code: 'BR001' });
  expect(res.statusCode).toBe(201);
  bPatient = res.json().id;
});
afterAll(() => t.close());

describe('branches', () => {
  it('shows everyone in the practice its main branch first', async () => {
    const res = await as('a_entry').get(branches(A));
    expect(res.statusCode).toBe(200);
    expect(res.json().branches[0]).toMatchObject({ id: A_MAIN, name: 'Main branch', isMain: true, status: 'active' });
  });

  it('never shows another practice its branches', async () => {
    expect((await as('a_admin').get(branches(B))).statusCode).toBe(404);
    expect((await as('nobody').get(branches(A))).statusCode).toBe(404);
    expect((await as('a_admin').patch(`${branches(B)}/${B_MAIN}`, { name: 'Taken over' })).statusCode).toBe(404);
    expect((await as('a_admin').patch(`${branches(A)}/${B_MAIN}`, { name: 'Taken over' })).statusCode).toBe(404);
  });

  it('lets an admin add, rename, close and reopen a branch', async () => {
    const id = await addBranch('  Kothrud (dummy) ');
    const list = (await as('b_entry').get(branches(B))).json().branches;
    expect(list.find((b: { id: string }) => b.id === id)).toMatchObject({ name: 'Kothrud (dummy)', isMain: false, status: 'active' });
    expect((await as('b_admin').patch(`${branches(B)}/${id}`, { name: 'Kothrud West (dummy)' })).json().name).toBe('Kothrud West (dummy)');
    expect((await as('b_admin').patch(`${branches(B)}/${id}`, { status: 'closed' })).json().status).toBe('closed');
    expect((await as('b_admin').patch(`${branches(B)}/${id}`, { status: 'active' })).json().status).toBe('active');
    expect((await as('b_admin').delete(`${branches(B)}/${id}`)).statusCode).toBe(404);
  });

  it('refuses everyone else', async () => {
    for (const key of ['b_pract', 'b_entry']) {
      const res = await as(key).post(branches(B), { name: 'Sneaky (dummy)' });
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('Only admins can change the branches of a practice.');
      expect((await as(key).patch(`${branches(B)}/${B_MAIN}`, { name: 'Sneaky' })).statusCode).toBe(403);
    }
  });

  it('refuses an empty or repeated name, and closing the main branch', async () => {
    expect((await as('b_admin').post(branches(B), { name: '   ' })).statusCode).toBe(400);
    await addBranch('Baner (dummy)');
    expect((await as('b_admin').post(branches(B), { name: 'BANER (dummy)' })).statusCode).toBe(409);
    const res = await as('b_admin').patch(`${branches(B)}/${B_MAIN}`, { status: 'closed' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('The main branch cannot be closed');
    expect((await as('b_admin').patch(`${branches(B)}/${B_MAIN}`, { isMain: false })).statusCode).toBe(400);
  });
});

describe('the branch of a visit', () => {
  const visits = () => `/api/practices/${B}/patients/${bPatient}/visits`;

  it('is the main branch unless another is chosen', async () => {
    const res = await as('b_entry').post(visits(), newVisit());
    expect(res.statusCode).toBe(201);
    expect(res.json().visit.branchId).toBe(B_MAIN);
    const other = await addBranch('Aundh (dummy)');
    const res2 = await as('b_entry').post(visits(), newVisit({ visitDate: '2021-02-10', visitType: 'follow_up', branchId: other }));
    expect(res2.statusCode).toBe(201);
    expect(res2.json().visit.branchId).toBe(other);
    const timeline = (await as('b_entry').get(`/api/practices/${B}/patients/${bPatient}/timeline`)).json().visits;
    expect(timeline.map((v: { branchId: string }) => v.branchId)).toEqual([B_MAIN, other]);
  });

  it('must be an open branch of the same practice', async () => {
    const closed = await addBranch('Closed (dummy)');
    await as('b_admin').patch(`${branches(B)}/${closed}`, { status: 'closed' });
    const res = await as('b_entry').post(visits(), newVisit({ visitDate: '2021-03-10', visitType: 'follow_up', branchId: closed }));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Choose an open branch of this practice');
    const res2 = await as('b_entry').post(visits(), newVisit({ visitDate: '2021-03-10', visitType: 'follow_up', branchId: A_MAIN }));
    expect(res2.statusCode).toBe(400);
    expect(res2.json().error).toBe('Choose an open branch of this practice');
  });

  it('can be changed, and a verified visit then needs verifying again', async () => {
    const created = (await as('b_entry').post(visits(), newVisit({ visitDate: '2021-04-10', visitType: 'follow_up' }))).json().visit;
    const verified = await as('b_pract').patch(`/api/practices/${B}/visits/${created.id}`, { version: created.version, verify: true, sourceText: null });
    expect(verified.json().visit.status).toBe('verified');
    const other = await addBranch('Pimpri (dummy)');
    const moved = await as('b_pract').patch(`/api/practices/${B}/visits/${created.id}`, { version: verified.json().visit.version, branchId: other });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().visit).toMatchObject({ branchId: other, status: 'draft' });
    expect(moved.json().warnings).toContain('This visit went back to draft and needs verifying again.');
  });
});
