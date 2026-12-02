// Security review F3: practitioners and admins are told when a visit's text contains the patient's
// recorded name or phone number. Data entry operators are never told, so they cannot use the warning
// to guess a name they may not read. Dummy identities only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { IDENTIFIER_WARNING } from '../src/routes/visits.ts';
import { bearer, devApp } from './helpers.ts';

const A = DEV_PRACTICES.A;
const NAME = 'Dummy Namewarn Testcase';

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
function as(key: string) {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
    put: (url: string, payload: object) => t.app.inject({ method: 'PUT', url, headers, payload }),
    patch: (url: string, payload: object) => t.app.inject({ method: 'PATCH', url, headers, payload }),
  };
}
const visitUrl = (id: string) => `/api/practices/${A}/visits/${id}`;
const withNotes = (notes: string | null, date: string, visitType = 'follow_up') => ({
  visitDate: date, visitType, entryMode: 'historical', schemaVersion: '2.0',
  data: { complaints: { items: [{ complaint: 'cough' }], notes } }, sourceText: '[name] c/o cough', sourcePageRef: 'File 9, page 2',
});

let patient = '';
let named = '';     // a follow-up whose notes contain the patient's surname
let clean = '';     // the same follow-up without it

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_pract']) tokens.set(k, await t.login(k));
  const p = await as('a_pract').post(`/api/practices/${A}/patients`, { code: `NW${Date.now() % 100000}` });
  patient = p.json().id;
  expect((await as('a_pract').put(`/api/practices/${A}/patients/${patient}/identity`, { fullName: NAME, phone: '+91 98000 55555' })).statusCode).toBe(200);
  const visits = `/api/practices/${A}/patients/${patient}/visits`;
  expect((await as('a_pract').post(visits, withNotes(null, '2020-01-01', 'first_visit'))).statusCode).toBe(201);
});
afterAll(() => t.close());

describe('possible names in visit text', () => {
  it('data entry is never told, whatever they type', async () => {
    const visits = `/api/practices/${A}/patients/${patient}/visits`;
    const a = await as('a_entry').post(visits, withNotes('Seen with Namewarn family', '2020-02-01'));
    const b = await as('a_entry').post(visits, withNotes('Seen with Other family', '2020-02-01'));
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    named = a.json().visit.id;
    clean = b.json().visit.id;
    expect(a.json().warnings).toEqual(b.json().warnings);
    expect(a.json().visit.possibleIdentifiers).toBeNull();
    const view = await as('a_entry').get(visitUrl(named));
    expect(view.json().possibleIdentifiers).toBeNull();
  });

  it('practitioners and admins see where, and get a warning when saving', async () => {
    for (const key of ['a_pract', 'a_admin']) {
      expect((await as(key).get(visitUrl(named))).json().possibleIdentifiers, key).toEqual(['complaints.notes']);
      expect((await as(key).get(visitUrl(clean))).json().possibleIdentifiers, key).toEqual([]);
    }
    const current = (await as('a_pract').get(visitUrl(named))).json();
    const saved = await as('a_pract').patch(visitUrl(named), { version: current.version, sourceText: '[name] c/o cough, 98000-55555' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().visit.possibleIdentifiers).toEqual(['source_text', 'complaints.notes']);
    expect(saved.json().warnings).toContain(IDENTIFIER_WARNING);
    // The name and phone themselves never appear in the reply.
    expect(saved.body).not.toMatch(/Dummy Namewarn Testcase|fullName|"phone"/);
  });

  it('does not block verifying (false alarms are possible)', async () => {
    const current = (await as('a_pract').get(visitUrl(named))).json();
    const res = await as('a_pract').post(`${visitUrl(named)}/verify`, { version: current.version });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('verified');
    expect(res.json().possibleIdentifiers).toEqual(['source_text', 'complaints.notes']);
  });

  it('another practice still cannot open the visit', async () => {
    expect((await as('b_pract').get(`/api/practices/${DEV_PRACTICES.B}/visits/${named}`)).statusCode).toBe(404);
    expect((await as('b_pract').get(visitUrl(named))).statusCode).toBe(404);
  });
});
