// Checking a visit filled in by AI, field by field, before verifying it (step 5c). Fake reader and
// made-up pages only; no model is called.
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareFields, DEV_PRACTICES, type AiFieldCheck, type Visit } from '@practice/shared';
import { fakeReader } from '../src/ai/reader.ts';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp, user } from './helpers.ts';

const A: string = DEV_PRACTICES.A;
const B: string = DEV_PRACTICES.B;
const psql = (sql: string, pgUser?: string) => execFileSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql],
  { env: { ...process.env, ...(pgUser ? { PGUSER: pgUser } : {}) }, encoding: 'utf8' }).trim();

const READ = {
  complaints: { items: [{ complaint: 'Acidity (made-up)', score: 6, trend: 'improved' }, { complaint: 'Poor sleep (made-up)', score: 5 }] },
  prescription: { items: [{ medicine: 'Avipattikar churna', form: 'churna', frequency: 'twice_daily', days: 15 }] },
};
let t: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
const as = (key: string) => {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => t.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => t.app.inject({ method: 'POST', url, headers, payload }),
    patch: (url: string, payload: object) => t.app.inject({ method: 'PATCH', url, headers, payload }),
    upload: (url: string, body: Buffer) => t.app.inject({ method: 'POST', url, headers: { ...headers, 'content-type': 'image/jpeg' }, payload: body }),
  };
};
const visitUrl = (id: string, org = A) => `/api/practices/${org}/visits/${id}`;

let patient = '';
let scan = '';
async function read(): Promise<Visit> {
  const res = await as('a_entry').post(`/api/practices/${A}/patients/${patient}/scan-readings`,
    { scanIds: [scan], visitDate: '2023-06-01', visitType: 'follow_up', schemaVersion: '2.0' });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().visit;
}
const check = async (id: string, key = 'a_pract'): Promise<AiFieldCheck> => (await as(key).get(`${visitUrl(id)}/ai-check`)).json();
const toTick = (c: AiFieldCheck) => c.fields.filter((f) => f.outcome !== 'added').map((f) => f.field);

beforeAll(async () => {
  t = await devApp({ scanReader: fakeReader(() => ({ source_text: 'MADE-UP PAGE', data: READ })) });
  for (const k of ['a_pract', 'a_entry', 'b_pract']) tokens.set(k, await t.login(k));
  patient = (await as('a_entry').post(`/api/practices/${A}/patients`, { code: 'AC001' })).json().id;
  const page = await sharp({ create: { width: 600, height: 800, channels: 3, background: '#eeeeee' } }).jpeg().toBuffer();
  scan = (await as('a_entry').upload(`/api/practices/${A}/patients/${patient}/scans?pageNumber=2`, page)).json().id;
  await as('a_pract').post(`/api/practices/${A}/patients/${patient}/consents`,
    { purpose: 'ai_scan_reading', status: 'given', givenBy: 'patient', noticeVersion: 'draft-2026-11' });
  psql(`select set_practice_ai_reading('${A}', true)`, 'migrator');
});
afterAll(() => t.close());

describe('comparing what was read with the visit', () => {
  it('lists every field, list rows by number, and what happened to each', () => {
    const current = {
      schema_version: '2.0', visit_date: '2023-06-01',
      complaints: { items: [{ complaint: 'Acidity (made-up)', score: 4, trend: 'improved' }, { complaint: 'Poor sleep (made-up)' }], notes: ' Added ' },
      prescription: { items: [{ medicine: 'Avipattikar churna', form: 'churna', frequency: 'twice_daily', days: 15 }] },
      exam: { tongue_features: ['coated'] },
    };
    const byField = Object.fromEntries(compareFields(READ, current).map((f) => [f.field, f.outcome]));
    expect(byField).toEqual({
      'complaints.items.0.complaint': 'kept', 'complaints.items.0.score': 'changed', 'complaints.items.0.trend': 'kept',
      'complaints.items.1.complaint': 'kept', 'complaints.items.1.score': 'removed',
      'prescription.items.0.medicine': 'kept', 'prescription.items.0.form': 'kept', 'prescription.items.0.frequency': 'kept',
      'prescription.items.0.days': 'kept', 'complaints.notes': 'added', 'exam.tongue_features': 'added',
    });
  });
});

describe('verifying a visit filled in by AI', () => {
  it('shows the fields to tick, all kept until someone edits them', async () => {
    const v = await read();
    const c = await check(v.id);
    expect(c.version).toBe(v.version);
    expect(c.fields).toHaveLength(9);
    expect(new Set(c.fields.map((f) => f.outcome))).toEqual(new Set(['kept']));
    expect(c.fields[0]).toEqual({ field: 'complaints.items.0.complaint', read: 'Acidity (made-up)', current: 'Acidity (made-up)', outcome: 'kept' });
  });

  it('is refused until every field read is ticked, by a practitioner', async () => {
    const v = await read();
    const c = await check(v.id);
    let res = await as('a_pract').post(`${visitUrl(v.id)}/verify`, { version: v.version });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Tick every field filled in by AI before verifying: 9 fields are not ticked yet.');
    res = await as('a_pract').post(`${visitUrl(v.id)}/verify`, { version: v.version, checkedFields: toTick(c).slice(1) });
    expect(res.json().error).toMatch(/1 field is not ticked yet/);
    res = await as('a_entry').post(`${visitUrl(v.id)}/verify`, { version: v.version, checkedFields: toTick(c) });
    expect(res.statusCode).toBe(403);
    res = await as('a_pract').post(`${visitUrl(v.id)}/verify`, { version: v.version, checkedFields: toTick(c) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'verified', verifiedBy: user('a_pract'), dataOrigin: 'ai_extracted' });
    expect(psql(`select checked_by, fields->>'complaints.items.0.score' from ai_feedback where visit_id = '${v.id}'`))
      .toBe(`${user('a_pract')}|kept`);
  });

  it('records what the practitioner changed, removed and added, when saving and verifying in one step', async () => {
    const v = await read();
    const data = {
      complaints: { items: [{ complaint: 'Acidity (made-up)', score: 3, trend: 'improved' }, { complaint: 'Poor sleep (made-up)' }], notes: 'Checked against the page' },
      prescription: { items: [{ medicine: 'Avipattikar churna', form: 'churna', frequency: 'twice_daily', days: 15 }] },
    };
    const ticks = toTick(await check(v.id));
    const res = await as('a_pract').patch(visitUrl(v.id), { version: v.version, data, verify: true, checkedFields: ticks });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().visit).toMatchObject({ status: 'verified', dataOrigin: 'ai_extracted_edited' });
    const fields = JSON.parse(psql(`select fields from ai_feedback where visit_id = '${v.id}'`));
    expect(fields).toMatchObject({ 'complaints.items.0.score': 'changed', 'complaints.items.1.score': 'removed', 'complaints.notes': 'added',
      'complaints.items.0.complaint': 'kept' });
  });

  it('needs the ticks again after an edit made without verifying', async () => {
    const v = await read();
    const saved = (await as('a_entry').patch(visitUrl(v.id), { version: v.version, data: { ...READ, complaints: { items: [READ.complaints.items[0]!] } } })).json().visit;
    const c = await check(saved.id);
    expect(c.fields.filter((f) => f.outcome === 'removed').map((f) => f.field)).toEqual(['complaints.items.1.complaint', 'complaints.items.1.score']);
    const res = await as('a_pract').post(`${visitUrl(v.id)}/verify`, { version: saved.version, checkedFields: toTick(c) });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('leaves visits typed in by hand as they were', async () => {
    const res = await as('a_entry').post(`/api/practices/${A}/patients/${patient}/visits`,
      { visitDate: '2023-06-02', visitType: 'follow_up', entryMode: 'historical', schemaVersion: '2.0', data: { complaints: { notes: 'Typed (made-up)' } } });
    const v = res.json().visit;
    expect((await as('a_pract').get(`${visitUrl(v.id)}/ai-check`)).statusCode).toBe(404);
    expect((await as('a_pract').post(`${visitUrl(v.id)}/verify`, { version: v.version })).statusCode).toBe(200);
  });
});

describe('accuracy per field', () => {
  it('counts the latest check of each visit, with list rows folded together', async () => {
    const res = await as('a_pract').get(`/api/practices/${A}/ai-accuracy`);
    expect(res.statusCode).toBe(200);
    const { checkedVisits, fields } = res.json();
    expect(checkedVisits).toBe(3);
    const score = fields.find((f: { field: string }) => f.field === 'complaints.items.*.score');
    expect(score).toEqual({ field: 'complaints.items.*.score', kept: 3, changed: 1, added: 0, removed: 2, total: 6 });
  });

  it('is kept within the practice', async () => {
    expect((await as('b_pract').get(`/api/practices/${B}/ai-accuracy`)).json()).toEqual({ checkedVisits: 0, fields: [] });
    const v = await read();
    expect((await as('b_pract').get(`${visitUrl(v.id, A)}/ai-check`)).statusCode).toBe(404);
  });
});
