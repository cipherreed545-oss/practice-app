// Clinic suite step 4b: billing through the API (migration 050). Practice Y has a main branch with a
// GSTIN and invoice prefix, a second branch without, a patient with a finished consultation and a
// dispensed medicine. Practice B must never see or touch any of it. Dummy data only. GST rates are the
// unconfirmed placeholders in the migration (consultation exempt, medicines 5%).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lineAmounts } from '@practice/shared';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const Y = 'f4b00000-0000-0000-0000-00000000000f';
const MAIN = 'f4b00000-0000-0000-0000-0000000000c1';
const SECOND = 'f4b00000-0000-0000-0000-0000000000c2';
const MED = 'f4b00000-0000-0000-0000-0000000000d1';
const PATIENT = 'f4b00000-0000-0000-0000-0000000000e1';
const OTHER_PATIENT = 'f4b00000-0000-0000-0000-0000000000e2';
const VISIT = 'f4b00000-0000-0000-0000-0000000000f1';
const APPT = 'f4b00000-0000-0000-0000-0000000000b1';
const BOOKED = 'f4b00000-0000-0000-0000-0000000000b2';
const PEOPLE = {
  admin: ['f4b00000-0000-0000-0000-0000000000a1', '{admin}'],
  pharm: ['f4b00000-0000-0000-0000-0000000000a2', '{pharmacist}'],
  pract: ['f4b00000-0000-0000-0000-0000000000a3', '{practitioner}'],
  entry: ['f4b00000-0000-0000-0000-0000000000a4', '{data_entry}'],
  front: ['f4b00000-0000-0000-0000-0000000000a5', '{front_desk}'],
  therapist: ['f4b00000-0000-0000-0000-0000000000a6', '{therapist}'],
} as const;
type Who = keyof typeof PEOPLE | 'b_admin';
const DATA = { prescription: { items: [{ medicine: 'Dummy arishta', form: 'arishta', dose: '15 ml', frequency: 'twice_daily', days: 7 }] } };

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = {} as Record<Who, string>;
const call = (who: Who, method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object, org = Y) =>
  t.app.inject({ method, url: `/api/practices/${org}${path}`, headers: bearer(tokens[who]), ...(payload ? { payload } : {}) });
const psql = (sql: string) => execFileSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql]).toString().trim();
const ITEMS: Record<string, string> = {};

beforeAll(async () => {
  const json = JSON.stringify(DATA).replaceAll("'", "''");
  const start = "(today_in_india() + time '10:00') at time zone 'Asia/Kolkata'";
  const sql = ['set session_replication_role = replica;',
    `insert into organizations(id, name) values ('${Y}', 'Practice Y (dummy, billing tests)');`,
    `insert into branches(id, org_id, name, is_main) values ('${MAIN}', '${Y}', 'Main branch', true), ('${SECOND}', '${Y}', 'Second branch', false);`,
    `insert into formulary(id, org_id, name) values ('${MED}', '${Y}', 'Dummy arishta');`,
    `insert into patients(id, org_id, code) values ('${PATIENT}', '${Y}', 'Y-001'), ('${OTHER_PATIENT}', '${Y}', 'Y-002');`,
    `insert into patient_identity values ('${PATIENT}', '${Y}', 'Dummy Person Y1', '000', 'y');`,
    `insert into visits(id, org_id, patient_id, visit_date, visit_type, status, schema_version, data, branch_id) values
       ('${VISIT}', '${Y}', '${PATIENT}', today_in_india(), 'follow_up', 'verified', '1.0', '${json}', '${MAIN}');`];
  for (const [name, [id, roles]] of Object.entries(PEOPLE)) {
    sql.push(`insert into users(id, email) values ('${id}', 'billing.${name}@example.test');`);
    sql.push(`insert into memberships(user_id, org_id, roles) values ('${id}', '${Y}', '${roles}');`);
    sql.push(`insert into practice_staff(org_id, user_id, display_name) values ('${Y}', '${id}', 'Y ${name} (dummy)');`);
  }
  sql.push(`insert into appointments(id, org_id, branch_id, patient_id, kind, walk_in, staff_id, starts_at, ends_at, status) values
    ('${APPT}', '${Y}', '${MAIN}', '${PATIENT}', 'in_clinic', true, '${PEOPLE.pract[0]}', ${start}, ${start} + interval '30 minutes', 'done'),
    ('${BOOKED}', '${Y}', '${MAIN}', '${PATIENT}', 'in_clinic', true, '${PEOPLE.pract[0]}', ${start} + interval '1 hour', ${start} + interval '90 minutes', 'booked');`);
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql.join('\n')]);
  t = await devApp();
  for (const [name, [id]] of Object.entries(PEOPLE)) tokens[name as Who] = await t.loginAs(id);
  tokens.b_admin = await t.login('b_admin');
  // The main branch charges GST.
  const br = await call('admin', 'PATCH', `/branches/${MAIN}`, { invoicePrefix: 'YM', gstin: '27ABCDE1234F1Z5' });
  expect(br.statusCode, br.body).toBe(200);
  // Stock, then dispense 10 of the prescribed medicine.
  const rec = await call('pharm', 'POST', '/stock/receive',
    { branchId: MAIN, medicineId: MED, unit: 'bottle', batchNo: 'A-1', expiresOn: '2031-01-31', quantity: 50 });
  expect(rec.statusCode, rec.body).toBe(201);
  const dis = await call('pharm', 'POST', `/visits/${VISIT}/dispense`, { item: 0, branchId: MAIN, quantity: 10 });
  expect(dis.statusCode, dis.body).toBe(200);
});
afterAll(() => t.close());

describe('the price list', () => {
  it('lets an admin add consultations, medicines and packages, and shows the placeholder GST rates', async () => {
    const add = async (body: object) => {
      const r = await call('admin', 'POST', '/billing-items', body);
      expect(r.statusCode, r.body).toBe(201);
      return r.json();
    };
    ITEMS.consult = (await add({ kind: 'consultation', name: 'Consultation', pricePaise: 50000 })).id;
    const med = await add({ kind: 'medicine', medicineId: MED, pricePaise: 18000 });
    expect(med).toMatchObject({ kind: 'medicine', name: 'Dummy arishta', medicineId: MED, sessions: null, active: true });
    ITEMS.med = med.id;
    ITEMS.pack = (await add({ kind: 'package', name: 'Seven day package', pricePaise: 2100000, sessions: 7 })).id;
    const list = (await call('front', 'GET', '/billing-items')).json();
    expect(list.items.map((i: { name: string }) => i.name)).toEqual(['Consultation', 'Dummy arishta', 'Seven day package']);
    expect(list.rates.find((r: { category: string }) => r.category === 'medicine')).toMatchObject({ rateBp: 500, confirmed: false });
  });

  it('refuses a duplicate, a medicine not in the list, and sessions on anything but a package', async () => {
    expect((await call('admin', 'POST', '/billing-items', { kind: 'consultation', name: 'consultation', pricePaise: 1 })).statusCode).toBe(409);
    expect((await call('admin', 'POST', '/billing-items', { kind: 'medicine', pricePaise: 1 })).statusCode).toBe(400);
    expect((await call('admin', 'POST', '/billing-items', { kind: 'other', name: 'Oil', pricePaise: 1, sessions: 2 })).statusCode).toBe(400);
  });

  it('is changed only by admins, and a retired item drops off the list', async () => {
    expect((await call('front', 'POST', '/billing-items', { kind: 'other', name: 'Oil', pricePaise: 100 })).statusCode).toBe(403);
    expect((await call('pract', 'PATCH', `/billing-items/${ITEMS.consult}`, { pricePaise: 1 })).statusCode).toBe(403);
    const oil = (await call('admin', 'POST', '/billing-items', { kind: 'other', name: 'Oil', pricePaise: 100 })).json();
    const retired = await call('admin', 'PATCH', `/billing-items/${oil.id}`, { active: false });
    expect(retired.json()).toMatchObject({ active: false });
    const names = (await call('admin', 'GET', '/billing-items')).json().items.map((i: { name: string }) => i.name);
    expect(names).not.toContain('Oil');
    const all = (await call('admin', 'GET', '/billing-items?includeRetired=true')).json().items.map((i: { name: string }) => i.name);
    expect(all).toContain('Oil');
  });

  it('is not for data entry, therapists or another practice', async () => {
    for (const who of ['entry', 'therapist'] as const) expect((await call(who, 'GET', '/billing-items')).statusCode).toBe(403);
    expect((await call('b_admin', 'GET', '/billing-items')).statusCode).toBe(404);
    expect((await call('b_admin', 'PATCH', `/billing-items/${ITEMS.consult}`, { pricePaise: 1 }, Y)).statusCode).toBe(404);
  });
});

describe('issuing an invoice', () => {
  it('lists what the patient can be billed for at the branch', async () => {
    const res = await call('front', 'GET', `/patients/${PATIENT}/billable?branchId=${MAIN}`);
    expect(res.statusCode, res.body).toBe(200);
    const b = res.json();
    expect(b.patientCode).toBe('Y-001');
    expect(b.billable).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'appointment', appointmentId: APPT, appointmentKind: 'in_clinic' }),
      expect.objectContaining({ source: 'dispensed', visitId: VISIT, prescriptionItem: 0, medicine: 'Dummy arishta', quantity: 10, itemId: ITEMS.med }),
    ]));
    expect(b.billable.map((x: { appointmentId: string | null }) => x.appointmentId)).not.toContain(BOOKED);
    expect((await call('front', 'GET', `/patients/${PATIENT}/billable?branchId=${SECOND}`)).json().billable).toEqual([]);
  });

  it('issues a tax invoice with the right GST and a branch number, from the visit and the dispensed medicine', async () => {
    const res = await call('front', 'POST', '/invoices', {
      branchId: MAIN, patientId: PATIENT, note: 'Paid at the counter (dummy)',
      lines: [
        { itemId: ITEMS.consult, appointmentId: APPT },
        { itemId: ITEMS.med, quantity: 2, visitId: VISIT, prescriptionItem: 0 },
      ],
    });
    expect(res.statusCode, res.body).toBe(201);
    const inv = res.json();
    expect(inv.number).toMatch(/^YM\/\d{6}\/1$/);
    expect(inv).toMatchObject({
      documentType: 'tax_invoice', gstin: '27ABCDE1234F1Z5', branchName: 'Main branch', patientCode: 'Y-001',
      patientName: 'Dummy Person Y1', gstConfirmed: false, totalPaise: 86000, taxablePaise: 84286, cgstPaise: 857, sgstPaise: 857,
      paidPaise: 0, duePaise: 86000,
    });
    expect(inv.lines.map((l: { kind: string; gstRateBp: number; totalPaise: number }) => [l.kind, l.gstRateBp, l.totalPaise]))
      .toEqual([['consultation', 0, 50000], ['medicine', 500, 36000]]);
    // The shared preview arithmetic gives the same answer as the database.
    expect(lineAmounts(2, 18000, 0, 500)).toEqual({ taxable: 34286, cgst: 857, sgst: 857, total: 36000 });
    ITEMS.invoice = inv.id;
  });

  it('refuses billing a booking nobody came to, more medicine than was given, or the same visit twice', async () => {
    const booked = await call('front', 'POST', '/invoices', { branchId: MAIN, patientId: PATIENT, lines: [{ itemId: ITEMS.consult, appointmentId: BOOKED }] });
    expect(booked.statusCode).toBe(400);
    const tooMuch = await call('pharm', 'POST', '/invoices',
      { branchId: MAIN, patientId: PATIENT, lines: [{ itemId: ITEMS.med, quantity: 9, visitId: VISIT, prescriptionItem: 0 }] });
    expect(tooMuch.statusCode).toBe(400);
    const twice = await call('front', 'POST', '/invoices', { branchId: MAIN, patientId: PATIENT, lines: [{ itemId: ITEMS.consult, appointmentId: APPT }] });
    expect(twice.statusCode).toBe(400);
    const wrongPatient = await call('front', 'POST', '/invoices', { branchId: MAIN, patientId: OTHER_PATIENT, lines: [{ itemId: ITEMS.consult, appointmentId: APPT }] });
    expect(wrongPatient.statusCode).toBe(400);
  });

  it('issues a bill of supply where the branch has no GSTIN, numbered separately', async () => {
    const res = await call('admin', 'POST', '/invoices', { branchId: SECOND, patientId: OTHER_PATIENT, lines: [{ itemId: ITEMS.pack }] });
    expect(res.statusCode, res.body).toBe(201);
    const inv = res.json();
    expect(inv).toMatchObject({ documentType: 'bill_of_supply', gstin: null, totalPaise: 2100000, cgstPaise: 0 });
    expect(inv.number).toMatch(/\/1$/);
    expect(inv.lines[0]).toMatchObject({ kind: 'package', sessions: 7 });
    ITEMS.package = inv.id;
  });

  it('is not for data entry, therapists or another practice', async () => {
    const body = { branchId: MAIN, patientId: PATIENT, lines: [{ itemId: ITEMS.consult }] };
    for (const who of ['entry', 'therapist'] as const) expect((await call(who, 'POST', '/invoices', body)).statusCode).toBe(403);
    expect((await call('b_admin', 'POST', '/invoices', body)).statusCode).toBe(404);
    expect((await call('b_admin', 'GET', `/invoices/${ITEMS.invoice}`)).statusCode).toBe(404);
    expect((await call('b_admin', 'GET', '/invoices')).statusCode).toBe(404);
  });
});

describe('reading invoices', () => {
  it('lists invoices with what is due, and logs the view', async () => {
    const res = await call('front', 'GET', `/invoices?patientId=${PATIENT}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().invoices.map((i: { id: string; duePaise: number }) => [i.id, i.duePaise])).toEqual([[ITEMS.invoice, 86000]]);
    expect(psql(`select count(*) from access_log where org_id = '${Y}' and kind = 'billing' and user_id = '${PEOPLE.front[0]}'`)).not.toBe('0');
  });

  it('shows a pharmacist the invoice without the patient name', async () => {
    const inv = (await call('pharm', 'GET', `/invoices/${ITEMS.invoice}`)).json();
    expect(inv.patientName).toBeNull();
    expect(inv.patientCode).toBe('Y-001');
  });

  it('refuses a period longer than 400 days', async () => {
    expect((await call('admin', 'GET', '/invoices?from=2024-01-01&to=2026-01-01')).statusCode).toBe(400);
    expect((await call('admin', 'GET', '/invoices?from=2026-02-01&to=2026-01-01')).statusCode).toBe(400);
  });
});

describe('payments, refunds and credit notes', () => {
  it('records part payments by cash and UPI until nothing is due', async () => {
    const cash = await call('front', 'POST', `/invoices/${ITEMS.invoice}/payments`, { method: 'cash', amountPaise: 50000 });
    expect(cash.statusCode, cash.body).toBe(200);
    expect(cash.json()).toMatchObject({ paidPaise: 50000, duePaise: 36000 });
    const upi = await call('pharm', 'POST', `/invoices/${ITEMS.invoice}/payments`, { method: 'upi', amountPaise: 36000, reference: 'UPI-REF-1' });
    expect(upi.json()).toMatchObject({ paidPaise: 86000, duePaise: 0 });
    expect(upi.json().payments.map((p: { method: string }) => p.method)).toEqual(['cash', 'upi']);
    const over = await call('front', 'POST', `/invoices/${ITEMS.invoice}/payments`, { method: 'card', amountPaise: 1 });
    expect(over.statusCode).toBe(400);
  });

  it('refuses a card number in the reference', async () => {
    const r = await call('admin', 'POST', `/invoices/${ITEMS.package}/payments`, { method: 'card', amountPaise: 100, reference: '4111111111111111' });
    expect(r.statusCode).toBe(400);
  });

  it('lets only admins issue a credit note, which takes the line off what is due', async () => {
    expect((await call('front', 'POST', `/invoices/${ITEMS.invoice}/credit-notes`, { positions: [1], reason: 'Returned' })).statusCode).toBe(403);
    const res = await call('admin', 'POST', `/invoices/${ITEMS.invoice}/credit-notes`, { positions: [1], reason: 'Bottles returned unopened' });
    expect(res.statusCode, res.body).toBe(200);
    const inv = res.json();
    expect(inv.creditNotes).toHaveLength(1);
    expect(inv.creditNotes[0]).toMatchObject({ totalPaise: 36000, cgstPaise: 857, reason: 'Bottles returned unopened' });
    expect(inv.creditNotes[0].number).toMatch(/^YM\/CN\d{6}\/1$/);
    expect(inv.lines[1].creditNoteId).toBe(inv.creditNotes[0].id);
    expect(inv).toMatchObject({ creditedPaise: 36000, duePaise: -36000 });
    expect((await call('admin', 'POST', `/invoices/${ITEMS.invoice}/credit-notes`, { positions: [1], reason: 'Again' })).statusCode).toBe(400);
  });

  it('lets only admins record a refund, with a note', async () => {
    expect((await call('front', 'POST', `/invoices/${ITEMS.invoice}/refunds`, { method: 'cash', amountPaise: 36000, note: 'x' })).statusCode).toBe(403);
    expect((await call('admin', 'POST', `/invoices/${ITEMS.invoice}/refunds`, { method: 'cash', amountPaise: 36000, note: '' })).statusCode).toBe(400);
    const res = await call('admin', 'POST', `/invoices/${ITEMS.invoice}/refunds`, { method: 'upi', amountPaise: 36000, note: 'Refunded the returned bottles' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ refundedPaise: 36000, duePaise: 0 });
  });

  it('never lets anyone in another practice add a payment', async () => {
    expect((await call('b_admin', 'POST', `/invoices/${ITEMS.invoice}/payments`, { method: 'cash', amountPaise: 1 })).statusCode).toBe(404);
  });
});

describe('the GST report', () => {
  it('shows admins invoices and credit notes, with credit notes negative, as JSON and CSV', async () => {
    const today = psql('select today_in_india()');
    const res = await call('admin', 'GET', `/gst-report?from=${today}&to=${today}`);
    expect(res.statusCode, res.body).toBe(200);
    const report = res.json();
    expect(report.gstConfirmed).toBe(false);
    const totals = report.rows.map((r: { document: string; gstRateBp: number; totalPaise: number }) => [r.document, r.gstRateBp, r.totalPaise]);
    expect(totals).toEqual(expect.arrayContaining([['invoice', 0, 50000], ['invoice', 500, 36000], ['credit_note', 500, -36000], ['invoice', 0, 2100000]]));
    const csv = await call('admin', 'GET', `/gst-report?from=${today}&to=${today}&format=csv`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\r\n')[0]).toContain('placeholders');
    expect(csv.body).toContain('"-360.00"');
    expect(csv.body).toContain('"Credit note"');
  });

  it('is for admins only', async () => {
    for (const who of ['front', 'pract', 'pharm'] as const) {
      expect((await call(who, 'GET', '/gst-report?from=2026-04-01&to=2026-04-30')).statusCode).toBe(403);
    }
    expect((await call('b_admin', 'GET', '/gst-report?from=2026-04-01&to=2026-04-30')).statusCode).toBe(404);
  });
});

describe('the worked examples for the accountant', () => {
  it('match the shared arithmetic the screens use for the preview', () => {
    const doc = JSON.parse(readFileSync(new URL('../../docs/billing/gst-worked-examples.json', import.meta.url), 'utf8'));
    for (const c of doc.lines) {
      expect(lineAmounts(c.quantity, c.unit_price, c.discount, c.rate_bp), c.name)
        .toEqual({ taxable: c.taxable, cgst: c.cgst, sgst: c.sgst, total: c.total });
    }
  });
});
