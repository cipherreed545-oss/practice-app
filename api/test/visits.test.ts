// Visits and the timeline through the API, with two dummy practices. All data is dummy data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { createDb } from '../src/db.ts';
import { todayInIndia } from '../src/routes/visits.ts';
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
const visitsOf = (org: string, patientId: string) => `/api/practices/${org}/patients/${patientId}/visits`;
const timelineOf = (org: string, patientId: string) => `/api/practices/${org}/patients/${patientId}/timeline`;
const visitUrl = (org: string, id: string) => `/api/practices/${org}/visits/${id}`;

const complaints = (c = 'cough') => ({ items: [{ complaint: c, duration: 'weeks_1_to_4', severity: 'mild', trend: 'new' }], notes: null });
const prescription = (m = 'Dummy churna') => ({
  items: [{ medicine: m, form: 'churna', dose: '3 g', frequency: 'twice_daily', timing: 'after_food', anupana: 'warm_water', days: 7 }],
  advice: [], advice_notes: null, next_visit_days: 7,
});
function newVisit(over: Record<string, unknown> = {}) {
  return {
    visitDate: '2021-01-10', visitType: 'first_visit', entryMode: 'historical', schemaVersion: '2.0',
    data: { complaints: complaints(), prescription: prescription() },
    sourceText: 'Dummy transcribed text. [name] c/o cough.', sourcePageRef: 'File 1, page 3',
    ...over,
  };
}

let aPatient = '';   // practice A, used for most tests
let bPatient = '';   // practice B
let bVisit = '';
async function addPatient(key: string, org: string, code: string) {
  const res = await as(key).post(`/api/practices/${org}/patients`, { code });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

beforeAll(async () => {
  t = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_pract', 'b_entry', 'nobody']) tokens.set(k, await t.login(k));
  aPatient = await addPatient('a_entry', A, 'V001');
  bPatient = await addPatient('b_entry', B, 'V001');
  const res = await as('b_entry').post(visitsOf(B, bPatient), newVisit());
  expect(res.statusCode).toBe(201);
  bVisit = res.json().visit.id;
});
afterAll(() => t.close());

describe('practice A cannot read practice B', () => {
  it("gets 'Not found.' for B's visit and timeline, through either address", async () => {
    for (const url of [visitUrl(B, bVisit), visitUrl(A, bVisit), timelineOf(B, bPatient), timelineOf(A, bPatient)]) {
      const res = await as('a_pract').get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json()).toEqual({ error: 'Not found.' });
    }
  });

  it('gives a signed-in user with no practice nothing', async () => {
    expect((await as('nobody').get(timelineOf(A, aPatient))).statusCode).toBe(404);
  });
});

describe('practice A cannot write to practice B', () => {
  it("cannot add a visit to B's patient, through either address", async () => {
    const before = (await as('b_pract').get(timelineOf(B, bPatient))).json().visits.length;
    expect((await as('a_entry').post(visitsOf(B, bPatient), newVisit())).statusCode).toBe(404);
    expect((await as('a_entry').post(visitsOf(A, bPatient), newVisit())).statusCode).toBe(404);
    expect((await as('b_pract').get(timelineOf(B, bPatient))).json().visits.length).toBe(before);
  });

  it("cannot edit B's visit, through either address", async () => {
    const before = (await as('b_pract').get(visitUrl(B, bVisit))).json();
    for (const org of [A, B]) {
      const res = await as('a_admin').patch(visitUrl(org, bVisit), { version: before.version, visitDate: '2021-02-02' });
      expect(res.statusCode).toBe(404);
    }
    expect((await as('b_pract').get(visitUrl(B, bVisit))).json()).toEqual(before);
  });

  it('cannot choose the practice, patient, author, status or origin in the body', async () => {
    for (const extra of [{ orgId: B }, { patientId: bPatient }, { enteredBy: user('a_pract') }, { status: 'verified' },
      { verifiedBy: user('a_pract') }, { dataOrigin: 'ai_extracted' }]) {
      expect((await as('a_entry').post(visitsOf(A, aPatient), newVisit(extra))).statusCode, JSON.stringify(extra)).toBe(400);
    }
  });
});

describe('entering visits', () => {
  it('saves a historical visit as a draft entered by the caller, with its original text', async () => {
    const res = await as('a_entry').post(visitsOf(A, aPatient), newVisit());
    expect(res.statusCode).toBe(201);
    const { visit, warnings } = res.json();
    expect(visit).toMatchObject({
      patientId: aPatient, patientCode: 'V001', visitDate: '2021-01-10', visitType: 'first_visit', entryMode: 'historical',
      status: 'draft', schemaVersion: '2.0', dataOrigin: 'manual', enteredBy: user('a_entry'), verifiedBy: null,
      sourceText: 'Dummy transcribed text. [name] c/o cough.', sourcePageRef: 'File 1, page 3',
    });
    // The visit's own details are copied into the form data.
    expect(visit.data).toMatchObject({ schema_version: '2.0', patient_id: 'V001', visit_date: '2021-01-10', visit_type: 'first_visit' });
    expect(warnings).toEqual([]);
  });

  it('refuses form data that does not fit the form version, listing each problem', async () => {
    const bad = newVisit({ data: { complaints: { items: [{ complaint: 'x', severity: 'Mild' }] }, exam: { bp_systolic: 9999 }, extra: 1 } });
    const res = await as('a_entry').post(visitsOf(A, aPatient), bad);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Some form details are not valid.');
    expect(res.json().details).toEqual(expect.arrayContaining([
      'complaints > items > 0 > severity: not one of the options on this form',
      'exam > bp_systolic must be <= 260',
      'The form: "extra" is not a field on this form',
    ]));
  });

  it('refuses labels in place of codes', async () => {
    const res = await as('a_entry').post(visitsOf(A, aPatient), newVisit({ visitType: 'Follow-up' }));
    expect(res.statusCode).toBe(400);
  });

  it('refuses first-visit sections on a follow-up', async () => {
    const res = await as('a_entry').post(visitsOf(A, aPatient),
      newVisit({ visitType: 'follow_up', visitDate: '2021-02-10', data: { lifestyle: { diet_type: 'vegetarian' } } }));
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toContain('A follow-up visit cannot include the first-visit sections');
  });

  it('refuses form data that disagrees with the visit', async () => {
    const res = await as('a_entry').post(visitsOf(A, aPatient), newVisit({ data: { visit_date: '2020-05-05' } }));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/visit date .* does not match/);
  });

  it('refuses an unknown form version', async () => {
    const res = await as('a_entry').post(visitsOf(A, aPatient), newVisit({ schemaVersion: '9.9' }));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Form version 9.9 is not available.');
  });

  it('refuses dates in the future or before 1900', async () => {
    const tomorrow = new Date(Date.parse(`${todayInIndia()}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect((await as('a_entry').post(visitsOf(A, aPatient), newVisit({ visitDate: tomorrow }))).json().error).toMatch(/future/);
    expect((await as('a_entry').post(visitsOf(A, aPatient), newVisit({ visitDate: '1899-12-31' }))).statusCode).toBe(400);
    expect((await as('a_entry').post(visitsOf(A, aPatient), newVisit({ visitDate: '2021-02-30' }))).statusCode).toBe(400);
  });

  it('accepts a new (not historical) visit dated today', async () => {
    const p = await addPatient('a_entry', A, 'V010');
    const res = await as('a_entry').post(visitsOf(A, p), newVisit({ entryMode: 'new', visitDate: todayInIndia(), sourceText: null, sourcePageRef: null }));
    expect(res.statusCode).toBe(201);
    expect(res.json().visit).toMatchObject({ entryMode: 'new', sourceText: null });
  });
});

describe('timeline', () => {
  it('shows old visits in date order whatever order they were entered in', async () => {
    const p = await addPatient('a_entry', A, 'V002');
    const add = (date: string, type: string, c: string, m: string) =>
      as('a_entry').post(visitsOf(A, p), newVisit({ visitDate: date, visitType: type, data: { complaints: complaints(c), prescription: prescription(m) } }));

    // Entered out of order, as can happen with paper records.
    const late = await add('2020-06-05', 'follow_up', 'cough less', 'Dummy vati');
    expect(late.json().warnings).toEqual(['This patient has no first visit yet. Old records are easiest to check when entered in date order.']);
    expect((await add('2020-01-10', 'first_visit', 'cough', 'Dummy churna')).statusCode).toBe(201);
    const early = await add('2019-12-01', 'follow_up', 'cold', 'Dummy kashaya');
    expect(early.json().warnings).toEqual(["This follow-up is dated before the patient's first visit (2020-01-10). Check the date."]);
    const second = await add('2021-03-01', 'first_visit', 'joint pain', 'Dummy taila');
    expect(second.json().warnings[0]).toMatch(/already has a first visit on 2020-01-10/);

    const tl = (await as('a_entry').get(timelineOf(A, p))).json();
    expect(tl.patient).toEqual({ id: p, code: 'V002' });
    expect(tl.visits.map((v: { visitDate: string }) => v.visitDate)).toEqual(['2019-12-01', '2020-01-10', '2020-06-05', '2021-03-01']);
    expect(tl.visits.map((v: { daysSincePrevious: number | null }) => v.daysSincePrevious)).toEqual([null, 40, 147, 269]);
    expect(tl.visits[1]).toMatchObject({ visitType: 'first_visit', entryMode: 'historical', status: 'draft',
      complaints: ['cough'], medicines: ['Dummy churna'], enteredBy: user('a_entry') });
  });
});

describe('editing visits', () => {
  async function freshVisit() {
    const res = await as('a_entry').post(visitsOf(A, aPatient), newVisit({ visitDate: '2021-05-05', visitType: 'follow_up' }));
    expect(res.statusCode).toBe(201);
    return res.json().visit;
  }

  it('lets data entry edit a draft, keeping the form version and refreshing the copied details', async () => {
    const v = await freshVisit();
    const res = await as('a_entry').patch(visitUrl(A, v.id), { version: v.version, visitDate: '2021-05-06' });
    expect(res.statusCode).toBe(200);
    const after = res.json().visit;
    expect(after).toMatchObject({ visitDate: '2021-05-06', schemaVersion: '2.0', status: 'draft', enteredBy: user('a_entry') });
    expect(after.data.visit_date).toBe('2021-05-06');
    expect(after.version).not.toBe(v.version);
  });

  it('replaces the form data and clears the original text when asked', async () => {
    const v = await freshVisit();
    const res = await as('a_pract').patch(visitUrl(A, v.id), {
      version: v.version, data: { complaints: complaints('headache') }, sourceText: null,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().visit.data.complaints.items[0].complaint).toBe('headache');
    expect(res.json().visit.data.prescription).toBeUndefined();
    expect(res.json().visit.sourceText).toBeNull();
    expect(res.json().visit.sourcePageRef).toBe('File 1, page 3');
  });

  it('refuses an edit when someone else saved in between', async () => {
    const v = await freshVisit();
    expect((await as('a_entry').patch(visitUrl(A, v.id), { version: v.version, visitDate: '2021-05-07' })).statusCode).toBe(200);
    const stale = await as('a_pract').patch(visitUrl(A, v.id), { version: v.version, visitDate: '2021-05-08' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatch(/changed by someone else/);
    expect((await as('a_pract').get(visitUrl(A, v.id))).json().visitDate).toBe('2021-05-07');
  });

  it('checks edited form data against the visit\'s own form version', async () => {
    const v = await freshVisit();
    const res = await as('a_entry').patch(visitUrl(A, v.id), { version: v.version, data: { exam: { nadi: ['Vata'] } } });
    expect(res.statusCode).toBe(400);
  });

  it('refuses a change to follow-up when the visit holds first-visit sections', async () => {
    const res = await as('a_entry').post(visitsOf(A, aPatient), newVisit({ visitDate: '2021-06-06', data: { lifestyle: { diet_type: 'vegetarian' } } }));
    const v = res.json().visit;
    expect((await as('a_entry').patch(visitUrl(A, v.id), { version: v.version, visitType: 'follow_up' })).statusCode).toBe(400);
  });

  it('does not let data entry change a verified visit, or anyone verify through an edit', async () => {
    const v = await freshVisit();
    // Verification has no endpoint until Phase 3: a practitioner verifies directly in the database here.
    await createDb(t.pool).withUser(user('a_pract'), (tx) => tx.query("update visits set status = 'verified' where id = $1", [v.id]));
    const current = (await as('a_entry').get(visitUrl(A, v.id))).json();
    expect(current).toMatchObject({ status: 'verified', verifiedBy: user('a_pract') });

    const res = await as('a_entry').patch(visitUrl(A, v.id), { version: current.version, visitDate: '2021-05-09' });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(/verified/);
    expect((await as('a_pract').patch(visitUrl(A, current.id), { version: current.version, status: 'draft' })).statusCode).toBe(400);
  });

  it('refuses an edit with nothing to change, and has no way to delete a visit', async () => {
    const v = await freshVisit();
    expect((await as('a_entry').patch(visitUrl(A, v.id), { version: v.version })).statusCode).toBe(400);
    const del = await t.app.inject({ method: 'DELETE', url: visitUrl(A, v.id), headers: bearer(tokens.get('a_admin')!) });
    expect(del.statusCode).toBe(404);
  });
});
