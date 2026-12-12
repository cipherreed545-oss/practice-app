// Patients' names, phone numbers and addresses through the API. Dummy identities only.
// Practitioners and admins only; data entry never receives them from any endpoint (CLAUDE.md rule 7).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp } from './helpers.ts';

const A = DEV_PRACTICES.A;
const B = DEV_PRACTICES.B;
const A_P001 = 'a2000000-0000-0000-0000-000000000001';   // has a dummy identity in the seed
const B_P001 = 'b2000000-0000-0000-0000-000000000001';   // has a dummy identity in the seed
const SECRETS = /Dummy Person|Dummy address|DUMMY-PHONE|Dummy Identity Test/;

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
function as(key: string) {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    put: (url: string, payload: object) => t.app.inject({ method: 'PUT', url, headers, payload }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
  };
}
const identity = (org: string, pid: string) => `/api/practices/${org}/patients/${pid}/identity`;
const search = (org: string, name: string) => `/api/practices/${org}/identity-search?name=${encodeURIComponent(name)}`;

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_pract']) tokens.set(k, await t.login(k));
});
afterAll(() => t.close());

describe('reading and saving identity details', () => {
  it('shows a practitioner the name, phone and address', async () => {
    const res = await as('a_pract').get(identity(A, A_P001));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ fullName: 'Dummy Person A1', phone: 'DUMMY-PHONE', address: 'Dummy address A' });
  });

  it('lets an admin add details to a patient who had none, and marks the patient', async () => {
    const p = (await as('a_entry').post(`/api/practices/${A}/patients`, { code: 'I001' })).json();
    expect(p.hasIdentity).toBe(false);
    expect((await as('a_pract').get(identity(A, p.id))).json()).toEqual({ fullName: null, phone: null, address: null, updatedAt: null });
    const saved = await as('a_admin').put(identity(A, p.id), { fullName: '  Dummy   Identity Test  ', phone: '+91 00000 00000', address: 'Dummy street' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ fullName: 'Dummy Identity Test', phone: '+91 00000 00000', address: 'Dummy street' });
    const changed = await as('a_pract').put(identity(A, p.id), { fullName: 'Dummy Identity Test', phone: null });
    expect(changed.json()).toMatchObject({ phone: null, address: null });
    expect((await as('a_pract').get(`/api/practices/${A}/patients/${p.id}`)).json().hasIdentity).toBe(true);
    // Data entry is not told either way.
    expect((await as('a_entry').get(`/api/practices/${A}/patients/${p.id}`)).json().hasIdentity).toBeNull();
  });

  it('checks the details', async () => {
    expect((await as('a_pract').put(identity(A, A_P001), { fullName: '   ' })).statusCode).toBe(400);
    expect((await as('a_pract').put(identity(A, A_P001), { fullName: 'X', phone: 'call me' })).statusCode).toBe(400);
    expect((await as('a_pract').put(identity(A, A_P001), { fullName: 'X', orgId: B })).statusCode).toBe(400);
  });
});

describe('finding patients by name', () => {
  it('finds any part of a name, ignoring capitals, in this practice only', async () => {
    const res = await as('a_pract').get(search(A, 'person a1'));
    expect(res.json().results).toEqual([{ patientId: A_P001, code: 'P001', fullName: 'Dummy Person A1' }]);
    const all = (await as('a_pract').get(search(A, 'dummy person'))).json().results;
    expect(all.map((r: { patientId: string }) => r.patientId)).not.toContain(B_P001);
  });

  it('treats % and _ as ordinary letters, and needs two letters', async () => {
    expect((await as('a_pract').get(search(A, '%%'))).json().results).toEqual([]);
    expect((await as('a_pract').get(search(A, '__'))).json().results).toEqual([]);
    expect((await as('a_pract').get(search(A, 'd'))).statusCode).toBe(400);
  });
});

describe('data entry', () => {
  it('is refused, with a plain reason', async () => {
    for (const res of [await as('a_entry').get(identity(A, A_P001)), await as('a_entry').put(identity(A, A_P001), { fullName: 'X' }),
      await as('a_entry').get(search(A, 'dummy'))]) {
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('Names, phone numbers and addresses are shown to practitioners, admins and front desk only.');
    }
    expect((await as('a_pract').get(identity(A, A_P001))).json().fullName).toBe('Dummy Person A1');
  });

  it('never receives a name, phone or address from any endpoint', async () => {
    const visit = await as('a_entry').post(`/api/practices/${A}/patients/${A_P001}/visits`,
      { visitDate: '2021-09-09', visitType: 'follow_up', entryMode: 'historical', schemaVersion: '2.0', data: {} });
    const urls = [
      '/api/me', `/api/practices/${A}/patients`, `/api/practices/${A}/patients?code=P`, `/api/practices/${A}/patients/${A_P001}`,
      `/api/practices/${A}/patients/${A_P001}/timeline`, `/api/practices/${A}/patients/${A_P001}/consents`,
      `/api/practices/${A}/patients/${A_P001}/scans`, `/api/practices/${A}/visits/${visit.json().visit.id}`,
      `/api/practices/${A}/staff`, `/api/practices/${A}/formulary`, `/api/practices/${A}/review-queue`,
      identity(A, A_P001), search(A, 'dummy'),
    ];
    for (const url of urls) {
      const res = await as('a_entry').get(url);
      expect(res.body, url).not.toMatch(SECRETS);
      expect(res.body, url).not.toMatch(/fullName|full_name|"phone"|"address"/);
    }
    // Nor whether a visit's text matches the name (security review F3): always null for data entry.
    expect((await as('a_entry').get(`/api/practices/${A}/visits/${visit.json().visit.id}`)).json().possibleIdentifiers).toBeNull();
  });

  it('and practitioners see them only on the identity endpoints', async () => {
    for (const url of [`/api/practices/${A}/patients`, `/api/practices/${A}/patients/${A_P001}`, `/api/practices/${A}/patients/${A_P001}/timeline`,
      `/api/practices/${A}/review-queue`]) {
      expect((await as('a_pract').get(url)).body, url).not.toMatch(SECRETS);
    }
  });
});

describe('practice A cannot reach practice B identities', () => {
  it('through either address, for reading, saving or searching', async () => {
    for (const org of [A, B]) {
      expect((await as('a_pract').get(identity(org, B_P001))).statusCode).toBe(404);
      expect((await as('a_admin').put(identity(org, B_P001), { fullName: 'Overwritten' })).statusCode).toBe(404);
    }
    expect((await as('a_pract').get(search(B, 'dummy'))).statusCode).toBe(404);
    expect((await as('b_pract').get(identity(B, B_P001))).json().fullName).toBe('Dummy Person B1');
  });
});
