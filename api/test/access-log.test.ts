// Every read of a record is logged, and admins can see the log of their own practice only.
// Each test uses its own patient and filters the log by it. Dummy data only.
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp, user } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;
const B_P001 = 'b2000000-0000-0000-0000-000000000001';
let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
let n = 0;

function as(key: string) {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
    put: (url: string, payload: object) => t.app.inject({ method: 'PUT', url, headers, payload }),
    upload: (url: string, body: Buffer) => t.app.inject({ method: 'POST', url, headers: { ...headers, 'content-type': 'image/png' }, payload: body }),
  };
}
async function newPatient() {
  n += 1;
  return (await as('a_entry').post(`/api/practices/${A}/patients`, { code: `L${String(n).padStart(3, '0')}` })).json().id as string;
}
async function logFor(patientId: string, key = 'a_admin') {
  const res = await as(key).get(`/api/practices/${A}/access-log?patientId=${patientId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().entries as { kind: string; userId: string; patientId: string; patientCode: string; objectId: string | null; resultCount: number | null }[];
}

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_admin']) tokens.set(k, await t.login(k));
});
afterAll(() => t.close());

describe('every read is logged', () => {
  it('records each kind of view, by whom, of which patient and record', async () => {
    const pid = await newPatient();
    const base = `/api/practices/${A}/patients/${pid}`;
    const png = await sharp({ create: { width: 20, height: 30, channels: 3, background: '#abc' } }).png().toBuffer();
    const scan = (await as('a_entry').upload(`${base}/scans?pageNumber=1`, png)).json();
    const visit = (await as('a_entry').post(`${base}/visits`, { visitDate: '2021-03-03', visitType: 'first_visit', entryMode: 'historical', schemaVersion: '2.0', data: {} })).json().visit;
    await as('a_pract').put(`${base}/identity`, { fullName: 'Dummy Logged Person' });

    for (const url of [base, `${base}/timeline`, `${base}/consents`, `${base}/scans`, `${base}/identity`,
      `/api/practices/${A}/visits/${visit.id}`, `/api/practices/${A}/scans/${scan.id}/image`]) {
      expect((await as('a_pract').get(url)).statusCode, url).toBe(200);
    }
    const entries = (await logFor(pid)).filter((e) => e.userId === user('a_pract'));
    expect(entries.map((e) => e.kind).sort()).toEqual(['consents', 'identity', 'patient', 'scan_image', 'scans', 'timeline', 'visit']);
    expect(entries.find((e) => e.kind === 'visit')?.objectId).toBe(visit.id);
    expect(entries.find((e) => e.kind === 'scan_image')?.objectId).toBe(scan.id);
    expect(entries.every((e) => e.patientCode?.startsWith('L'))).toBe(true);
    // Saving is not a view (changes are in the audit log), so the save above added no "identity" view.
    expect(entries.filter((e) => e.kind === 'identity')).toHaveLength(1);
  });

  it('records searches by name without the search words', async () => {
    const before = (await as('a_admin').get(`/api/practices/${A}/access-log?userId=${user('a_pract')}&limit=1`)).json().entries[0]?.id ?? 0;
    await as('a_pract').get(`/api/practices/${A}/identity-search?name=${encodeURIComponent('Dummy Person')}`);
    const res = await as('a_admin').get(`/api/practices/${A}/access-log?userId=${user('a_pract')}&limit=5`);
    const search = res.json().entries.find((e: { kind: string; id: number }) => e.kind === 'identity_search' && e.id > before);
    expect(search).toMatchObject({ kind: 'identity_search', patientId: null, resultCount: expect.any(Number) });
    expect(res.body).not.toContain('Dummy Person');
  });

  it('records the review queue, the member list and the log itself', async () => {
    await as('a_pract').get(`/api/practices/${A}/review-queue`);
    await as('a_admin').get(`/api/practices/${A}/members`);
    await as('a_admin').get(`/api/practices/${A}/access-log?limit=1`);
    const kinds = async (key: string) => (await as('a_admin').get(`/api/practices/${A}/access-log?userId=${user(key)}&limit=20`)).json().entries.map((e: { kind: string }) => e.kind);
    expect(await kinds('a_pract')).toContain('review_queue');
    const admin = await kinds('a_admin');
    expect(admin).toContain('members');
    expect(admin).toContain('access_log');
  });

  it('does not record reads that were refused', async () => {
    const pid = await newPatient();
    expect((await as('a_entry').get(`/api/practices/${A}/patients/${pid}/identity`)).statusCode).toBe(403);
    expect((await logFor(pid)).filter((e) => e.kind === 'identity')).toEqual([]);
  });
});

describe('who can read the log', () => {
  it('is admins of the practice only', async () => {
    for (const key of ['a_pract', 'a_entry']) {
      const res = await as(key).get(`/api/practices/${A}/access-log`);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('Only admins can see the access log.');
    }
  });

  it("is never practice A's admin for practice B, nor B for A", async () => {
    await as('b_admin').get(`/api/practices/${B}/patients/${B_P001}`);
    expect((await as('a_admin').get(`/api/practices/${B}/access-log`)).statusCode).toBe(404);
    const bLog = (await as('b_admin').get(`/api/practices/${B}/access-log?limit=500`)).json().entries;
    expect(bLog.length).toBeGreaterThan(0);
    expect(bLog.every((e: { userId: string }) => !e.userId.startsWith('a1'))).toBe(true);
    // A's attempt on B's patient is refused, and leaves nothing in B's log.
    expect((await as('a_pract').get(`/api/practices/${A}/patients/${B_P001}`)).statusCode).toBe(404);
    const after = (await as('b_admin').get(`/api/practices/${B}/access-log?patientId=${B_P001}&limit=500`)).json().entries;
    expect(after.some((e: { userId: string }) => e.userId === user('a_pract'))).toBe(false);
  });

  it('pages from newest to oldest', async () => {
    const first = (await as('a_admin').get(`/api/practices/${A}/access-log?limit=2`)).json();
    expect(first.entries).toHaveLength(2);
    expect(first.entries[0].id).toBeGreaterThan(first.entries[1].id);
    const next = (await as('a_admin').get(`/api/practices/${A}/access-log?limit=2&before=${first.nextBefore}`)).json();
    expect(next.entries[0].id).toBeLessThan(first.entries[1].id);
  });
});
