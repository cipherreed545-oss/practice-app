// Clinic suite step 1a: more roles and more than one role per person (migration 012). Practice R has
// one person per role and an owner who is admin and practitioner. The API answers with plain 403s; the
// database refuses the same things underneath. Dummy people and practices only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES, ROLES, can, rolesFor } from '@practice/shared';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const R = 'f1a00000-0000-0000-0000-00000000000f';
const PEOPLE = {
  owner: ['f1a00000-0000-0000-0000-0000000000a1', '{admin,practitioner}'],
  front: ['f1a00000-0000-0000-0000-0000000000a2', '{front_desk}'],
  ther: ['f1a00000-0000-0000-0000-0000000000a3', '{therapist}'],
  pharm: ['f1a00000-0000-0000-0000-0000000000a4', '{pharmacist}'],
  visit: ['f1a00000-0000-0000-0000-0000000000a5', '{visiting_practitioner}'],
  entry: ['f1a00000-0000-0000-0000-0000000000a6', '{data_entry}'],
} as const;
type Who = keyof typeof PEOPLE;
const PATIENT = 'f1a00000-0000-0000-0000-0000000000b1';

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = {} as Record<Who, string>;

const call = (who: Who, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, payload?: object) =>
  t.app.inject({ method, url: `/api/practices/${R}${path}`, headers: bearer(tokens[who]), ...(payload ? { payload } : {}) });

beforeAll(async () => {
  const sql = [`insert into organizations(id, name) values ('${R}', 'Practice R (dummy, roles tests)') on conflict do nothing;`];
  for (const [name, [id, roles]] of Object.entries(PEOPLE)) {
    sql.push(`insert into users(id, email) values ('${id}', 'r.${name}@example.test') on conflict do nothing;`);
    sql.push(`insert into memberships(user_id, org_id, roles) values ('${id}', '${R}', '${roles}') on conflict do nothing;`);
    sql.push(`insert into practice_staff(org_id, user_id, display_name) values ('${R}', '${id}', 'R ${name} (dummy)') on conflict do nothing;`);
  }
  sql.push(`insert into patients(id, org_id, code) values ('${PATIENT}', '${R}', 'R-001') on conflict do nothing;`);
  sql.push(`insert into patient_identity(patient_id, org_id, full_name) values ('${PATIENT}', '${R}', 'Dummy Person R1') on conflict do nothing;`);
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql.join('\n')]);
  t = await devApp();
  for (const [name, [id]] of Object.entries(PEOPLE)) tokens[name as Who] = await t.loginAs(id);
});
afterAll(() => t.close());

describe('the shared role groups', () => {
  it('give every ability to at least one role, and every role something to do', () => {
    for (const r of ROLES) expect(can([r], 'clinical') || can([r], 'identity') || r === 'therapist' || r === 'pharmacist').toBe(true);
    expect(rolesFor('verify')).toEqual(['practitioner', 'visiting_practitioner']);
    expect(can(['data_entry', 'front_desk'], 'identity')).toBe(true);
    expect(can([], 'clinical')).toBe(false);
  });
});

describe('what /api/me says', () => {
  it('lists every role the person holds', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(tokens.owner) });
    expect(res.json().practices).toEqual([{ id: R, name: 'Practice R (dummy, roles tests)', roles: ['admin', 'practitioner'], registration: null }]);
  });
});

describe('front desk', () => {
  it('sees patients with names, can add a patient and their details, but no visits or scans', async () => {
    expect((await call('front', 'GET', '/patients')).json().patients[0]).toMatchObject({ code: 'R-001', hasIdentity: true });
    expect((await call('front', 'GET', `/patients/${PATIENT}/identity`)).json()).toMatchObject({ fullName: 'Dummy Person R1' });
    const added = await call('front', 'POST', '/patients', { code: 'R-FD1' });
    expect(added.statusCode, added.body).toBe(201);
    const id = added.json().id as string;
    expect((await call('front', 'PUT', `/patients/${id}/identity`, { fullName: 'Dummy Front Desk Patient' })).statusCode).toBe(200);
    for (const path of [`/patients/${PATIENT}/timeline`, `/patients/${PATIENT}/scans`]) {
      const res = await call('front', 'GET', path);
      expect(res.statusCode, path).toBe(403);
      expect(res.json().error).toMatch(/practitioners, admins and data entry only/);
    }
    expect((await call('front', 'GET', '/review-queue')).statusCode).toBe(403);
    expect((await call('front', 'POST', `/patients/${PATIENT}/consents`,
      { purpose: 'care_record', status: 'given', givenBy: 'patient', noticeVersion: 'draft-2026-11' })).statusCode).toBe(403);
  });
});

describe.each(['ther', 'pharm'] as const)('%s', (who) => {
  it('sees patient codes, staff names and medicines only', async () => {
    expect((await call(who, 'GET', '/patients')).json().patients[0]).toMatchObject({ code: 'R-001', hasIdentity: null });
    expect((await call(who, 'GET', '/staff')).statusCode).toBe(200);
    expect((await call(who, 'GET', '/formulary')).statusCode).toBe(200);
    for (const [method, path] of [['GET', `/patients/${PATIENT}/identity`], ['GET', `/patients/${PATIENT}/timeline`],
      ['GET', `/patients/${PATIENT}/scans`], ['GET', '/review-queue'], ['GET', '/members'], ['GET', '/access-log']] as const) {
      expect((await call(who, method, path)).statusCode, path).toBe(403);
    }
    const add = await call(who, 'POST', '/patients', { code: `R-${who.toUpperCase()}1` });
    expect(add.statusCode).toBe(403);
    expect(add.json().error).toBe('Your role cannot add patients.');
    expect((await call(who, 'POST', '/formulary', { names: [`Not allowed ${who}`] })).statusCode).toBe(403);
  });
});

describe('visiting practitioner', () => {
  it('works with clinical records and identity but does not manage the medicine list', async () => {
    expect((await call('visit', 'GET', `/patients/${PATIENT}/timeline`)).statusCode).toBe(200);
    expect((await call('visit', 'GET', `/patients/${PATIENT}/identity`)).statusCode).toBe(200);
    expect((await call('visit', 'GET', '/review-queue')).statusCode).toBe(200);
    expect((await call('visit', 'POST', '/formulary', { names: ['Not allowed visiting'] })).statusCode).toBe(403);
  });
});

describe('an owner who is admin and practitioner', () => {
  it('manages people and sees the review queue', async () => {
    expect((await call('owner', 'GET', '/members')).statusCode).toBe(200);
    expect((await call('owner', 'GET', '/review-queue')).statusCode).toBe(200);
    expect((await call('owner', 'GET', '/access-log')).statusCode).toBe(200);
  });

  it('gives someone several roles, stored in a fixed order, and takes them away again', async () => {
    const [ther] = PEOPLE.ther;
    const res = await call('owner', 'PATCH', `/members/${ther}`, { roles: ['front_desk', 'therapist'] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().roles).toEqual(['front_desk', 'therapist'].sort((a, b) => ROLES.indexOf(a as never) - ROLES.indexOf(b as never)));
    expect((await call('ther', 'GET', `/patients/${PATIENT}/identity`)).statusCode).toBe(200);
    expect((await call('owner', 'PATCH', `/members/${ther}`, { roles: ['therapist'] })).json().roles).toEqual(['therapist']);
    expect((await call('ther', 'GET', `/patients/${PATIENT}/identity`)).statusCode).toBe(403);
  });

  it('refuses empty, repeated or unknown roles', async () => {
    const [entry] = PEOPLE.entry;
    for (const roles of [[], ['admin', 'admin'], ['owner']]) {
      expect((await call('owner', 'PATCH', `/members/${entry}`, { roles })).statusCode, JSON.stringify(roles)).toBe(400);
    }
    expect((await call('owner', 'POST', '/members', { email: 'r.new@example.test', displayName: 'X', role: 'admin' })).statusCode).toBe(400);
  });

  it('cannot leave the practice without an admin', async () => {
    const [owner] = PEOPLE.owner;
    const res = await call('owner', 'PATCH', `/members/${owner}`, { roles: ['practitioner'] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/at least one admin/);
  });
});

describe('isolation', () => {
  it('gives nobody in practice R anything of practice A', async () => {
    for (const who of Object.keys(PEOPLE) as Who[]) {
      const res = await t.app.inject({ method: 'GET', url: `/api/practices/${DEV_PRACTICES.A}/patients`, headers: bearer(tokens[who]) });
      expect(res.statusCode, who).toBe(404);
    }
  });
});
