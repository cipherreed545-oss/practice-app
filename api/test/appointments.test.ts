// Appointments, rooms, leave and the live queue through the API (clinic suite step 2). Practice S has one
// person per role, so these tests change nothing other test files count. Dummy people and practices only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { todayInIndia } from '../src/routes/visits.ts';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const S = 'd5a00000-0000-0000-0000-0000000000d5';
const MAIN = 'd5a00000-0000-0000-0000-0000000000b1';
const PEOPLE = {
  admin: ['d5a00000-0000-0000-0000-0000000000a1', '{admin}'],
  pract: ['d5a00000-0000-0000-0000-0000000000a2', '{practitioner}'],
  front: ['d5a00000-0000-0000-0000-0000000000a3', '{front_desk}'],
  ther: ['d5a00000-0000-0000-0000-0000000000a4', '{therapist}'],
  entry: ['d5a00000-0000-0000-0000-0000000000a5', '{data_entry}'],
  pharm: ['d5a00000-0000-0000-0000-0000000000a6', '{pharmacist}'],
} as const;
type Who = keyof typeof PEOPLE | 'b_admin';
const P1 = 'd5a00000-0000-0000-0000-0000000000c1';
const P2 = 'd5a00000-0000-0000-0000-0000000000c2';
const id = (who: keyof typeof PEOPLE) => PEOPLE[who][0];

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = {} as Record<Who, string>;
const call = (who: Who, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object, org = S) =>
  t.app.inject({ method, url: `/api/practices/${org}${path}`, headers: bearer(tokens[who]), ...(payload ? { payload } : {}) });

/** An India time `days` from today, as an ISO string. */
function at(days: number, hhmm: string): string {
  const day = new Date(Date.parse(`${todayInIndia()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return new Date(`${day}T${hhmm}:00+05:30`).toISOString();
}
const dayOf = (days: number) => at(days, '12:00').slice(0, 10);
const booking = (over: Record<string, unknown> = {}) => ({
  branchId: MAIN, patientId: P1, kind: 'in_clinic', staffId: id('pract'), startsAt: at(1, '10:00'), endsAt: at(1, '10:30'), ...over,
});
async function book(over: Record<string, unknown> = {}, who: Who = 'front') {
  const res = await call(who, 'POST', '/appointments', booking(over));
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; status: string; queueNumber: number | null; patientName: string | null; visitId: string | null };
}
const logged = (kind: string) =>
  Number(execFileSync('psql', ['-X', '-At', '-d', TEST_DB, '-c', `select count(*) from access_log where org_id = '${S}' and kind = '${kind}';`]).toString().trim());

beforeAll(async () => {
  const sql = [
    'set session_replication_role = replica;',
    `insert into organizations(id, name) values ('${S}', 'Practice S (dummy, appointment tests)');`,
    `insert into branches(id, org_id, name, is_main) values ('${MAIN}', '${S}', 'Main branch', true);`,
    `insert into patients(id, org_id, code) values ('${P1}', '${S}', 'S-001'), ('${P2}', '${S}', 'S-002');`,
    `insert into patient_identity(patient_id, org_id, full_name) values ('${P1}', '${S}', 'Dummy Person S1');`,
  ];
  for (const [name, [uid, roles]] of Object.entries(PEOPLE)) {
    sql.push(`insert into users(id, email) values ('${uid}', 'appt.${name}@example.test');`);
    sql.push(`insert into memberships(user_id, org_id, roles) values ('${uid}', '${S}', '${roles}');`);
    sql.push(`insert into practice_staff(org_id, user_id, display_name) values ('${S}', '${uid}', 'S ${name} (dummy)');`);
  }
  sql.push(`insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until, checked_at)
            values ('${S}', '${id('pract')}', 'Dummy council', 'DUMMY-S-1', '2099-12-31', now());`);
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql.join('\n')]);
  t = await devApp();
  for (const [name, [uid]] of Object.entries(PEOPLE)) tokens[name as Who] = await t.loginAs(uid);
  tokens.b_admin = await t.login('b_admin');
});
afterAll(() => t.close());

describe('rooms', () => {
  it('admins add and close rooms; everyone in the practice sees them', async () => {
    const res = await call('admin', 'POST', '/rooms', { branchId: MAIN, name: 'Therapy room 1 (dummy)' });
    expect(res.statusCode, res.body).toBe(201);
    const room = res.json();
    expect(room).toMatchObject({ branchId: MAIN, name: 'Therapy room 1 (dummy)', status: 'active' });
    expect((await call('front', 'POST', '/rooms', { branchId: MAIN, name: 'Nope (dummy)' })).statusCode).toBe(403);
    expect((await call('entry', 'GET', '/rooms')).json().rooms.map((r: { id: string }) => r.id)).toContain(room.id);
    expect((await call('admin', 'PATCH', `/rooms/${room.id}`, { status: 'closed' })).json().status).toBe('closed');
    expect((await call('b_admin', 'PATCH', `/rooms/${room.id}`, { name: 'Taken (dummy)' }, DEV_PRACTICES.B)).statusCode).toBe(404);
  });
});

describe('who can be booked', () => {
  it('lists practitioners and therapists with names for calendar users', async () => {
    const res = await call('front', 'GET', '/schedule-staff');
    expect(res.statusCode).toBe(200);
    expect(res.json().staff).toEqual([
      { userId: id('pract'), displayName: 'S pract (dummy)', roles: ['practitioner'] },
      { userId: id('ther'), displayName: 'S ther (dummy)', roles: ['therapist'] },
    ]);
    for (const who of ['entry', 'pharm'] as const) expect((await call(who, 'GET', '/schedule-staff')).statusCode).toBe(403);
  });
});

describe('booking', () => {
  it('front desk books; the answer shows the name and no visit', async () => {
    const a = await book();
    expect(a).toMatchObject({ status: 'booked', patientName: 'Dummy Person S1', visitId: null, queueNumber: null });
  });

  it('refuses double booking with a plain 409', async () => {
    await book({ startsAt: at(2, '09:00'), endsAt: at(2, '09:30') });
    const res = await call('front', 'POST', '/appointments', booking({ patientId: P2, startsAt: at(2, '09:15'), endsAt: at(2, '09:45') }));
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('This person already has an appointment at that time.');
  });

  it('refuses a room booked twice', async () => {
    const room = (await call('admin', 'POST', '/rooms', { branchId: MAIN, name: 'Therapy room 2 (dummy)' })).json().id;
    await book({ kind: 'therapy', staffId: id('ther'), roomId: room, startsAt: at(2, '11:00'), endsAt: at(2, '12:00') });
    const res = await call('front', 'POST', '/appointments',
      booking({ kind: 'therapy', patientId: P2, roomId: room, startsAt: at(2, '11:30'), endsAt: at(2, '12:30') }));
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('This room is already booked at that time.');
  });

  it('gives the database rules as plain 400s', async () => {
    let res = await call('front', 'POST', '/appointments', booking({ staffId: id('ther'), startsAt: at(3, '09:00'), endsAt: at(3, '09:30') }));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/consultation is with a practitioner/);
    res = await call('front', 'POST', '/appointments', booking({ startsAt: at(3, '10:00'), endsAt: at(3, '09:30') }));
    expect(res.json().error).toBe('The end time must be after the start time.');
    res = await call('front', 'POST', '/appointments', booking({ startsAt: at(-2, '10:00'), endsAt: at(-2, '10:30') }));
    expect(res.json().error).toMatch(/day that has passed/);
  });

  it('is refused to therapists, data entry and pharmacists, and another practice gets 404', async () => {
    for (const who of ['ther', 'entry', 'pharm'] as const) {
      const res = await call(who, 'POST', '/appointments', booking({ startsAt: at(4, '09:00'), endsAt: at(4, '09:30') }));
      expect(res.statusCode, who).toBe(403);
    }
    const other = await call('b_admin', 'POST', '/appointments', booking({ startsAt: at(4, '09:00'), endsAt: at(4, '09:30') }));
    expect(other.statusCode).toBe(404);
  });

  it('moves a booked appointment, checking it again', async () => {
    const a = await book({ startsAt: at(5, '09:00'), endsAt: at(5, '09:30') });
    await book({ patientId: P2, startsAt: at(5, '10:00'), endsAt: at(5, '10:30') });
    let res = await call('front', 'PATCH', `/appointments/${a.id}`, { startsAt: at(5, '10:00'), endsAt: at(5, '10:30') });
    expect(res.statusCode).toBe(409);
    res = await call('front', 'PATCH', `/appointments/${a.id}`, { startsAt: at(5, '11:00'), endsAt: at(5, '11:30') });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().startsAt).toBe(at(5, '11:00'));
  });
});

describe('the calendar', () => {
  it('lists a range of days, with names for front desk and codes only for therapists', async () => {
    await book({ startsAt: at(6, '09:00'), endsAt: at(6, '09:30') });
    const before = logged('schedule');
    const front = await call('front', 'GET', `/appointments?from=${dayOf(6)}&to=${dayOf(6)}`);
    expect(front.statusCode).toBe(200);
    expect(front.json().appointments).toHaveLength(1);
    expect(front.json().appointments[0]).toMatchObject({ patientCode: 'S-001', patientName: 'Dummy Person S1' });
    expect(logged('schedule')).toBe(before + 1);
    const ther = await call('ther', 'GET', `/appointments?from=${dayOf(6)}&to=${dayOf(6)}`);
    expect(ther.json().appointments[0]).toMatchObject({ patientCode: 'S-001', patientName: null, visitId: null });
    expect(logged('schedule')).toBe(before + 1);   // no names shown, nothing logged
    for (const who of ['entry', 'pharm'] as const) {
      expect((await call(who, 'GET', `/appointments?from=${dayOf(6)}&to=${dayOf(6)}`)).statusCode).toBe(403);
    }
  });

  it('refuses long ranges and shows another practice nothing', async () => {
    expect((await call('front', 'GET', `/appointments?from=${dayOf(0)}&to=${dayOf(40)}`)).statusCode).toBe(400);
    expect((await call('b_admin', 'GET', `/appointments?from=${dayOf(0)}&to=${dayOf(7)}`)).statusCode).toBe(404);
    const own = await call('b_admin', 'GET', `/appointments?from=${dayOf(0)}&to=${dayOf(7)}`, undefined, DEV_PRACTICES.B);
    expect(own.json().appointments.every((a: { patientCode: string }) => !a.patientCode.startsWith('S-'))).toBe(true);
  });
});

describe('the day', () => {
  it('books, checks in, starts and opens a visit, linked to the appointment', async () => {
    const a = await book({ startsAt: at(0, '23:50'), endsAt: at(0, '23:59') });
    const inQueue = await call('front', 'POST', `/appointments/${a.id}/check-in`);
    expect(inQueue.statusCode, inQueue.body).toBe(200);
    expect(inQueue.json()).toMatchObject({ status: 'checked_in' });
    expect(inQueue.json().queueNumber).toBeGreaterThan(0);

    const queue = await call('front', 'GET', `/queue?branchId=${MAIN}`);
    expect(queue.json().day).toBe(todayInIndia());
    expect(queue.json().appointments.map((x: { id: string }) => x.id)).toContain(a.id);

    expect((await call('front', 'POST', `/appointments/${a.id}/start`)).statusCode).toBe(403);
    const visit = await call('pract', 'POST', `/patients/${P1}/visits`, {
      visitDate: todayInIndia(), visitType: 'follow_up', entryMode: 'new', schemaVersion: '2.0', data: {}, appointmentId: a.id,
    });
    expect(visit.statusCode, visit.body).toBe(201);
    const visitId = visit.json().visit.id;
    expect(visit.json().visit.branchId).toBe(MAIN);

    const seenByPract = (await call('pract', 'GET', `/appointments/${a.id}`)).json();
    expect(seenByPract).toMatchObject({ status: 'in_consult', visitId });
    const seenByFront = (await call('front', 'GET', `/appointments/${a.id}`)).json();
    expect(seenByFront).toMatchObject({ status: 'in_consult', visitId: null });

    const done = await call('front', 'POST', `/appointments/${a.id}/finish`);
    expect(done.json().status).toBe('done');
  });

  it('starting from the queue first, then saving the visit, also links it', async () => {
    const a = await book({ patientId: P2, startsAt: at(0, '23:30'), endsAt: at(0, '23:40') });
    await call('front', 'POST', `/appointments/${a.id}/check-in`);
    const started = await call('pract', 'POST', `/appointments/${a.id}/start`);
    expect(started.json().status).toBe('in_consult');
    const visit = await call('pract', 'POST', `/patients/${P2}/visits`, {
      visitDate: todayInIndia(), visitType: 'follow_up', entryMode: 'new', schemaVersion: '2.0', data: {}, appointmentId: a.id,
    });
    expect(visit.statusCode, visit.body).toBe(201);
    expect((await call('pract', 'GET', `/appointments/${a.id}`)).json().visitId).toBe(visit.json().visit.id);
  });

  it('refuses a visit for another patient or from data entry', async () => {
    const a = await book({ startsAt: at(0, '23:10'), endsAt: at(0, '23:20') });
    await call('front', 'POST', `/appointments/${a.id}/check-in`);
    const body = { visitDate: todayInIndia(), visitType: 'follow_up', entryMode: 'new', schemaVersion: '2.0', data: {}, appointmentId: a.id };
    let res = await call('pract', 'POST', `/patients/${P2}/visits`, body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('That appointment is for another patient.');
    res = await call('entry', 'POST', `/patients/${P1}/visits`, body);
    expect(res.statusCode).toBe(403);
  });

  it('takes a walk-in straight into the queue', async () => {
    const res = await call('front', 'POST', '/walk-ins', { branchId: MAIN, patientId: P2, kind: 'in_clinic' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ walkIn: true, status: 'checked_in', staffId: null });
    expect(res.json().queueNumber).toBeGreaterThan(0);
  });

  it('cancels and marks no-shows, and refuses steps out of order', async () => {
    const a = await book({ startsAt: at(7, '09:00'), endsAt: at(7, '09:30') });
    expect((await call('front', 'POST', `/appointments/${a.id}/check-in`)).json().error).toMatch(/only on the day/);
    expect((await call('front', 'POST', `/appointments/${a.id}/no-show`)).json().status).toBe('no_show');
    expect((await call('front', 'POST', `/appointments/${a.id}/cancel`)).json().error).toMatch(/cannot go from no_show/);
  });

  it('logs the queue with names', async () => {
    const before = logged('queue');
    await call('front', 'GET', `/queue?branchId=${MAIN}`);
    expect(logged('queue')).toBe(before + 1);
  });
});

describe('leave and blocked time', () => {
  it('a practitioner enters their own leave and sees the bookings it covers', async () => {
    const a = await book({ startsAt: at(8, '10:00'), endsAt: at(8, '10:30') });
    const res = await call('pract', 'POST', '/blocked-times', { staffId: id('pract'), kind: 'leave', startsAt: at(8, '00:00'), endsAt: at(9, '00:00') });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().clashes.map((c: { id: string }) => c.id)).toEqual([a.id]);
    const blocked = await call('front', 'POST', '/appointments', booking({ patientId: P2, startsAt: at(8, '11:00'), endsAt: at(8, '11:30') }));
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error).toMatch(/That time is blocked/);
    const list = await call('ther', 'GET', `/blocked-times?from=${dayOf(8)}&to=${dayOf(8)}`);
    expect(list.json().blockedTimes).toHaveLength(1);
    const lifted = await call('pract', 'PATCH', `/blocked-times/${res.json().blockedTime.id}`, { status: 'cancelled' });
    expect(lifted.json().status).toBe('cancelled');
  });

  it('therapists enter only their own leave', async () => {
    const own = await call('ther', 'POST', '/blocked-times', { staffId: id('ther'), kind: 'leave', startsAt: at(9, '09:00'), endsAt: at(9, '10:00') });
    expect(own.statusCode).toBe(201);
    const other = await call('ther', 'POST', '/blocked-times', { staffId: id('pract'), kind: 'leave', startsAt: at(9, '09:00'), endsAt: at(9, '10:00') });
    expect(other.statusCode).toBe(403);
    const frontLeave = await call('front', 'POST', '/blocked-times', { staffId: id('pract'), kind: 'leave', startsAt: at(9, '11:00'), endsAt: at(9, '12:00') });
    expect(frontLeave.statusCode).toBe(201);
    const change = await call('ther', 'PATCH', `/blocked-times/${frontLeave.json().blockedTime.id}`, { status: 'cancelled' });
    expect(change.statusCode).toBe(403);
    expect((await call('front', 'POST', '/blocked-times', { kind: 'leave', startsAt: at(9, '09:00'), endsAt: at(9, '10:00') })).statusCode).toBe(400);
  });
});

describe('nothing is deleted', () => {
  it('has no delete routes', async () => {
    const a = await book({ startsAt: at(10, '09:00'), endsAt: at(10, '09:30') });
    expect((await call('admin', 'DELETE', `/appointments/${a.id}`)).statusCode).toBe(404);
  });
});
