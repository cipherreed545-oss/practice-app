// Panchakarma programmes through the API (clinic suite step 7). Practice K has its own people, rooms and
// patients, so these tests change nothing other test files count. Dummy people and practices only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CURRENT_PROCEDURE_FORMS, DEV_PRACTICES, type ProgrammeDetail } from '@practice/shared';
import { todayInIndia } from '../src/routes/visits.ts';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const K = 'e8a00000-0000-0000-0000-0000000000e8';
const MAIN = 'e8a00000-0000-0000-0000-0000000000b1';
const PEOPLE = {
  admin: ['e8a00000-0000-0000-0000-0000000000a1', '{admin}'],
  pract: ['e8a00000-0000-0000-0000-0000000000a2', '{practitioner}'],
  front: ['e8a00000-0000-0000-0000-0000000000a3', '{front_desk}'],
  ther: ['e8a00000-0000-0000-0000-0000000000a4', '{therapist}'],
  ther2: ['e8a00000-0000-0000-0000-0000000000a5', '{therapist}'],
  pharm: ['e8a00000-0000-0000-0000-0000000000a6', '{pharmacist}'],
} as const;
type Who = keyof typeof PEOPLE | 'b_admin';
const P1 = 'e8a00000-0000-0000-0000-0000000000c1';
const P2 = 'e8a00000-0000-0000-0000-0000000000c2';
const OIL = 'e8a00000-0000-0000-0000-0000000000d1';
const ROOM1 = 'e8a00000-0000-0000-0000-0000000000f1';
const ROOM2 = 'e8a00000-0000-0000-0000-0000000000f2';
const FORM = CURRENT_PROCEDURE_FORMS[0]!;
const id = (who: keyof typeof PEOPLE) => PEOPLE[who][0];

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = {} as Record<Who, string>;
const call = (who: Who, method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object, org = K) =>
  t.app.inject({ method, url: `/api/practices/${org}${path}`, headers: bearer(tokens[who]), ...(payload ? { payload } : {}) });
const dayOf = (days: number) => new Date(Date.parse(`${todayInIndia()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const logged = () =>
  Number(execFileSync('psql', ['-X', '-At', '-d', TEST_DB, '-c',
    `select count(*) from access_log where org_id = '${K}' and kind = 'programmes';`]).toString().trim());

/** 15 days: 3 days of preparation, 2 days with two therapies (oil massage, then steam), 5 main, 5 recovery. */
const ITEMS_15 = [
  ...[1, 2, 3].map((d) => ({ dayNo: d, phase: 'preparation', therapy: 'Snehapana', minutes: 30 })),
  ...[4, 5].flatMap((d) => [
    { dayNo: d, phase: 'preparation', therapy: 'Abhyanga', minutes: 45, oilMedicineId: OIL, oilQuantity: 50 },
    { dayNo: d, phase: 'preparation', therapy: 'Swedana', minutes: 20 },
  ]),
  ...[6, 7, 8, 9, 10].map((d) => ({ dayNo: d, phase: 'main', therapy: 'Virechana', minutes: 60 })),
  ...[11, 12, 13, 14, 15].map((d) => ({ dayNo: d, phase: 'recovery', therapy: 'Samsarjana karma', minutes: 30 })),
];
let template15: string;
let templateToday: string;
let oilBatch: string;

async function plan(patientId = P1, startDate = dayOf(1), templateId = template15): Promise<ProgrammeDetail> {
  const res = await call('pract', 'POST', '/programmes', { branchId: MAIN, patientId, templateId, startDate });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

beforeAll(async () => {
  const sql = [
    'set session_replication_role = replica;',
    `insert into organizations(id, name) values ('${K}', 'Practice K (dummy, programme tests)');`,
    `insert into branches(id, org_id, name, is_main) values ('${MAIN}', '${K}', 'Main branch', true);`,
    `insert into patients(id, org_id, code) values ('${P1}', '${K}', 'K-001'), ('${P2}', '${K}', 'K-002');`,
    `insert into formulary(id, org_id, name) values ('${OIL}', '${K}', 'Dummy massage oil');`,
    `insert into rooms(id, org_id, branch_id, name) values ('${ROOM1}', '${K}', '${MAIN}', 'Therapy room 1 (dummy)'),
       ('${ROOM2}', '${K}', '${MAIN}', 'Therapy room 2 (dummy)');`,
  ];
  for (const [name, [uid, roles]] of Object.entries(PEOPLE)) {
    sql.push(`insert into users(id, email) values ('${uid}', 'prog.${name}@example.test');`);
    sql.push(`insert into memberships(user_id, org_id, roles) values ('${uid}', '${K}', '${roles}');`);
    sql.push(`insert into practice_staff(org_id, user_id, display_name) values ('${K}', '${uid}', 'K ${name} (dummy)');`);
  }
  sql.push(`insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until, checked_at)
            values ('${K}', '${id('pract')}', 'Dummy council', 'DUMMY-K-1', '2099-12-31', now());`);
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql.join('\n')]);
  t = await devApp();
  for (const [name, [uid]] of Object.entries(PEOPLE)) tokens[name as Who] = await t.loginAs(uid);
  tokens.b_admin = await t.login('b_admin');

  // 500 ml of the oil at the main branch.
  const stock = await call('pharm', 'POST', '/stock/receive',
    { branchId: MAIN, medicineId: OIL, batchNo: 'OIL-1', expiresOn: '2031-06-30', unit: 'ml', quantity: 500 });
  expect(stock.statusCode, stock.body).toBe(201);
  oilBatch = stock.json().id;

  const a = await call('pract', 'POST', '/programme-templates', { name: 'Virechana 15 days (dummy)', days: 15, items: ITEMS_15 });
  expect(a.statusCode, a.body).toBe(201);
  template15 = a.json().id;
  const b = await call('admin', 'POST', '/programme-templates', {
    name: 'One day (dummy)', days: 1,
    items: [{ dayNo: 1, phase: 'main', therapy: 'Abhyanga', minutes: 45, oilMedicineId: OIL, oilQuantity: 40 }],
  });
  expect(b.statusCode, b.body).toBe(201);
  templateToday = b.json().id;
});
afterAll(() => t.close());

describe('templates', () => {
  it('keeps therapies in order and numbers them within each day', async () => {
    const res = await call('ther', 'GET', '/programme-templates');
    expect(res.statusCode).toBe(200);
    const tpl = res.json().templates.find((x: { id: string }) => x.id === template15);
    expect(tpl.items).toHaveLength(17);
    expect(tpl.items.filter((i: { dayNo: number }) => i.dayNo === 4)).toEqual([
      expect.objectContaining({ position: 1, therapy: 'Abhyanga', oilMedicine: 'Dummy massage oil', oilQuantity: 50 }),
      expect.objectContaining({ position: 2, therapy: 'Swedana', oilMedicineId: null }),
    ]);
  });

  it('checks days and oils, and only admins and practitioners change templates', async () => {
    const bad = (items: object[]) => call('pract', 'POST', '/programme-templates', { name: 'Bad (dummy)', days: 3, items });
    expect((await bad([{ dayNo: 4, phase: 'main', therapy: 'X', minutes: 30 }])).json().error).toMatch(/after the end/);
    expect((await bad([{ dayNo: 1, phase: 'main', therapy: 'X', minutes: 30, oilMedicineId: OIL }])).json().error).toMatch(/both/);
    const item = [{ dayNo: 1, phase: 'main', therapy: 'X', minutes: 30 }];
    for (const who of ['front', 'ther', 'pharm'] as const) {
      expect((await call(who, 'POST', '/programme-templates', { name: 'No (dummy)', days: 1, items: item })).statusCode).toBe(403);
    }
    const created = (await call('admin', 'POST', '/programme-templates', { name: 'Retire me (dummy)', days: 1, items: item })).json();
    const res = await call('pract', 'PATCH', `/programme-templates/${created.id}`, { status: 'retired' });
    expect(res.json().status).toBe('retired');
    expect((await call('ther', 'PATCH', `/programme-templates/${created.id}`, { status: 'active' })).statusCode).toBe(403);
    expect((await call('pract', 'POST', '/programmes', { branchId: MAIN, patientId: P2, templateId: created.id, startDate: dayOf(2) }))
      .statusCode).toBe(400);
  });

  it('front desk and pharmacists do not see programmes; practice B sees none of K', async () => {
    for (const who of ['front', 'pharm'] as const) expect((await call(who, 'GET', '/programme-templates')).statusCode).toBe(403);
    expect((await call('b_admin', 'GET', `/programme-templates`, undefined, DEV_PRACTICES.B)).json().templates
      .map((x: { id: string }) => x.id)).not.toContain(template15);
    expect((await call('b_admin', 'GET', '/programme-templates', undefined, K)).statusCode).toBe(404);
  });
});

describe('a 15-day programme', () => {
  it('plans, books every session with a therapist and a room together, and shows the balance', async () => {
    const before = logged();
    const p = await plan();
    expect(p).toMatchObject({ days: 15, status: 'active', consentGiven: false, patientCode: 'K-001', endDate: dayOf(15) });
    expect(p.sessions).toHaveLength(17);
    expect(p.balance).toEqual({ included: 17, done: 0, cancelled: 0, remaining: 17, booked: 0 });

    const res = await call('pract', 'POST', `/programmes/${p.id}/book`, { therapistId: id('ther'), roomId: ROOM1, firstStart: '07:00' });
    expect(res.statusCode, res.body).toBe(200);
    const booked: ProgrammeDetail = res.json();
    expect(booked.balance.booked).toBe(17);
    for (const s of booked.sessions) {
      expect(s.appointment).toMatchObject({ staffId: id('ther'), roomId: ROOM1, status: 'booked' });
      expect(s.appointment!.startsAt.slice(0, 10) <= s.date).toBe(true);
    }
    const day4 = booked.sessions.filter((s) => s.dayNo === 4).map((s) => s.appointment!.startsAt);
    expect(day4).toEqual([new Date(`${dayOf(4)}T07:00:00+05:30`).toISOString(), new Date(`${dayOf(4)}T07:45:00+05:30`).toISOString()]);
    expect(logged()).toBeGreaterThan(before);

    // Booking again finds nothing left to book.
    const again = await call('pract', 'POST', `/programmes/${p.id}/book`, { therapistId: id('ther'), roomId: ROOM1, firstStart: '07:00' });
    expect(again.statusCode).toBe(200);
    expect(again.json().balance.booked).toBe(17);
  });

  it('books nothing when a session would clash, and names the days', async () => {
    const p = await plan(P2);
    // The room is taken on day 3 by a session of another programme booked above, at 07:00.
    const res = await call('pract', 'POST', `/programmes/${p.id}/book`, { therapistId: id('ther2'), roomId: ROOM1, firstStart: '07:10' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/Nothing was booked/);
    expect(res.json().error).toMatch(/day 1 .*room is already booked/);
    const detail = (await call('pract', 'GET', `/programmes/${p.id}`)).json();
    expect(detail.balance.booked).toBe(0);
    // Another room works.
    const ok = await call('pract', 'POST', `/programmes/${p.id}/book`, { therapistId: id('ther2'), roomId: ROOM2, firstStart: '07:10' });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('only planners book, cancel and stop; one session can be rebooked after a cancel', async () => {
    const p = (await call('pract', 'GET', `/patients/${P2}/programmes`)).json().programmes[0];
    for (const who of ['ther', 'front', 'pharm'] as const) {
      expect((await call(who, 'POST', `/programmes/${p.id}/stop`, { reason: 'No' })).statusCode).toBe(403);
    }
    const detail: ProgrammeDetail = (await call('pract', 'GET', `/programmes/${p.id}`)).json();
    const s = detail.sessions.find((x) => x.dayNo === 15)!;
    const cancelled = await call('pract', 'POST', `/programme-sessions/${s.id}/cancel`, { reason: 'Patient travelling (dummy)' });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json().balance).toMatchObject({ cancelled: 1, remaining: 16 });

    const other = detail.sessions.find((x) => x.dayNo === 14)!;
    expect((await call('pract', 'POST', `/appointments/${other.appointment!.id}/cancel`)).statusCode).toBe(200);
    const rebooked = await call('pract', 'POST', `/programme-sessions/${other.id}/book`,
      { therapistId: id('ther2'), roomId: ROOM2, startsAt: new Date(`${dayOf(14)}T16:00:00+05:30`).toISOString() });
    expect(rebooked.statusCode, rebooked.body).toBe(200);
    expect(rebooked.json().sessions.find((x: { id: string }) => x.id === other.id).appointment.status).toBe('booked');

    const wrongDay = await call('pract', 'POST', `/programme-sessions/${other.id}/book`,
      { therapistId: id('ther2'), roomId: ROOM2, startsAt: new Date(`${dayOf(13)}T16:00:00+05:30`).toISOString() });
    expect(wrongDay.statusCode).toBe(400);

    const stopped = await call('pract', 'POST', `/programmes/${p.id}/stop`, { reason: 'Patient asked to stop (dummy)' });
    expect(stopped.statusCode, stopped.body).toBe(200);
    expect(stopped.json()).toMatchObject({ status: 'stopped', stopReason: 'Patient asked to stop (dummy)' });
  });

  it('lists active programmes and the sessions of a day for a therapist', async () => {
    const list = (await call('ther', 'GET', '/programmes')).json().programmes;
    expect(list.map((x: { patientCode: string }) => x.patientCode)).toContain('K-001');
    const sessions = (await call('ther', 'GET', `/programme-sessions?from=${dayOf(4)}&to=${dayOf(4)}&staffId=${id('ther')}`)).json().sessions;
    expect(sessions.map((s: { therapy: string }) => s.therapy)).toEqual(['Abhyanga', 'Swedana']);
    expect((await call('ther', 'GET', `/programme-sessions?from=${dayOf(1)}&to=${dayOf(40)}`)).statusCode).toBe(400);
    expect((await call('front', 'GET', `/programme-sessions?from=${dayOf(1)}&to=${dayOf(2)}`)).statusCode).toBe(403);
  });
});

describe('a session today', () => {
  let prog: ProgrammeDetail;
  let appt: string;

  beforeAll(async () => {
    prog = await plan(P2, dayOf(0), templateToday);
    const res = await call('pract', 'POST', `/programmes/${prog.id}/book`, { therapistId: id('ther'), roomId: ROOM2, firstStart: '05:00' });
    expect(res.statusCode, res.body).toBe(200);
    prog = res.json();
    appt = prog.sessions[0]!.appointment!.id;
    expect((await call('front', 'POST', `/appointments/${appt}/check-in`)).statusCode).toBe(200);
  });

  it('does not start before the procedure consent is recorded', async () => {
    const res = await call('ther', 'POST', `/appointments/${appt}/start`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/consent/);
    expect((await call('ther', 'POST', `/programmes/${prog.id}/consents`,
      { status: 'given', givenBy: 'patient', noticeVersion: FORM })).statusCode).toBe(403);
    expect((await call('pract', 'POST', `/programmes/${prog.id}/consents`,
      { status: 'given', givenBy: 'patient', noticeVersion: 'made-up' })).statusCode).toBe(400);
    const c = await call('pract', 'POST', `/programmes/${prog.id}/consents`, { status: 'given', givenBy: 'patient', noticeVersion: FORM });
    expect(c.statusCode, c.body).toBe(201);
    expect(c.json().consentGiven).toBe(true);
  });

  it('only the session\'s own therapist starts it, writes notes and finishes it, and the balance updates', async () => {
    expect((await call('ther2', 'POST', `/appointments/${appt}/start`)).statusCode).toBe(403);
    expect((await call('ther', 'POST', `/appointments/${appt}/start`)).json().status).toBe('in_consult');
    const sid = prog.sessions[0]!.id;
    expect((await call('ther2', 'POST', `/programme-sessions/${sid}/notes`, { note: 'Not mine (dummy)' })).statusCode).toBe(400);
    expect((await call('front', 'POST', `/programme-sessions/${sid}/notes`, { note: 'No (dummy)' })).statusCode).toBe(403);
    const note = await call('ther', 'POST', `/programme-sessions/${sid}/notes`, { note: 'Tolerated well (dummy note)' });
    expect(note.statusCode, note.body).toBe(201);
    expect((await call('ther', 'POST', `/appointments/${appt}/finish`)).json().status).toBe('done');
    const detail: ProgrammeDetail = (await call('ther', 'GET', `/programmes/${prog.id}`)).json();
    expect(detail.balance).toMatchObject({ done: 1, remaining: 0 });
    expect(detail.status).toBe('completed');
    expect(detail.sessions[0]!.status).toBe('done');
    expect(detail.notes.map((n) => n.note)).toEqual(['Tolerated well (dummy note)']);
  });

  it('took the oil from pharmacy stock when the session started, and pharmacists take back what was not used', async () => {
    const detail: ProgrammeDetail = (await call('ther', 'GET', `/programmes/${prog.id}`)).json();
    expect(detail.sessions[0]!.oilUsed).toEqual([{ batchId: oilBatch, batchNo: 'OIL-1', unit: 'ml', used: 40 }]);
    const history = (await call('pharm', 'GET', `/stock/batches/${oilBatch}/movements`)).json().movements;
    expect(history.find((m: { kind: string }) => m.kind === 'session_use')).toMatchObject({
      quantity: -40, programmeSessionId: detail.sessions[0]!.id, returnable: 40,
    });
    const sid = detail.sessions[0]!.id;
    expect((await call('ther', 'POST', `/programme-sessions/${sid}/oil-return`, { batchId: oilBatch, quantity: 5 })).statusCode).toBe(403);
    const back = await call('pharm', 'POST', `/programme-sessions/${sid}/oil-return`, { batchId: oilBatch, quantity: 10, note: 'Left over (dummy)' });
    expect(back.statusCode, back.body).toBe(201);
    expect(back.json()).toEqual({ returnable: 30 });
    expect((await call('pharm', 'POST', `/programme-sessions/${sid}/oil-return`, { batchId: oilBatch, quantity: 31 })).json().error)
      .toMatch(/Only 30 ml/);
    const batch = (await call('pharm', 'GET', `/stock/batches/${oilBatch}/movements`)).json().batch;
    expect(batch.onHand).toBe(470);
  });

  it('therapists cannot start other kinds of appointment', async () => {
    const res = await call('front', 'POST', '/appointments', {
      branchId: MAIN, patientId: P1, kind: 'in_clinic', staffId: id('pract'),
      startsAt: new Date(`${dayOf(0)}T04:00:00+05:30`).toISOString(), endsAt: new Date(`${dayOf(0)}T04:20:00+05:30`).toISOString(),
    });
    expect(res.statusCode, res.body).toBe(201);
    const other = res.json().id;
    expect((await call('front', 'POST', `/appointments/${other}/check-in`)).statusCode).toBe(200);
    expect((await call('ther', 'POST', `/appointments/${other}/start`)).statusCode).toBe(403);
  });
});

describe('isolation', () => {
  it('practice B never sees K\'s programmes', async () => {
    const p = (await call('pract', 'GET', `/patients/${P1}/programmes`)).json().programmes[0];
    expect((await call('b_admin', 'GET', `/programmes/${p.id}`, undefined, DEV_PRACTICES.B)).statusCode).toBe(404);
    expect((await call('b_admin', 'GET', '/programmes', undefined, DEV_PRACTICES.B)).json().programmes
      .map((x: { id: string }) => x.id)).not.toContain(p.id);
    const s = (await call('pract', 'GET', `/programmes/${p.id}`)).json().sessions[0];
    expect((await call('b_admin', 'POST', `/programme-sessions/${s.id}/cancel`, { reason: 'x' }, DEV_PRACTICES.B)).statusCode).toBe(404);
  });
});
