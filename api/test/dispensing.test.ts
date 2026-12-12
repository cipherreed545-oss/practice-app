// Clinic suite step 3c: dispensing from verified prescriptions through the API (migration 022).
// Practice X has a verified visit with three prescription rows and a draft visit; practice B must
// never see or touch them. Dummy data only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const X = 'f3c00000-0000-0000-0000-00000000000f';
const MAIN = 'f3c00000-0000-0000-0000-0000000000c1';
const SECOND = 'f3c00000-0000-0000-0000-0000000000c2';
const MED = { vati: 'f3c00000-0000-0000-0000-0000000000d1', churna: 'f3c00000-0000-0000-0000-0000000000d2' };
const PATIENT = 'f3c00000-0000-0000-0000-0000000000e1';
const VISIT = 'f3c00000-0000-0000-0000-0000000000f1';
const DRAFT = 'f3c00000-0000-0000-0000-0000000000f2';
const PEOPLE = {
  admin: ['f3c00000-0000-0000-0000-0000000000a1', '{admin}'],
  pharm: ['f3c00000-0000-0000-0000-0000000000a2', '{pharmacist}'],
  pract: ['f3c00000-0000-0000-0000-0000000000a3', '{practitioner}'],
  entry: ['f3c00000-0000-0000-0000-0000000000a4', '{data_entry}'],
  front: ['f3c00000-0000-0000-0000-0000000000a5', '{front_desk}'],
} as const;
type Who = keyof typeof PEOPLE | 'b_admin';
const DATA = {
  complaints: { chief: ['Secret complaint (dummy)'] },
  prescription: { items: [
    { medicine: 'Dummy vati', form: 'vati_tablet', dose: '1 tab', frequency: 'twice_daily', days: 10 },
    { medicine: 'dummy churna', form: 'churna', dose: '3 g', frequency: 'once_daily', days: null },
    { medicine: 'Not on the list (dummy)', form: 'other' },
  ] },
};

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = {} as Record<Who, string>;
const call = (who: Who, method: 'GET' | 'POST', path: string, payload?: object, org = X) =>
  t.app.inject({ method, url: `/api/practices/${org}${path}`, headers: bearer(tokens[who]), ...(payload ? { payload } : {}) });
const psql = (sql: string) => execFileSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql]).toString().trim();

beforeAll(async () => {
  const json = JSON.stringify(DATA).replaceAll("'", "''");
  const sql = ['set session_replication_role = replica;',
    `insert into organizations(id, name) values ('${X}', 'Practice X (dummy, dispensing tests)');`,
    `insert into branches(id, org_id, name, is_main) values ('${MAIN}', '${X}', 'Main branch', true), ('${SECOND}', '${X}', 'Second branch', false);`,
    `insert into formulary(id, org_id, name) values ('${MED.vati}', '${X}', 'Dummy vati'), ('${MED.churna}', '${X}', 'Dummy churna');`,
    `insert into patients(id, org_id, code) values ('${PATIENT}', '${X}', 'X-001');`,
    `insert into patient_identity values ('${PATIENT}', '${X}', 'Dummy Person X1', '000', 'x');`,
    `insert into visits(id, org_id, patient_id, visit_date, visit_type, status, schema_version, data, branch_id) values
       ('${VISIT}', '${X}', '${PATIENT}', today_in_india() - 2, 'follow_up', 'verified', '1.0', '${json}', '${MAIN}'),
       ('${DRAFT}', '${X}', '${PATIENT}', today_in_india() - 1, 'follow_up', 'draft', '1.0', '${json}', '${MAIN}');`];
  for (const [name, [id, roles]] of Object.entries(PEOPLE)) {
    sql.push(`insert into users(id, email) values ('${id}', 'dispense.${name}@example.test');`);
    sql.push(`insert into memberships(user_id, org_id, roles) values ('${id}', '${X}', '${roles}');`);
    sql.push(`insert into practice_staff(org_id, user_id, display_name) values ('${X}', '${id}', 'X ${name} (dummy)');`);
  }
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql.join('\n')]);
  t = await devApp();
  for (const [name, [id]] of Object.entries(PEOPLE)) tokens[name as Who] = await t.loginAs(id);
  tokens.b_admin = await t.login('b_admin');
  const stock = [
    { batchNo: 'V-OLD', expiresOn: '2020-01-31', quantity: 40 },
    { batchNo: 'V-LATE', expiresOn: '2031-06-30', quantity: 100 },
    { batchNo: 'V-EARLY', expiresOn: '2029-01-31', quantity: 8 },
  ];
  for (const s of stock) {
    const r = await call('pharm', 'POST', '/stock/receive', { branchId: MAIN, medicineId: MED.vati, unit: 'tablet', ...s });
    expect(r.statusCode, r.body).toBe(201);
  }
});
afterAll(() => t.close());

describe('the list of prescriptions to dispense', () => {
  it('shows a pharmacist verified prescriptions with the patient code and nothing else from the visit', async () => {
    const res = await call('pharm', 'GET', `/dispensing?branchId=${MAIN}`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.prescriptions.map((p: { visitId: string }) => p.visitId)).toEqual([VISIT]);
    expect(body.prescriptions[0]).toMatchObject({ patientCode: 'X-001', branchId: MAIN });
    expect(body.prescriptions[0].rows[0]).toMatchObject({ item: 0, medicine: 'Dummy vati', medicineId: MED.vati, unit: 'tablet',
      dose: '1 tab', days: 10, dispensed: 0, usable: 108 });
    expect(body.prescriptions[0].rows[2]).toMatchObject({ medicine: 'Not on the list (dummy)', medicineId: null, usable: 0 });
    expect(res.body).not.toContain('Secret complaint');
    expect(res.body).not.toContain('Dummy Person');
    expect(psql(`select count(*) from access_log where org_id = '${X}' and kind = 'prescriptions' and user_id = '${PEOPLE.pharm[0]}'`)).not.toBe('0');
  });

  it('is not for data entry, front desk or another practice', async () => {
    for (const who of ['entry', 'front'] as const) {
      expect((await call(who, 'GET', `/dispensing?branchId=${MAIN}`)).statusCode).toBe(403);
      expect((await call(who, 'GET', `/visits/${VISIT}/dispensing`)).statusCode).toBe(403);
    }
    expect((await call('b_admin', 'GET', `/dispensing?branchId=${MAIN}`)).statusCode).toBe(404);
  });
});

describe('dispensing', () => {
  it('takes the batch that expires first, skips expired stock and records it against the visit', async () => {
    const res = await call('pharm', 'POST', `/visits/${VISIT}/dispense`, { item: 0, branchId: MAIN, quantity: 20 });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.movements.map((m: { batchNo: string; quantity: number }) => [m.batchNo, m.quantity])).toEqual([['V-EARLY', 8], ['V-LATE', 12]]);
    expect(body.prescription.rows[0]).toMatchObject({ dispensed: 20, usable: 88 });
    const stock = (await call('pharm', 'GET', `/stock?branchId=${MAIN}`)).json();
    expect(stock.batches.find((b: { batchNo: string }) => b.batchNo === 'V-OLD').onHand).toBe(40);
  });

  it('refuses more than the usable stock, a draft visit, a row without a medicine in the list', async () => {
    const tooMuch = await call('pharm', 'POST', `/visits/${VISIT}/dispense`, { item: 0, branchId: MAIN, quantity: 89 });
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.json().error).toContain('Not enough usable stock of Dummy vati at this branch: 88 tablet left');
    expect((await call('pharm', 'POST', `/visits/${DRAFT}/dispense`, { item: 0, branchId: MAIN, quantity: 1 })).statusCode).toBe(404);
    const notListed = await call('pharm', 'POST', `/visits/${VISIT}/dispense`, { item: 2, branchId: MAIN, quantity: 1 });
    expect(notListed.statusCode).toBe(400);
    expect(notListed.json().error).toContain('not in the practice');
    const otherBranch = await call('pharm', 'POST', `/visits/${VISIT}/dispense`, { item: 0, branchId: SECOND, quantity: 1 });
    expect(otherBranch.json().error).toContain('Not enough usable stock');
  });

  it('lets a practitioner dispense but not data entry or another practice', async () => {
    expect((await call('pract', 'POST', `/visits/${VISIT}/dispense`, { item: 0, branchId: MAIN, quantity: 1 })).statusCode).toBe(200);
    expect((await call('entry', 'POST', `/visits/${VISIT}/dispense`, { item: 0, branchId: MAIN, quantity: 1 })).statusCode).toBe(403);
    expect((await call('b_admin', 'POST', `/visits/${VISIT}/dispense`, { item: 0, branchId: MAIN, quantity: 1 })).statusCode).toBe(404);
  });

  it('puts a mistake right by returning stock to the same batch, never more than was given', async () => {
    const v = (await call('pharm', 'GET', `/visits/${VISIT}/dispensing`)).json();
    const late = v.movements.find((m: { batchNo: string; kind: string }) => m.batchNo === 'V-LATE' && m.kind === 'dispensed');
    expect(late.returnable).toBe(12);
    const noNote = await call('pharm', 'POST', `/dispensing/movements/${late.id}/return`, { quantity: 2 });
    expect(noNote.statusCode).toBe(400);
    const tooMany = await call('pharm', 'POST', `/dispensing/movements/${late.id}/return`, { quantity: 99, note: 'Counted wrong' });
    expect(tooMany.statusCode).toBe(400);
    const res = await call('pharm', 'POST', `/dispensing/movements/${late.id}/return`, { quantity: 2, note: 'Counted wrong' });
    expect(res.statusCode, res.body).toBe(200);
    const after = res.json();
    expect(after.movements.at(-1)).toMatchObject({ kind: 'returned', batchNo: 'V-LATE', quantity: 2, note: 'Counted wrong' });
    expect(after.prescription.rows[0].dispensed).toBe(19);
    const history = (await call('pharm', 'GET', `/stock/batches/${late.batchId}/movements`)).json();
    expect(history.movements.filter((m: { visitId: string | null }) => m.visitId === VISIT).map((m: { kind: string }) => m.kind))
      .toEqual(['dispensed', 'dispensed', 'returned']);
  });
});
