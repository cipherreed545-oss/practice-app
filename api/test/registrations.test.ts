// Clinic suite step 1c: practitioner registration (migration 014). Practice S has its own people so
// changes here never touch other tests. Only the platform owner marks a registration checked; that is
// done here with psql as the owner, as scripts/aws_db_task.py does. Dummy people and numbers only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const S = 'f1c00000-0000-0000-0000-00000000000f';
const PEOPLE = {
  boss: ['f1c00000-0000-0000-0000-0000000000a1', '{admin,practitioner}'],
  doc: ['f1c00000-0000-0000-0000-0000000000a2', '{practitioner}'],
  guest: ['f1c00000-0000-0000-0000-0000000000a3', '{visiting_practitioner}'],
  entry: ['f1c00000-0000-0000-0000-0000000000a4', '{data_entry}'],
  front: ['f1c00000-0000-0000-0000-0000000000a5', '{front_desk}'],
} as const;
type Who = keyof typeof PEOPLE;
const id = (who: Who) => PEOPLE[who][0];
const PATIENT = 'f1c00000-0000-0000-0000-0000000000b1';
const NEEDED = /registration has been checked/;

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = {} as Record<Who, string>;
const call = (who: Who, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, payload?: object) =>
  t.app.inject({ method, url: `/api/practices/${S}${path}`, headers: bearer(tokens[who]), ...(payload ? { payload } : {}) });

function asOwner(sql: string) {
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql], { env: { ...process.env, PGUSER: 'migrator' }, stdio: 'pipe' });
}
const check = (who: Who, number: string, until: string) =>
  asOwner(`select check_registration('${S}', '${id(who)}', '${number}', '${until}', 'Checked on the dummy council site')`);

let day = 0;
async function draft() {
  day += 1;
  const res = await call('entry', 'POST', `/patients/${PATIENT}/visits`, {
    visitDate: `2023-02-${String(day).padStart(2, '0')}`, visitType: 'follow_up', entryMode: 'historical', schemaVersion: '2.0',
    data: { complaints: { items: [{ complaint: 'cough' }] } },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().visit as { id: string; version: string };
}
const verify = async (who: Who) => {
  const v = await draft();
  return call(who, 'POST', `/visits/${v.id}/verify`, { version: v.version });
};
const details = (number: string, validUntil = '2030-03-31') => ({ council: 'Dummy State Council of Ayurveda', registrationNumber: number, validUntil });

beforeAll(async () => {
  const sql = [`insert into organizations(id, name) values ('${S}', 'Practice S (dummy, registration tests)') on conflict do nothing;`,
    `insert into branches(org_id, name, is_main) values ('${S}', 'Main branch', true) on conflict do nothing;`];
  for (const [name, [uid, roles]] of Object.entries(PEOPLE)) {
    sql.push(`insert into users(id, email) values ('${uid}', 's.${name}@example.test') on conflict do nothing;`);
    sql.push(`insert into memberships(user_id, org_id, roles) values ('${uid}', '${S}', '${roles}') on conflict do nothing;`);
    sql.push(`insert into practice_staff(org_id, user_id, display_name) values ('${S}', '${uid}', 'S ${name} (dummy)') on conflict do nothing;`);
  }
  sql.push(`insert into patients(id, org_id, code) values ('${PATIENT}', '${S}', 'S-001') on conflict do nothing;`);
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql.join('\n')]);
  t = await devApp();
  for (const [name, [uid]] of Object.entries(PEOPLE)) tokens[name as Who] = await t.loginAs(uid);
});
afterAll(() => t.close());

describe('practitioner registration', () => {
  it('stops a practitioner with no registration from verifying', async () => {
    const res = await verify('doc');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(NEEDED);
    const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(tokens.doc) });
    expect(me.json().practices).toEqual([{ id: S, name: 'Practice S (dummy, registration tests)', roles: ['practitioner'], registration: null }]);
  });

  it('lets a practitioner enter their own, which still needs the owner to check it', async () => {
    const res = await call('doc', 'PUT', `/registrations/${id('doc')}`, details(' ayu  12345 '));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ userId: id('doc'), registrationNumber: 'AYU 12345', status: 'not_checked', checkedAt: null });
    expect((await verify('doc')).statusCode).toBe(403);

    check('doc', 'AYU 12345', '2030-03-31');
    const ok = await verify('doc');
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().status).toBe('verified');
    const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(tokens.doc) });
    expect(me.json().practices[0].registration).toBe('checked');
  });

  it('needs a new check once the details change, and the owner must match them', async () => {
    expect((await call('boss', 'PUT', `/registrations/${id('guest')}`, details('VIS-9'))).statusCode).toBe(200);
    expect(() => check('guest', 'VIS-8', '2030-03-31')).toThrow();
    check('guest', 'VIS-9', '2030-03-31');
    expect((await verify('guest')).statusCode).toBe(200);
    const changed = await call('guest', 'PUT', `/registrations/${id('guest')}`, details('VIS-9', '2031-03-31'));
    expect(changed.json()).toMatchObject({ status: 'not_checked', checkedAt: null });
    expect((await verify('guest')).statusCode).toBe(403);
  });

  it('does not let anyone in the practice check a registration, the admin included', async () => {
    expect((await call('boss', 'PUT', `/registrations/${id('boss')}`, details('BOSS-1'))).statusCode).toBe(200);
    expect((await verify('boss')).statusCode).toBe(403);
    expect((await call('boss', 'PUT', `/registrations/${id('boss')}`, { ...details('BOSS-1'), checkedAt: new Date().toISOString() })).statusCode).toBe(400);
  });

  it('shows an expired registration as expired and stops verifying', async () => {
    check('boss', 'BOSS-1', '2030-03-31');
    expect((await verify('boss')).statusCode).toBe(200);
    expect((await call('boss', 'PUT', `/registrations/${id('boss')}`, details('BOSS-1', '2020-01-31'))).statusCode).toBe(200);
    asOwner(`select check_registration('${S}', '${id('boss')}', 'BOSS-1', '2020-01-31', 'Old one, checked for the test')`);
    const list = (await call('boss', 'GET', '/registrations')).json().registrations as { userId: string; status: string }[];
    expect(list.find((r) => r.userId === id('boss'))?.status).toBe('expired');
    const res = await verify('boss');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(NEEDED);
  });

  it('shows admins everyone and practitioners only their own', async () => {
    const all = (await call('boss', 'GET', '/registrations')).json().registrations as { userId: string }[];
    expect(all.map((r) => r.userId).sort()).toEqual([id('boss'), id('doc'), id('guest')].sort());
    const own = (await call('doc', 'GET', '/registrations')).json().registrations as { userId: string }[];
    expect(own.map((r) => r.userId)).toEqual([id('doc')]);
    expect((await call('entry', 'GET', '/registrations')).json().registrations).toEqual([]);
  });

  it('lets only admins enter someone else, and nobody enter one for a person outside the practice', async () => {
    for (const who of ['doc', 'entry', 'front'] as const) {
      const res = await call(who, 'PUT', `/registrations/${id('guest')}`, details('X-1'));
      expect(res.statusCode, who).toBe(403);
    }
    expect((await call('entry', 'PUT', `/registrations/${id('entry')}`, details('X-2'))).statusCode).toBe(403);
    expect((await call('boss', 'PUT', '/registrations/a1000000-0000-0000-0000-000000000002', details('X-3'))).statusCode).toBe(404);
    const other = await t.app.inject({ method: 'GET', url: `/api/practices/${DEV_PRACTICES.A}/registrations`, headers: bearer(tokens.boss) });
    expect(other.statusCode).toBe(404);
  });

  it('refuses details the council would not have issued', async () => {
    for (const bad of [details(''), details('X'.repeat(51)), details('OK-1', '1999-12-31'), { ...details('OK-1'), council: ' ' }]) {
      expect((await call('boss', 'PUT', `/registrations/${id('doc')}`, bad)).statusCode).toBe(400);
    }
  });
});
