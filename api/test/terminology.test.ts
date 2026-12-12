// Clinic suite step 1e: diagnosis codes from the shared vocabulary (migration 015), with the test codes
// in the dummy seed (not real codes). Writes use practice B. Dummy data only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp } from './helpers.ts';

const B = DEV_PRACTICES.B;
let t: Awaited<ReturnType<typeof devApp>>;
let token = '';
let patient = '';
let day = 0;
const get = (url: string, auth = true) => t.app.inject({ method: 'GET', url, headers: auth ? bearer(token) : {} });
const codesOf = async (url: string) => ((await get(url)).json().terms as { code: string }[]).map((x) => x.code);
const save = (codes: unknown) => {
  day += 1;
  return t.app.inject({
    method: 'POST', url: `/api/practices/${B}/patients/${patient}/visits`, headers: bearer(token),
    payload: { visitDate: `2022-07-${String(day).padStart(2, '0')}`, visitType: 'follow_up', entryMode: 'historical', schemaVersion: '2.0',
      data: { assessment: { diagnosis: 'Sandhivata, mild', diagnosis_codes: codes } } },
  });
};

beforeAll(async () => {
  t = await devApp();
  token = await t.login('b_pract');
  const res = await t.app.inject({ method: 'POST', url: `/api/practices/${B}/patients`, headers: bearer(await t.login('b_entry')), payload: { code: 'DX001' } });
  expect(res.statusCode).toBe(201);
  patient = res.json().id;
});
afterAll(() => t.close());

describe('finding diagnosis codes', () => {
  it('matches the start of a word, a code, a synonym or part of the Marathi name', async () => {
    expect(await codesOf('/api/terminology/diagnosis?q=pain')).toEqual(['TEST-D001']);
    expect(await codesOf('/api/terminology/diagnosis?q=test-d00')).toEqual(['TEST-D002', 'TEST-D001', 'TEST-D003']);
    expect(await codesOf('/api/terminology/diagnosis?q=ajir')).toEqual(['TEST-D002']);
    expect(await codesOf(`/api/terminology/diagnosis?q=${encodeURIComponent('अपचन')}`)).toEqual(['TEST-D002']);
    expect(await codesOf('/api/terminology/diagnosis?q=ain')).toEqual([]);   // not the middle of a word
    expect(await codesOf('/api/terminology/diagnosis?q=%25')).toEqual([]);   // a literal %, not "anything"
  });

  it('never offers a code that is no longer offered, but still names it on a record', async () => {
    expect(await codesOf('/api/terminology/diagnosis?q=longer')).toEqual([]);
    const res = await get('/api/terminology/diagnosis?codes=TEST-D009,TEST-D001,NOPE');
    expect(res.json().terms).toEqual([
      { code: 'TEST-D001', labelEn: 'Joint pain (test code)', labelMr: 'सांधेदुखी (चाचणी)', active: true },
      { code: 'TEST-D009', labelEn: 'No longer offered (test code)', labelMr: null, active: false },
    ]);
  });

  it('needs a signed-in person and a known kind', async () => {
    expect((await get('/api/terminology/diagnosis?q=pain', false)).statusCode).toBe(401);
    expect((await get('/api/terminology/medicine?q=x')).statusCode).toBe(400);
    expect((await get('/api/terminology/diagnosis?codes=a%20b')).statusCode).toBe(400);
  });
});

describe('saving diagnosis codes on a visit', () => {
  it('saves codes from the list beside the free-text diagnosis', async () => {
    const res = await save(['TEST-D001', 'TEST-D002']);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().visit.data.assessment).toEqual({ diagnosis: 'Sandhivata, mild', diagnosis_codes: ['TEST-D001', 'TEST-D002'] });
  });

  it('refuses a code that is not on the list, or no longer offered', async () => {
    const unknown = await save(['TEST-D404']);
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error).toMatch(/Choose each diagnosis code from the list/);
    const retired = await save(['TEST-D009']);
    expect(retired.statusCode).toBe(400);
    expect(retired.json().error).toMatch(/no longer offered/);
  });

  it('refuses repeats, more than 10 codes, and anything that is not a code', async () => {
    for (const codes of [['TEST-D001', 'TEST-D001'], Array.from({ length: 11 }, (_, i) => `TEST-${i}`), ['two words'], 'TEST-D001']) {
      expect((await save(codes)).statusCode, JSON.stringify(codes)).toBe(400);
    }
  });
});
