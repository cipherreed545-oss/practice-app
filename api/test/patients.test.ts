// Patients and consent through the API, with two dummy practices.
// The core promise: practice A cannot read or write practice B's data through any endpoint.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp, user } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;
const A_P001 = 'a2000000-0000-0000-0000-000000000001';
const A_P002 = 'a2000000-0000-0000-0000-000000000002';
const B_P001 = 'b2000000-0000-0000-0000-000000000001';

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_admin', 'b_pract', 'b_entry', 'nobody']) tokens.set(k, await t.login(k));
});
afterAll(() => t.close());

/** Call the API as one of the dummy users. */
function as(key: string) {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
  };
}
const patients = (org: string) => `/api/practices/${org}/patients`;
const patient = (org: string, id: string) => `${patients(org)}/${id}`;
const consents = (org: string, id: string) => `${patient(org, id)}/consents`;
const consent = { purpose: 'care_record', status: 'given', givenBy: 'patient', noticeVersion: 'draft-2026-11' };

async function allIds(key: string, org: string): Promise<string[]> {
  const res = await as(key).get(`${patients(org)}?limit=200`);
  expect(res.statusCode).toBe(200);
  return res.json().patients.map((p: { id: string }) => p.id);
}

describe('practice A cannot read practice B', () => {
  it('lists only its own patients, even though both practices have a P001', async () => {
    const a = await allIds('a_entry', A);
    expect(a).toEqual(expect.arrayContaining([A_P001, A_P002]));
    expect(a).not.toContain(B_P001);
    const b = await allIds('b_entry', B);
    expect(b).toContain(B_P001);
    expect(b).not.toContain(A_P001);
  });

  it('finds only its own patients by code', async () => {
    const res = await as('a_entry').get(`${patients(A)}?code=p001`);
    expect(res.json().patients.map((p: { id: string }) => p.id)).toEqual([A_P001]);
  });

  it("gets 'Not found.' for B's practice address", async () => {
    for (const url of [patients(B), patient(B, B_P001), consents(B, B_P001)]) {
      const res = await as('a_admin').get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json()).toEqual({ error: 'Not found.' });
    }
  });

  it("gets 'Not found.' for B's patient through A's own address", async () => {
    expect((await as('a_pract').get(patient(A, B_P001))).statusCode).toBe(404);
    expect((await as('a_pract').get(consents(A, B_P001))).statusCode).toBe(404);
  });

  it('gives a signed-in user with no practice nothing', async () => {
    expect((await as('nobody').get(patients(A))).statusCode).toBe(404);
    expect((await as('nobody').get(patient(A, A_P001))).statusCode).toBe(404);
  });

  it('refuses addresses that are not proper ids', async () => {
    expect((await as('a_admin').get(patients('not-an-id'))).statusCode).toBe(400);
    expect((await as('a_admin').get(patient(A, 'P001'))).statusCode).toBe(400);
  });
});

describe('practice A cannot write to practice B', () => {
  it("cannot add a patient to B's practice", async () => {
    const res = await as('a_admin').post(patients(B), { code: 'X900' });
    expect(res.statusCode).toBe(404);
    // Other test files add their own patients to B at the same time, so check for this one only.
    const b = (await as('b_admin').get(`${patients(B)}?code=X900`)).json().patients;
    expect(b).toEqual([]);
  });

  it("cannot record consent for B's patient, through either address", async () => {
    const before = (await as('b_pract').get(consents(B, B_P001))).json().history.length;
    expect((await as('a_pract').post(consents(B, B_P001), consent)).statusCode).toBe(404);
    expect((await as('a_pract').post(consents(A, B_P001), consent)).statusCode).toBe(404);
    expect((await as('b_pract').get(consents(B, B_P001))).json().history.length).toBe(before);
  });

  it('cannot choose the practice, id or author in the body', async () => {
    for (const extra of [{ org_id: B }, { orgId: B }, { id: B_P001 }, { created_by: user('b_admin') }]) {
      expect((await as('a_admin').post(patients(A), { code: 'X901', ...extra })).statusCode).toBe(400);
    }
    expect((await as('a_pract').post(consents(A, A_P001), { ...consent, recordedBy: user('a_admin') })).statusCode).toBe(400);
  });
});

describe('adding patients', () => {
  it('adds a patient by code, visible to its own practice only', async () => {
    const res = await as('a_entry').post(patients(A), { code: ' p100 ' });
    expect(res.statusCode).toBe(201);
    const p = res.json();
    expect(p).toMatchObject({ code: 'P100', visitCount: 0, lastVisitDate: null });
    expect((await as('a_pract').get(patient(A, p.id))).statusCode).toBe(200);
    expect((await as('b_pract').get(patient(B, p.id))).statusCode).toBe(404);
    expect(await allIds('b_admin', B)).not.toContain(p.id);
  });

  it('refuses a duplicate code in the same practice, but another practice may use it', async () => {
    expect((await as('a_entry').post(patients(A), { code: 'P101' })).statusCode).toBe(201);
    const dup = await as('a_pract').post(patients(A), { code: 'p101' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toMatch(/already exists/);
    expect((await as('b_entry').post(patients(B), { code: 'P101' })).statusCode).toBe(201);
  });

  it.each(['Ramesh', 'P 001', '', 'P001;drop', 'P'.repeat(33) + '1'])('refuses %j as a code', async (code) => {
    const res = await as('a_entry').post(patients(A), { code });
    expect(res.statusCode).toBe(400);
  });

  it('explains what a code should look like', async () => {
    const res = await as('a_entry').post(patients(A), { code: 'Ramesh' });
    expect(res.json().error).toMatch(/at least one number.*Never use a name/);
  });

  it('pages through the list in code order', async () => {
    for (const c of ['Q001', 'Q002', 'Q003']) await as('a_admin').post(patients(A), { code: c });
    const first = (await as('a_admin').get(`${patients(A)}?code=Q&limit=2`)).json();
    expect(first.patients.map((p: { code: string }) => p.code)).toEqual(['Q001', 'Q002']);
    expect(first.nextAfter).toBe('Q002');
    const second = (await as('a_admin').get(`${patients(A)}?code=Q&limit=2&after=Q002`)).json();
    expect(second.patients.map((p: { code: string }) => p.code)).toEqual(['Q003']);
    expect(second.nextAfter).toBeNull();
  });

  it('has no way to delete a patient', async () => {
    const res = await t.app.inject({ method: 'DELETE', url: patient(A, A_P002), headers: bearer(tokens.get('a_admin')!) });
    expect(res.statusCode).toBe(404);
  });
});

describe('consent', () => {
  it('cannot be recorded by data entry', async () => {
    const res = await as('a_entry').post(consents(A, A_P002), consent);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Only practitioners and admins can record consent.');
  });

  it('is recorded by a practitioner, in their own name, and a withdrawal is a new record', async () => {
    const given = await as('a_pract').post(consents(A, A_P002), { ...consent, purpose: 'ai_decision_support' });
    expect(given.statusCode).toBe(201);
    expect(given.json()).toMatchObject({ purpose: 'ai_decision_support', status: 'given', recordedBy: user('a_pract') });
    await as('a_admin').post(consents(A, A_P002), { ...consent, purpose: 'ai_decision_support', status: 'withdrawn' });

    const all = (await as('a_entry').get(consents(A, A_P002))).json();
    const ds = all.current.filter((c: { purpose: string }) => c.purpose === 'ai_decision_support');
    expect(ds).toEqual([expect.objectContaining({ status: 'withdrawn', recordedBy: user('a_admin') })]);
    const history = all.history.filter((c: { purpose: string }) => c.purpose === 'ai_decision_support');
    expect(history.map((c: { status: string }) => c.status)).toEqual(['withdrawn', 'given']);

    const detail = (await as('a_entry').get(patient(A, A_P002))).json();
    expect(detail.consents).toEqual(expect.arrayContaining([expect.objectContaining({ purpose: 'ai_decision_support', status: 'withdrawn' })]));
  });

  it('refuses unknown purposes and missing details', async () => {
    expect((await as('a_pract').post(consents(A, A_P001), { ...consent, purpose: 'marketing' })).statusCode).toBe(400);
    expect((await as('a_pract').post(consents(A, A_P001), { purpose: 'care_record' })).statusCode).toBe(400);
  });
});

describe('identity details', () => {
  it('are never returned, to any role', async () => {
    // Dummy identity rows exist for A_P001 and B_P001 (db/seed/dummy.sql).
    for (const key of ['a_admin', 'a_pract', 'a_entry']) {
      const bodies = [
        (await as(key).get(patients(A))).body,
        (await as(key).get(patient(A, A_P001))).body,
        (await as(key).get(consents(A, A_P001))).body,
      ];
      for (const body of bodies) {
        expect(body).not.toMatch(/Dummy Person|Dummy address|DUMMY-PHONE/);
        expect(body).not.toMatch(/full_?name|phone|address/i);
      }
    }
  });
});
