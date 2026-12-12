// Reading scanned pages with AI (step 5b), through the API, with a fake reader and made-up pages.
// No model is called. The pages are generated test patterns with "MADE-UP PAGE" written on them.
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { fakeReader, ReaderError, type ReadRequest } from '../src/ai/reader.ts';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp, user } from './helpers.ts';

const A: string = DEV_PRACTICES.A;
const B: string = DEV_PRACTICES.B;

function psql(sql: string, user?: string): string {
  return execFileSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql],
    { env: { ...process.env, ...(user ? { PGUSER: user } : {}) }, encoding: 'utf8' }).trim();
}
const asOwner = (sql: string) => psql(sql, 'migrator');
/** Reads the log behind row-level security, as the test database's administrator. */
const asAdmin = (sql: string) => psql(sql);

/** The platform owner's switch for one practice (migration 031). */
const switchReading = (org: string, on: boolean) => asOwner(`select set_practice_ai_reading('${org}', ${on})`);

let counter = 0;
async function madeUpPage(width = 2400, height = 3200): Promise<Buffer> {
  counter += 1;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#f4f1e8"/>` +
    `<text x="80" y="200" font-size="90" font-family="sans-serif">MADE-UP PAGE ${counter}</text></svg>`;
  return sharp(Buffer.from(svg)).withExif({ IFD0: { Artist: 'Dummy camera owner' } }).jpeg().toBuffer();
}

// What the fake reader answers next, and what it was sent.
let nextAnswer: (r: ReadRequest) => unknown = () => ({});
const sent: ReadRequest[] = [];
const reader = fakeReader((r) => { sent.push(r); return nextAnswer(r); });

let t: Awaited<ReturnType<typeof devApp>>;
let off: Awaited<ReturnType<typeof devApp>>;
const tokens = new Map<string, string>();
const as = (key: string, app = () => t.app) => {
  const headers = bearer(tokens.get(key)!);
  return {
    get: (url: string) => app().inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => app().inject({ method: 'POST', url, headers, payload }),
    put: (url: string, payload: object) => app().inject({ method: 'PUT', url, headers, payload }),
    upload: (url: string, body: Buffer) => app().inject({ method: 'POST', url, headers: { ...headers, 'content-type': 'image/jpeg' }, payload: body }),
  };
};
const readings = (org: string, patient: string) => `/api/practices/${org}/patients/${patient}/scan-readings`;

async function addPatient(key: string, org: string, code: string) {
  const res = await as(key).post(`/api/practices/${org}/patients`, { code });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
async function page(patient: string, pageNumber: number, opts: { org?: string; key?: string; identity?: boolean } = {}) {
  const q = `?pageNumber=${pageNumber}${opts.identity ? '&identityPage=true' : ''}`;
  const res = await as(opts.key ?? 'a_entry').upload(`/api/practices/${opts.org ?? A}/patients/${patient}/scans${q}`, await madeUpPage());
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
async function consent(patient: string, status: 'given' | 'withdrawn', org = A, key = 'a_pract') {
  const res = await as(key).post(`/api/practices/${org}/patients/${patient}/consents`,
    { purpose: 'ai_scan_reading', status, givenBy: 'patient', noticeVersion: 'draft-2026-11' });
  expect(res.statusCode, res.body).toBe(201);
}
const body = (scanIds: string[], extra: object = {}) =>
  ({ scanIds, visitDate: '2023-05-10', visitType: 'follow_up', schemaVersion: '2.0', ...extra });

let patient = '';
let p4 = '';
let p5 = '';
let bPatient = '';
let bPage = '';

beforeAll(async () => {
  t = await devApp({ scanReader: reader, ai: { priceInputPerMTok: 3, priceOutputPerMTok: 15 } });
  off = await devApp();
  for (const k of ['a_admin', 'a_pract', 'a_entry', 'b_pract', 'b_entry']) tokens.set(k, await t.login(k));
  patient = await addPatient('a_entry', A, 'AI001');
  p4 = await page(patient, 4);
  p5 = await page(patient, 5);
  bPatient = await addPatient('b_entry', B, 'AI001');
  bPage = await page(bPatient, 3, { org: B, key: 'b_entry' });
  await consent(bPatient, 'given', B, 'b_pract');
  // Practice A is switched on for every test file (never off, as files run side by side); B stays off
  // except inside the daily limit test.
  switchReading(A, true);
});
afterAll(async () => { await t.close(); await off.close(); });

describe('switched off unless set up', () => {
  it('is off by default for the whole API', async () => {
    tokens.set('off_entry', await off.login('a_entry'));
    const status = await as('off_entry', () => off.app).get(`/api/practices/${A}/scan-reading`);
    expect(status.json()).toEqual({ available: false, reason: 'Reading pages with AI is switched off.', maxPages: 6 });
    const res = await as('off_entry', () => off.app).post(readings(A, patient), body([p4]));
    expect(res.statusCode).toBe(503);
  });

  it('needs the practice to be switched on by the platform owner', async () => {
    const status = await as('b_entry').get(`/api/practices/${B}/scan-reading`);
    expect(status.json()).toEqual({ available: false, reason: 'This practice has not been set up to read pages with AI.', maxPages: 6 });
    const res = await as('b_entry').post(readings(B, bPatient), body([bPage]));
    expect(res.statusCode).toBe(403);
    expect(sent).toHaveLength(0);
    expect((await as('a_entry').get(`/api/practices/${A}/scan-reading`)).json()).toEqual({ available: true, reason: null, maxPages: 6 });
  });

  it('needs the patient\'s consent for reading, and respects a withdrawal', async () => {
    const res = await as('a_entry').post(readings(A, patient), body([p4]));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(/has not agreed/);
    await consent(patient, 'given');
    await consent(patient, 'withdrawn');
    expect((await as('a_entry').post(readings(A, patient), body([p4]))).statusCode).toBe(403);
    await consent(patient, 'given');
    expect(sent).toHaveLength(0);
  });
});

describe('what is sent', () => {
  it('never sends an identity page or page 1, or another patient\'s page', async () => {
    const id = await page(patient, 2, { identity: true });
    const first = await page(patient, 1);
    const other = await page(await addPatient('a_entry', A, 'AI002'), 3);
    for (const [ids, msg] of [[[p4, id], /Identity pages/], [[first], /Page 1/], [[p4, other], /this patient only/]] as const) {
      const res = await as('a_entry').post(readings(A, patient), body([...ids]));
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error).toMatch(msg);
    }
    expect(sent).toHaveLength(0);
  });

  it('sends upright, smaller copies without metadata, and nothing that identifies the patient', async () => {
    await as('a_pract').put(`/api/practices/${A}/patients/${patient}/identity`, { fullName: 'Dummy Ramabai Kulkarni', phone: '9876543210' });
    nextAnswer = () => ({ data: {} });
    const res = await as('a_entry').post(readings(A, patient), body([p4, p5]));
    expect(res.statusCode, res.body).toBe(201);
    const req = sent.at(-1)!;
    expect(req.pages).toHaveLength(2);
    for (const p of req.pages) {
      const meta = await sharp(p.data).metadata();
      expect(meta.format).toBe('jpeg');
      expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1568);
      expect(meta.exif).toBeUndefined();
    }
    const words = req.system + req.prompt;
    for (const forbidden of ['AI001', 'Ramabai', 'Kulkarni', '9876543210', patient]) expect(words).not.toContain(forbidden);
    expect(req.prompt).toContain('"complaints"');
    expect(req.prompt).not.toContain('diagnosis_codes');
  });

  it('refuses more pages than allowed in one reading', async () => {
    const ids = await Promise.all([6, 7, 8, 9, 10, 11, 12].map((n) => page(patient, n)));
    expect((await as('a_entry').post(readings(A, patient), body(ids))).statusCode).toBe(400);
  });
});

describe('the draft visit', () => {
  it('is a draft marked as read by AI, linked to its logged run, with what fits the form', async () => {
    nextAnswer = () => ('```json\n' + JSON.stringify({
      visit_date: '2023-05-11',
      source_text: 'Follow-up. Ramabai says acidity less. Ph 98765 43210.',
      data: {
        patient_id: 'SOMEONE-ELSE', visit_type: 'first_visit',
        complaints: { items: [{ complaint: 'Acidity, Ramabai reports less burning', score: 4, trend: 'improved' }, { complaint: 'Headache', score: 14, duration: 'forever' }] },
        lifestyle: { diet_type: 'vegetarian' },
        assessment: { agni: 'manda', diagnosis_codes: ['TEST-D001'], made_up_field: 'x' },
        prescription: { items: [{ medicine: 'Avipattikar churna', form: 'churna', frequency: 'twice_daily', days: 15 }] },
      },
    }) + '\n```');
    const res = await as('a_pract').post(readings(A, patient), body([p4, p5]));
    expect(res.statusCode, res.body).toBe(201);
    const { visit, run, warnings } = res.json();
    expect(visit).toMatchObject({ status: 'draft', dataOrigin: 'ai_extracted', aiRunId: run.id, entryMode: 'historical',
      patientCode: 'AI001', visitDate: '2023-05-10', visitType: 'follow_up', scanIds: [p4, p5], sourcePageRef: 'Pages 4, 5' });
    expect(visit.data.complaints.items).toEqual([
      { complaint: 'Acidity, [name] reports less burning', score: 4, trend: 'improved' },
      { complaint: 'Headache' },
    ]);
    expect(visit.data.lifestyle).toBeUndefined();          // a follow-up has no first-visit sections
    expect(visit.data.assessment).toEqual({ agni: 'manda' }); // diagnosis codes are never read
    expect(visit.data.patient_id).toBe('AI001');
    expect(visit.sourceText).toBe('Follow-up. [name] says acidity less. Ph [phone].');
    expect(run).toMatchObject({ provider: 'fake', model: 'fake-reader-1', status: 'succeeded', scanIds: [p4, p5], error: null,
      requestedBy: user('a_pract'), inputTokens: 2500 });
    expect(run.costUsd).toBeCloseTo((2500 * 3 + run.outputTokens * 15) / 1e6, 6);
    expect(warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/must check every field/),
      'The pages seem to say 2023-05-11, but the visit was saved for 2023-05-10. Check the date.',
      expect.stringMatching(/^[4-9] values read from the pages did not fit/),
      expect.stringMatching(/name or phone number was found/),
    ]));
    const logged = await as('a_entry').get(`/api/practices/${A}/ai-runs/${run.id}`);
    expect(logged.json().output.data.complaints.items[0].complaint).toBe('Acidity, [name] reports less burning');
  });

  it('cannot be verified without a field-by-field check', async () => {
    nextAnswer = () => ({ data: { complaints: { notes: 'Made-up note' } } });
    const { visit } = (await as('a_entry').post(readings(A, patient), body([p4]))).json();
    const res = await as('a_pract').post(`/api/practices/${A}/visits/${visit.id}/verify`, { version: visit.version });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/Tick every field filled in by AI/);
  });
});

describe('failures are logged too', () => {
  const failedRuns = () => Number(asAdmin(`select count(*) from ai_runs where org_id = '${A}' and patient_id = '${patient}' and status = 'failed'`));

  it('logs a reader error with a fixed message and makes no visit', async () => {
    const before = failedRuns();
    nextAnswer = () => { throw new ReaderError('The reading service did not answer.'); };
    const res = await as('a_entry').post(readings(A, patient), body([p4]));
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe('The reading service did not answer.');
    expect(failedRuns()).toBe(before + 1);
  });

  it('logs an answer that is not a form, with its tokens', async () => {
    nextAnswer = () => 'I cannot read this handwriting, sorry.';
    const res = await as('a_entry').post(readings(A, patient), body([p4]));
    expect(res.statusCode).toBe(502);
    expect(asAdmin(`select error, input_tokens is not null from ai_runs where org_id = '${A}' and patient_id = '${patient}' order by requested_at desc, id limit 1`))
      .toBe('The answer could not be read as a form.|t');
  });

  it('never passes an unexpected error\'s words on', async () => {
    nextAnswer = () => { throw new Error('secret internal detail'); };
    const res = await as('a_entry').post(readings(A, patient), body([p4]));
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('secret');
  });
});

describe('limits and isolation', () => {
  it('stops at the practice\'s daily limit', async () => {
    switchReading(B, true);
    const limited = await devApp({ scanReader: reader, ai: { dailyLimitPerPractice: 1 } });
    tokens.set('b_entry', await limited.login('b_entry'));
    nextAnswer = () => ({ data: {} });
    const call = () => as('b_entry', () => limited.app).post(readings(B, bPatient), body([bPage]));
    expect((await call()).statusCode).toBe(201);
    const second = await call();
    expect(second.statusCode).toBe(429);
    await limited.close();
    switchReading(B, false);
  });

  it('practice B sees none of practice A\'s readings and cannot read its pages', async () => {
    nextAnswer = () => ({ data: {} });
    const { run } = (await as('a_entry').post(readings(A, patient), body([p4]))).json();
    tokens.set('b_pract', await t.login('b_pract'));
    expect((await as('b_pract').get(`/api/practices/${A}/ai-runs/${run.id}`)).statusCode).toBe(404);
    expect((await as('b_pract').get(`/api/practices/${B}/ai-runs/${run.id}`)).statusCode).toBe(404);
    expect((await as('b_pract').post(readings(A, patient), body([p4]))).statusCode).toBe(404);
  });
});
