// Clinic suite step 1d: a 0 to 10 score for each complaint, on every visit (form 2.0). It is optional,
// so old paper records without one still save. Writes use practice B. Dummy data only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { bearer, devApp } from './helpers.ts';

const B = DEV_PRACTICES.B;
let t: Awaited<ReturnType<typeof devApp>>;
let token = '';
let patient = '';
let day = 0;
const save = (items: object[], visitType = 'follow_up') => {
  day += 1;
  return t.app.inject({
    method: 'POST', url: `/api/practices/${B}/patients/${patient}/visits`, headers: bearer(token),
    payload: { visitDate: `2022-06-${String(day).padStart(2, '0')}`, visitType, entryMode: 'historical', schemaVersion: '2.0', data: { complaints: { items } } },
  });
};

beforeAll(async () => {
  t = await devApp();
  token = await t.login('b_entry');
  const res = await t.app.inject({ method: 'POST', url: `/api/practices/${B}/patients`, headers: bearer(token), payload: { code: 'SC001' } });
  expect(res.statusCode).toBe(201);
  patient = res.json().id;
});
afterAll(() => t.close());

describe('complaint scores', () => {
  it('saves a whole-number score for each complaint, on a first visit and on follow-ups', async () => {
    const first = await save([{ complaint: 'joint pain', score: 8 }, { complaint: 'poor sleep', score: 0 }], 'first_visit');
    expect(first.statusCode, first.body).toBe(201);
    const later = await save([{ complaint: 'joint pain', score: 3, trend: 'improved' }]);
    expect(later.statusCode, later.body).toBe(201);
    const read = await t.app.inject({ method: 'GET', url: `/api/practices/${B}/visits/${later.json().visit.id}`, headers: bearer(token) });
    expect(read.json().data.complaints.items).toEqual([{ complaint: 'joint pain', score: 3, trend: 'improved' }]);
  });

  it('keeps the score optional, for paper records that never had one', async () => {
    expect((await save([{ complaint: 'cough' }])).statusCode).toBe(201);
    expect((await save([{ complaint: 'cough', score: null }])).statusCode).toBe(201);
  });

  it('refuses anything but a whole number from 0 to 10', async () => {
    for (const score of [-1, 11, 4.5, '7', 'severe']) {
      const res = await save([{ complaint: 'cough', score }]);
      expect(res.statusCode, String(score)).toBe(400);
    }
  });
});
