// Clinic suite step 3a: pharmacy stock through the API (migration 020). Practice S has one person per
// role that matters here and two branches; practice B must never see or touch it. Dummy data only.
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES } from '@practice/shared';
import { TEST_DB } from './globalSetup.ts';
import { bearer, devApp } from './helpers.ts';

const S = 'f3a00000-0000-0000-0000-00000000000f';
const MAIN = 'f3a00000-0000-0000-0000-0000000000c1';
const SECOND = 'f3a00000-0000-0000-0000-0000000000c2';
const MED = { churna: 'f3a00000-0000-0000-0000-0000000000d1', vati: 'f3a00000-0000-0000-0000-0000000000d2' };
const PEOPLE = {
  admin: ['f3a00000-0000-0000-0000-0000000000a1', '{admin}'],
  pharm: ['f3a00000-0000-0000-0000-0000000000a2', '{pharmacist}'],
  pract: ['f3a00000-0000-0000-0000-0000000000a3', '{practitioner}'],
  entry: ['f3a00000-0000-0000-0000-0000000000a4', '{data_entry}'],
  front: ['f3a00000-0000-0000-0000-0000000000a5', '{front_desk}'],
} as const;
type Who = keyof typeof PEOPLE | 'b_admin';

let t: Awaited<ReturnType<typeof devApp>>;
const tokens = {} as Record<Who, string>;
const call = (who: Who, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, org = S) =>
  t.app.inject({ method, url: `/api/practices/${org}${path}`, headers: bearer(tokens[who]), ...(payload ? { payload } : {}) });
const receive = (who: Who, over: Record<string, unknown> = {}) => call(who, 'POST', '/stock/receive', {
  branchId: MAIN, medicineId: MED.churna, batchNo: 'CH-1', expiresOn: '2031-03-31', unit: 'g', quantity: 500, reference: 'INV 7', ...over,
});
const overview = async (branchId = MAIN, who: Who = 'pharm') => {
  const res = await call(who, 'GET', `/stock?branchId=${branchId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

beforeAll(async () => {
  const sql = ['set session_replication_role = replica;',
    `insert into organizations(id, name) values ('${S}', 'Practice S (dummy, stock tests)');`,
    `insert into branches(id, org_id, name, is_main) values ('${MAIN}', '${S}', 'Main branch', true), ('${SECOND}', '${S}', 'Second branch', false);`,
    `insert into formulary(id, org_id, name) values ('${MED.churna}', '${S}', 'Dummy churna'), ('${MED.vati}', '${S}', 'Dummy vati');`];
  for (const [name, [id, roles]] of Object.entries(PEOPLE)) {
    sql.push(`insert into users(id, email) values ('${id}', 'stock.${name}@example.test');`);
    sql.push(`insert into memberships(user_id, org_id, roles) values ('${id}', '${S}', '${roles}');`);
    sql.push(`insert into practice_staff(org_id, user_id, display_name) values ('${S}', '${id}', 'S ${name} (dummy)');`);
  }
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', TEST_DB, '-c', sql.join('\n')]);
  t = await devApp();
  for (const [name, [id]] of Object.entries(PEOPLE)) tokens[name as Who] = await t.loginAs(id);
  tokens.b_admin = await t.login('b_admin');
});
afterAll(() => t.close());

describe('receiving stock', () => {
  it('adds a batch at a branch and shows it with its stock', async () => {
    const res = await receive('pharm');
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ branchId: MAIN, medicineId: MED.churna, medicine: 'Dummy churna', batchNo: 'CH-1',
      expiresOn: '2031-03-31', unit: 'g', onHand: 500, expired: false, expiringSoon: false });
    const again = await receive('admin', { quantity: 250 });
    expect(again.json()).toMatchObject({ id: res.json().id, onHand: 750 });
    const s = await overview();
    expect(s.medicines.find((m: { medicineId: string }) => m.medicineId === MED.churna))
      .toMatchObject({ name: 'Dummy churna', unit: 'g', onHand: 750, expiredOnHand: 0, reorderLevel: null, low: false });
    expect(s.batches.map((b: { batchNo: string }) => b.batchNo)).toContain('CH-1');
  });

  it('keeps each branch separate', async () => {
    await receive('pharm', { branchId: SECOND, batchNo: 'CH-2', quantity: 40 });
    const second = await overview(SECOND);
    expect(second.batches.map((b: { batchNo: string }) => b.batchNo)).toEqual(['CH-2']);
    expect(second.medicines.find((m: { medicineId: string }) => m.medicineId === MED.churna).onHand).toBe(40);
  });

  it('explains what is wrong with a delivery', async () => {
    const res = await receive('pharm', { expiresOn: '2032-01-31' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/was received here before with expiry 2031-03-31/);
    expect((await receive('pharm', { quantity: 0 })).statusCode).toBe(400);
    expect((await receive('pharm', { unit: 'litre' })).statusCode).toBe(400);
    const unit = await receive('pharm', { batchNo: 'CH-ML', unit: 'ml' });
    expect(unit.json().error).toMatch(/already counted in g/);
  });

  it('is for admins and pharmacists only', async () => {
    for (const who of ['pract', 'entry', 'front'] as const) {
      const res = await receive(who, { batchNo: `NO-${who}` });
      expect(res.statusCode, who).toBe(403);
      expect(res.json().error).toBe('Only admins and pharmacists can change pharmacy stock.');
    }
  });
});

describe('who sees stock', () => {
  it('shows it to admins, pharmacists and practitioners, and to nobody else', async () => {
    for (const who of ['admin', 'pharm', 'pract'] as const) expect((await call(who, 'GET', `/stock?branchId=${MAIN}`)).statusCode).toBe(200);
    for (const who of ['entry', 'front'] as const) {
      const res = await call(who, 'GET', `/stock?branchId=${MAIN}`);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toMatch(/admins, pharmacists and practitioners only/);
    }
  });

  it('never shows another practice anything, or lets it change anything', async () => {
    const batch = (await overview()).batches[0];
    expect((await call('b_admin', 'GET', `/stock?branchId=${MAIN}`)).statusCode).toBe(404);
    expect((await call('b_admin', 'GET', `/stock/batches/${batch.id}/movements`)).statusCode).toBe(404);
    expect((await call('b_admin', 'POST', `/stock/batches/${batch.id}/adjust`, { quantity: -1, reason: 'damaged' })).statusCode).toBe(404);
    // B's own address, but S's branch, batch or medicine.
    const B = DEV_PRACTICES.B;
    expect((await call('b_admin', 'GET', `/stock?branchId=${MAIN}`, undefined, B)).statusCode).toBe(404);
    expect((await call('b_admin', 'GET', `/stock/batches/${batch.id}/movements`, undefined, B)).statusCode).toBe(404);
    expect((await call('b_admin', 'POST', `/stock/batches/${batch.id}/adjust`, { quantity: -1, reason: 'damaged' }, B)).statusCode).toBe(404);
    const bMain = (await call('b_admin', 'GET', '/branches', undefined, B)).json().branches[0].id;
    const res = await call('b_admin', 'POST', '/stock/receive', { branchId: bMain, medicineId: MED.churna, batchNo: 'X',
      expiresOn: '2031-01-01', unit: 'g', quantity: 1 }, B);
    expect(res.statusCode).toBe(400);
    expect((await call('b_admin', 'PUT', '/stock/reorder-levels', { branchId: bMain, medicineId: MED.churna, reorderLevel: 1 }, B)).statusCode).toBe(404);
    expect((await overview()).batches[0].onHand).toBe(batch.onHand);
  });
});

describe('adjusting stock', () => {
  it('needs a reason, cannot go below zero, and shows in the batch history', async () => {
    const b = (await receive('pharm', { batchNo: 'ADJ-1', quantity: 20 })).json();
    expect((await call('pharm', 'POST', `/stock/batches/${b.id}/adjust`, { quantity: -3 })).statusCode).toBe(400);
    const tooMuch = await call('pharm', 'POST', `/stock/batches/${b.id}/adjust`, { quantity: -21, reason: 'damaged' });
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.json().error).toMatch(/Not enough stock: batch ADJ-1 has 20 g/);
    expect((await call('pharm', 'POST', `/stock/batches/${b.id}/adjust`, { quantity: -1, reason: 'other' })).json().error)
      .toMatch(/Write a note/);
    const res = await call('pharm', 'POST', `/stock/batches/${b.id}/adjust`, { quantity: -5, reason: 'damaged', note: 'Wet packs' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().onHand).toBe(15);
    expect((await call('pract', 'POST', `/stock/batches/${b.id}/adjust`, { quantity: -1, reason: 'damaged' })).statusCode).toBe(403);
    const hist = await call('pract', 'GET', `/stock/batches/${b.id}/movements`);
    expect(hist.statusCode).toBe(200);
    expect(hist.json().movements.map((m: { kind: string; quantity: number }) => [m.kind, m.quantity])).toEqual([['received', 20], ['adjusted', -5]]);
    expect(hist.json().movements[1]).toMatchObject({ reason: 'damaged', note: 'Wet packs', createdBy: PEOPLE.pharm[0] });
  });
});

describe('low stock and expiry', () => {
  it('flags a medicine at or below its reorder level at that branch only', async () => {
    await receive('pharm', { medicineId: MED.vati, batchNo: 'V-1', unit: 'tablet', quantity: 30 });
    const set = await call('pharm', 'PUT', '/stock/reorder-levels', { branchId: MAIN, medicineId: MED.vati, reorderLevel: 30 });
    expect(set.statusCode, set.body).toBe(200);
    let vati = (await overview()).medicines.find((m: { medicineId: string }) => m.medicineId === MED.vati);
    expect(vati).toMatchObject({ onHand: 30, reorderLevel: 30, low: true, unit: 'tablet' });
    await call('admin', 'PUT', '/stock/reorder-levels', { branchId: MAIN, medicineId: MED.vati, reorderLevel: 10 });
    vati = (await overview()).medicines.find((m: { medicineId: string }) => m.medicineId === MED.vati);
    expect(vati).toMatchObject({ reorderLevel: 10, low: false });
    expect((await overview(SECOND)).medicines.find((m: { medicineId: string }) => m.medicineId === MED.vati).reorderLevel).toBeNull();
    expect((await call('pract', 'PUT', '/stock/reorder-levels', { branchId: MAIN, medicineId: MED.vati, reorderLevel: 1 })).statusCode).toBe(403);
  });

  it('marks batches expiring soon and expired, and does not count expired stock as usable', async () => {
    const soon = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    await receive('pharm', { medicineId: MED.vati, batchNo: 'V-SOON', unit: 'tablet', quantity: 5, expiresOn: soon });
    await receive('pharm', { medicineId: MED.vati, batchNo: 'V-OLD', unit: 'tablet', quantity: 7, expiresOn: '2020-01-31' });
    const s = await overview();
    const byNo = (no: string) => s.batches.find((b: { batchNo: string }) => b.batchNo === no);
    expect(byNo('V-OLD')).toMatchObject({ expired: true, expiringSoon: false });
    expect(byNo('V-SOON')).toMatchObject({ expired: false, expiringSoon: true });
    expect(byNo('V-1')).toMatchObject({ expired: false, expiringSoon: false });
    expect(s.batches[0].batchNo).toBe('V-OLD');   // earliest expiry first
    expect(s.medicines.find((m: { medicineId: string }) => m.medicineId === MED.vati)).toMatchObject({ onHand: 35, expiredOnHand: 7 });
    const narrow = (await call('pharm', 'GET', `/stock?branchId=${MAIN}&soonDays=10`)).json();
    expect(narrow.batches.find((b: { batchNo: string }) => b.batchNo === 'V-SOON').expiringSoon).toBe(false);
    // Expired stock is written off with a reason.
    const old = byNo('V-OLD');
    const off = await call('pharm', 'POST', `/stock/batches/${old.id}/adjust`, { quantity: -7, reason: 'expired' });
    expect(off.json().onHand).toBe(0);
    expect((await overview()).batches.find((b: { batchNo: string }) => b.batchNo === 'V-OLD')).toBeUndefined();
  });
});

describe('moving stock between branches', () => {
  it('sends stock to the same batch at another branch and shows both ends in the history', async () => {
    const b = (await receive('pharm', { batchNo: 'TR-1', quantity: 60 })).json();
    const res = await call('pharm', 'POST', `/stock/batches/${b.id}/transfer`, { toBranchId: SECOND, quantity: 25, note: 'Weekend clinic' });
    expect(res.statusCode, res.body).toBe(200);
    const { from, to } = res.json();
    expect(from).toMatchObject({ id: b.id, branchId: MAIN, onHand: 35 });
    expect(to).toMatchObject({ branchId: SECOND, batchNo: 'TR-1', expiresOn: b.expiresOn, unit: 'g', onHand: 25 });
    const out = (await call('pract', 'GET', `/stock/batches/${b.id}/movements`)).json().movements.at(-1);
    expect(out).toMatchObject({ kind: 'transfer_out', quantity: -25, otherBranchId: SECOND, note: 'Weekend clinic' });
    const into = (await call('pract', 'GET', `/stock/batches/${to.id}/movements`)).json().movements;
    expect(into).toEqual([expect.objectContaining({ kind: 'transfer_in', quantity: 25, otherBranchId: MAIN })]);
  });

  it('refuses expired stock, too much, the same branch and anyone but admins and pharmacists', async () => {
    const b = (await receive('pharm', { batchNo: 'TR-2', quantity: 5 })).json();
    const tooMuch = await call('pharm', 'POST', `/stock/batches/${b.id}/transfer`, { toBranchId: SECOND, quantity: 6 });
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.json().error).toMatch(/Not enough stock/);
    expect((await call('pharm', 'POST', `/stock/batches/${b.id}/transfer`, { toBranchId: MAIN, quantity: 1 })).json().error)
      .toMatch(/different branch/);
    const old = (await receive('pharm', { batchNo: 'TR-OLD', quantity: 5, expiresOn: '2020-05-31' })).json();
    expect((await call('pharm', 'POST', `/stock/batches/${old.id}/transfer`, { toBranchId: SECOND, quantity: 1 })).json().error)
      .toMatch(/expired on 2020-05-31 and cannot be sent/);
    expect((await call('pract', 'POST', `/stock/batches/${b.id}/transfer`, { toBranchId: SECOND, quantity: 1 })).statusCode).toBe(403);
    expect((await call('b_admin', 'POST', `/stock/batches/${b.id}/transfer`, { toBranchId: SECOND, quantity: 1 })).statusCode).toBe(404);
    const bMain = (await call('b_admin', 'GET', '/branches', undefined, DEV_PRACTICES.B)).json().branches[0].id;
    expect((await call('pharm', 'POST', `/stock/batches/${b.id}/transfer`, { toBranchId: bMain, quantity: 1 })).statusCode).toBe(404);
    expect((await overview()).batches.find((x: { id: string }) => x.id === b.id).onHand).toBe(5);
  });
});

describe('the medicine list', () => {
  it('gives each medicine its id', async () => {
    const res = await call('pharm', 'GET', '/formulary');
    expect(res.json().medicines).toContainEqual(expect.objectContaining({ id: MED.churna, name: 'Dummy churna' }));
  });
});
