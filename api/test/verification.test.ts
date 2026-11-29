// Phase 3 through the API: review queue, verify, send back with a note, staff names.
// Practice A can never verify, send back, or see the queue or staff of practice B. Dummy data only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp, user } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;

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
const queue = (org: string) => `/api/practices/${org}/review-queue`;
const visitUrl = (org: string, id: string) => `/api/practices/${org}/visits/${id}`;
const verifyUrl = (org: string, id: string) => `${visitUrl(org, id)}/verify`;
const sendBackUrl = (org: string, id: string) => `${visitUrl(org, id)}/send-back`;

let aPatient = '';
let bPatient = '';
async function addPatient(key: string, org: string, code: string) {
  const res = await as(key).post(`/api/practices/${org}/patients`, { code });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}
let dateCounter = 0;
async function draft(key = 'a_entry', org: string = A, patient = aPatient) {
  dateCounter += 1;
  const visitDate = `2022-01-${String(dateCounter).padStart(2, '0')}`;
  const res = await as(key).post(`/api/practices/${org}/patients/${patient}/visits`, {
    visitDate, visitType: 'follow_up', entryMode: 'historical', schemaVersion: '2.0',
    data: { complaints: { items: [{ complaint: 'cough' }] } },
  });
  expect(res.statusCode).toBe(201);
  return res.json().visit as { id: string; version: string };
}

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_admin', 'b_pract', 'b_entry', 'nobody']) tokens.set(k, await t.login(k));
  aPatient = await addPatient('a_entry', A, 'R001');
  bPatient = await addPatient('b_entry', B, 'R001');
});
afterAll(() => t.close());

describe('verifying', () => {
  it('lets a practitioner verify, recording who and when in the visit and its history', async () => {
    const v = await draft();
    const res = await as('a_pract').post(verifyUrl(A, v.id), { version: v.version });
    expect(res.statusCode).toBe(200);
    const after = res.json();
    expect(after).toMatchObject({ status: 'verified', verifiedBy: user('a_pract') });
    expect(after.verifiedAt).toEqual(expect.any(String));
    expect(after.reviews).toEqual([expect.objectContaining({ action: 'verified', byUser: user('a_pract'), note: null })]);
  });

  it.each([['a_entry'], ['a_admin']])('refuses %s', async (key) => {
    const v = await draft();
    const res = await as(key).post(verifyUrl(A, v.id), { version: v.version });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Only a practitioner can verify a visit.');
    expect((await as('a_pract').get(visitUrl(A, v.id))).json().status).toBe('draft');
  });

  it('refuses to verify content the practitioner has not seen', async () => {
    const v = await draft();
    const edited = await as('a_entry').patch(visitUrl(A, v.id), { version: v.version, sourceText: 'changed' });
    expect(edited.statusCode).toBe(200);
    const res = await as('a_pract').post(verifyUrl(A, v.id), { version: v.version });   // the old version
    expect(res.statusCode).toBe(409);
    expect((await as('a_pract').get(visitUrl(A, v.id))).json().status).toBe('draft');
  });

  it('refuses to verify twice', async () => {
    const v = await draft();
    const first = (await as('a_pract').post(verifyUrl(A, v.id), { version: v.version })).json();
    const again = await as('a_pract').post(verifyUrl(A, v.id), { version: first.version });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('This visit is already verified.');
  });

  it('sends an edited verified visit back to draft, with a warning', async () => {
    const v = await draft();
    const ver = (await as('a_pract').post(verifyUrl(A, v.id), { version: v.version })).json();
    const res = await as('a_admin').patch(visitUrl(A, v.id), { version: ver.version, sourceText: 'corrected' });
    expect(res.statusCode).toBe(200);
    expect(res.json().visit).toMatchObject({ status: 'draft', verifiedBy: null, verifiedAt: null });
    expect(res.json().warnings[0]).toBe('This visit went back to draft and needs verifying again.');
    expect(res.json().visit.reviews.map((r: { action: string }) => r.action)).toEqual(['verified', 'reopened']);
  });

  it('lets a practitioner save changes and verify in one step', async () => {
    const v = await draft();
    const res = await as('a_pract').patch(visitUrl(A, v.id), { version: v.version, sourceText: 'checked', verify: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().visit).toMatchObject({ status: 'verified', sourceText: 'checked', verifiedBy: user('a_pract') });
    expect(res.json().warnings).not.toContain('This visit went back to draft and needs verifying again.');
  });

  it('does not let data entry or an admin save and verify', async () => {
    const v = await draft();
    for (const key of ['a_entry', 'a_admin']) {
      expect((await as(key).patch(visitUrl(A, v.id), { version: v.version, sourceText: 'x', verify: true })).statusCode).toBe(403);
    }
    expect((await as('a_pract').get(visitUrl(A, v.id))).json()).toMatchObject({ status: 'draft', sourceText: null });
  });
});

describe('sending back with a note', () => {
  it('keeps the visit a draft, records the note, and shows it on the timeline', async () => {
    const v = await draft();
    const res = await as('a_pract').post(sendBackUrl(A, v.id), { version: v.version, note: '  Dose unclear, check page 7 ' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('draft');
    expect(res.json().reviews).toEqual([expect.objectContaining({ action: 'sent_back', note: 'Dose unclear, check page 7', byUser: user('a_pract') })]);

    const tl = (await as('a_entry').get(`/api/practices/${A}/patients/${aPatient}/timeline`)).json();
    const entry = tl.visits.find((x: { id: string }) => x.id === v.id);
    expect(entry.sentBack).toMatchObject({ note: 'Dose unclear, check page 7', byUser: user('a_pract'), changedSince: false });

    // Once the operator fixes it, the note shows it was changed since.
    await as('a_entry').patch(visitUrl(A, v.id), { version: v.version, sourceText: 'fixed' });
    const tl2 = (await as('a_entry').get(`/api/practices/${A}/patients/${aPatient}/timeline`)).json();
    expect(tl2.visits.find((x: { id: string }) => x.id === v.id).sentBack.changedSince).toBe(true);
  });

  it.each([['a_entry'], ['a_admin']])('refuses %s', async (key) => {
    const v = await draft();
    const res = await as(key).post(sendBackUrl(A, v.id), { version: v.version, note: 'x' });
    expect(res.statusCode).toBe(403);
  });

  it('needs a note, and a draft', async () => {
    const v = await draft();
    expect((await as('a_pract').post(sendBackUrl(A, v.id), { version: v.version, note: '   ' })).statusCode).toBe(400);
    expect((await as('a_pract').post(sendBackUrl(A, v.id), { version: v.version })).statusCode).toBe(400);
    const ver = (await as('a_pract').post(verifyUrl(A, v.id), { version: v.version })).json();
    const res = await as('a_pract').post(sendBackUrl(A, v.id), { version: ver.version, note: 'x' });
    expect(res.statusCode).toBe(409);
  });
});

describe('review queue', () => {
  it('lists the practice drafts by patient, oldest first, with send-back notes', async () => {
    const p = await addPatient('a_entry', A, 'R002');
    const later = await as('a_entry').post(`/api/practices/${A}/patients/${p}/visits`,
      { visitDate: '2021-06-01', visitType: 'follow_up', entryMode: 'historical', schemaVersion: '2.0', data: {} });
    const earlier = await as('a_entry').post(`/api/practices/${A}/patients/${p}/visits`,
      { visitDate: '2021-01-01', visitType: 'first_visit', entryMode: 'historical', schemaVersion: '2.0', data: {} });
    const e = earlier.json().visit;
    await as('a_pract').post(sendBackUrl(A, e.id), { version: e.version, note: 'Check the year' });

    const q = (await as('a_pract').get(`${queue(A)}?limit=200`)).json();
    const mine = q.visits.filter((x: { patientId: string }) => x.patientId === p);
    expect(mine.map((x: { visitDate: string }) => x.visitDate)).toEqual(['2021-01-01', '2021-06-01']);
    expect(mine[0]).toMatchObject({ patientCode: 'R002', enteredBy: user('a_entry'), sentBack: expect.objectContaining({ note: 'Check the year' }) });
    expect(mine[1].sentBack).toBeNull();
    expect(q.waiting).toBeGreaterThanOrEqual(2);
    expect(mine.map((x: { id: string }) => x.id)).toEqual([e.id, later.json().visit.id]);
  });

  it('holds only drafts', async () => {
    const v = await draft();
    await as('a_pract').post(verifyUrl(A, v.id), { version: v.version });
    const q = (await as('a_pract').get(`${queue(A)}?limit=200`)).json();
    expect(q.visits.map((x: { id: string }) => x.id)).not.toContain(v.id);
  });

  it('is open to admins, not data entry', async () => {
    expect((await as('a_admin').get(queue(A))).statusCode).toBe(200);
    const res = await as('a_entry').get(queue(A));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('The review queue is for practitioners and admins.');
  });

  it('pages', async () => {
    const first = (await as('a_pract').get(`${queue(A)}?limit=1`)).json();
    expect(first.visits).toHaveLength(1);
    expect(first.nextOffset).toBe(1);
  });
});

describe('practice A cannot reach practice B', () => {
  it("cannot see B's queue or staff", async () => {
    for (const url of [queue(B), `/api/practices/${B}/staff`]) {
      expect((await as('a_pract').get(url)).statusCode, url).toBe(404);
    }
    const q = (await as('a_pract').get(`${queue(A)}?limit=200`)).json();
    expect(q.visits.every((x: { patientId: string }) => x.patientId !== bPatient)).toBe(true);
  });

  it("cannot verify or send back B's visit, through either address", async () => {
    const bv = await draft('b_entry', B, bPatient);
    for (const org of [A, B]) {
      expect((await as('a_pract').post(verifyUrl(org, bv.id), { version: bv.version })).statusCode).toBe(404);
      expect((await as('a_pract').post(sendBackUrl(org, bv.id), { version: bv.version, note: 'x' })).statusCode).toBe(404);
      expect((await as('a_pract').patch(visitUrl(org, bv.id), { version: bv.version, verify: true })).statusCode).toBe(404);
    }
    const after = (await as('b_pract').get(visitUrl(B, bv.id))).json();
    expect(after).toMatchObject({ status: 'draft', reviews: [] });
  });

  it("is not shown B's drafts in its own queue, and B is not shown A's", async () => {
    const av = await draft();
    const bq = (await as('b_pract').get(`${queue(B)}?limit=200`)).json();
    expect(bq.visits.map((x: { id: string }) => x.id)).not.toContain(av.id);
  });
});

describe('staff names', () => {
  it('lists the names of people in the practice, without emails', async () => {
    const res = await as('a_entry').get(`/api/practices/${A}/staff`);
    expect(res.statusCode).toBe(200);
    expect(res.json().staff).toEqual([
      { userId: user('a_admin'), displayName: 'Admin A (dummy)' },
      { userId: user('a_entry'), displayName: 'Data entry A (dummy)' },
      { userId: user('a_pract'), displayName: 'Dr Practitioner A (dummy)' },
    ]);
    expect(res.body).not.toMatch(/@example\.test/);
  });

  it('is empty for nobody', async () => {
    expect((await as('nobody').get(`/api/practices/${A}/staff`)).statusCode).toBe(404);
  });
});
