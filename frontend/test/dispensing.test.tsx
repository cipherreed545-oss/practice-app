// Dispensing page (clinic suite step 3c), with a fake API. Dummy data only.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { DispensedMovement, MeResponse, PrescriptionRow, Role, VisitDispensing } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, renderAt, signedIn } from './helpers.tsx';

const me = (roles: Role[]): MeResponse => ({
  userId: 'a1000000-0000-0000-0000-000000000004', email: 'a.pharm@example.test',
  practices: [{ id: A, name: 'Practice A (dummy)', roles, registration: null }],
});
const VISIT = 'a8000000-0000-0000-0000-000000000001';
const VATI = 'a7000000-0000-0000-0000-000000000002';
const row = (over: Partial<PrescriptionRow>): PrescriptionRow => ({
  item: 0, medicine: 'Dummy vati', form: 'vati_tablet', dose: '1 tab', frequency: 'twice_daily', timing: 'after_food',
  anupana: 'warm_water', days: 10, medicineId: VATI, unit: 'tablet', dispensed: 0, usable: 30, ...over,
});
const prescription = (rows: PrescriptionRow[]) => ({
  visitId: VISIT, visitDate: '2026-12-10', branchId: MAIN_BRANCH.id, patientId: 'p1', patientCode: 'A-001', rows,
});
const movement = (over: Partial<DispensedMovement>): DispensedMovement => ({
  id: 'm1', kind: 'dispensed', item: 0, medicine: 'Dummy vati', batchId: 'b1', batchNo: 'V-EARLY', expiresOn: '2029-01-31',
  unit: 'tablet', branchId: MAIN_BRANCH.id, quantity: 8, returnable: 8, note: null, createdBy: null, createdAt: '2026-12-12T10:00:00Z', ...over,
});
const visitApi = `/api/practices/${A}/visits/${VISIT}`;
const base = (roles: Role[]) => ({
  'GET /api/me': { body: me(roles) },
  [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
});

describe('dispensing page', () => {
  it('lists verified prescriptions with the patient code and what has been given', async () => {
    signedIn();
    fakeApi({
      ...base(['pharmacist']),
      [`GET /api/practices/${A}/dispensing`]: { body: {
        branchId: MAIN_BRANCH.id, from: '2026-11-28', to: '2026-12-12',
        prescriptions: [prescription([row({ dispensed: 20 }), row({ item: 1, medicine: 'Dummy churna', dispensed: 0 })])],
      } },
    });
    renderAt(`/practices/${A}/dispensing`);
    expect(await screen.findByRole('link', { name: 'Dispensing' })).toHaveAttribute('href', `/practices/${A}/dispensing`);
    const table = within(await screen.findByRole('table', { name: 'Prescriptions to dispense' }));
    expect(table.getByText('A-001')).toBeInTheDocument();
    expect(table.getByText('Dummy vati, Dummy churna')).toBeInTheDocument();
    expect(table.getByText('1 of 2')).toBeInTheDocument();
    expect(table.getByRole('link', { name: /^Dispense for A-001/ })).toHaveAttribute('href', `/practices/${A}/dispensing/${VISIT}`);
  });

  it('gives a medicine from stock and takes some back with a reason', async () => {
    signedIn();
    const first: VisitDispensing = {
      branchId: MAIN_BRANCH.id,
      prescription: prescription([row({}), row({ item: 1, medicine: 'Not on the list (dummy)', form: 'other', dose: '2 drops', frequency: null, timing: null, anupana: null, days: null, medicineId: null, unit: null, usable: 0 })]),
      movements: [],
    };
    const given: VisitDispensing = {
      ...first,
      prescription: prescription([row({ dispensed: 10, usable: 20 }), first.prescription.rows[1]!]),
      movements: [movement({}), movement({ id: 'm2', batchId: 'b2', batchNo: 'V-LATE', expiresOn: '2031-06-30', quantity: 2, returnable: 2 })],
    };
    const back: VisitDispensing = {
      ...given,
      prescription: prescription([row({ dispensed: 9, usable: 21 }), first.prescription.rows[1]!]),
      movements: [...given.movements.slice(0, 1), { ...given.movements[1]!, returnable: 1 },
        movement({ id: 'm3', kind: 'returned', batchId: 'b2', batchNo: 'V-LATE', expiresOn: '2031-06-30', quantity: 1, returnable: 0, note: 'Counted wrong' })],
    };
    const calls = fakeApi({
      ...base(['pharmacist']),
      [`GET ${visitApi}/dispensing`]: { body: first },
      [`POST ${visitApi}/dispense`]: { body: given },
      [`POST /api/practices/${A}/dispensing/movements/m2/return`]: { body: back },
    });
    renderAt(`/practices/${A}/dispensing/${VISIT}`);
    expect(await screen.findByRole('heading', { name: 'Dispense for patient A-001' })).toBeInTheDocument();
    const rx = within(screen.getByRole('table', { name: 'Prescription' }));
    expect(rx.getByText('1 tab, Twice daily, After food, with Warm water, for 10 days')).toBeInTheDocument();
    expect(rx.getByText('Not in the medicine list')).toBeInTheDocument();
    expect(rx.getByText('Cannot be dispensed from stock')).toBeInTheDocument();

    await userEvent.type(rx.getByLabelText('How many of Dummy vati'), '10');
    await userEvent.click(rx.getByRole('button', { name: 'Give' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Gave 10 tablets of Dummy vati.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ item: 0, branchId: MAIN_BRANCH.id, quantity: 10, note: null });
    const dispensed = within(screen.getByRole('region', { name: 'Dispensed' }));
    expect(dispensed.getByText('V-EARLY (expires 31 Jan 2029)')).toBeInTheDocument();

    await userEvent.click(dispensed.getByRole('button', { name: 'Take back Dummy vati, batch V-LATE' }));
    const form = within(dispensed.getByRole('form', { name: 'Take back Dummy vati, batch V-LATE' }));
    await userEvent.type(form.getByLabelText('How many'), '1');
    await userEvent.type(form.getByLabelText('Why'), 'Counted wrong');
    await userEvent.click(form.getByRole('button', { name: 'Take back into stock' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Took back 1 tablet of Dummy vati, batch V-LATE into stock.');
    expect(calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({ quantity: 1, note: 'Counted wrong' });
    expect(within(screen.getByRole('region', { name: 'Dispensed' })).getByText('Took back 1 tablet. Counted wrong')).toBeInTheDocument();
  });

  it('is not shown to data entry', async () => {
    signedIn();
    fakeApi({ ...base(['data_entry']), [`GET /api/practices/${A}/patients`]: { body: { patients: [] } } });
    renderAt(`/practices/${A}/dispensing`);
    expect(await screen.findByText('Dispensing is for admins, pharmacists and practitioners only.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Dispensing' })).not.toBeInTheDocument();
  });
});
