// Pharmacy stock page (clinic suite step 3a), with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse, Role, StockOverview } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const me = (roles: Role[]): MeResponse => ({
  userId: 'a1000000-0000-0000-0000-000000000004', email: 'a.pharm@example.test',
  practices: [{ id: A, name: 'Practice A (dummy)', roles, registration: null }],
});
const stockApi = `/api/practices/${A}/stock`;
const CHURNA = 'a7000000-0000-0000-0000-000000000001';
const VATI = 'a7000000-0000-0000-0000-000000000002';
const batch = (over: object) => ({ branchId: MAIN_BRANCH.id, medicineId: VATI, medicine: 'Dummy vati', unit: 'tablet', expired: false, expiringSoon: false, ...over });
const overview: StockOverview = {
  branchId: MAIN_BRANCH.id, soonDays: 90,
  medicines: [
    { medicineId: CHURNA, name: 'Dummy churna', active: true, unit: null, onHand: 0, expiredOnHand: 0, reorderLevel: null, low: false },
    { medicineId: VATI, name: 'Dummy vati', active: true, unit: 'tablet', onHand: 25, expiredOnHand: 7, reorderLevel: 30, low: true },
  ],
  batches: [
    batch({ id: 'b1', batchNo: 'V-OLD', expiresOn: '2020-01-31', onHand: 7, expired: true }),
    batch({ id: 'b2', batchNo: 'V-SOON', expiresOn: '2026-12-31', onHand: 5, expiringSoon: true }),
    batch({ id: 'b3', batchNo: 'V-1', expiresOn: '2030-06-30', onHand: 20 }),
  ] as StockOverview['batches'],
};
const routes = (extra: object = {}) => ({
  [`GET ${stockApi}`]: { body: overview },
  [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
  ...extra,
});

describe('pharmacy page', () => {
  it('shows a pharmacist low stock, what expires soon and what has expired', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: me(['pharmacist']) }, ...routes() });
    renderAt(`/practices/${A}/pharmacy`);
    expect(await screen.findByRole('link', { name: 'Pharmacy' })).toHaveAttribute('href', `/practices/${A}/pharmacy`);
    expect(within(await screen.findByRole('region', { name: 'Low stock' })).getByText('Dummy vati: 25 tablets left (reorder at 30)')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Expiring soon' })).getByText(/Dummy vati, batch V-SOON: 5 tablets/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Expired stock' })).getByText(/batch V-OLD: 7 tablets/)).toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'Receive stock' })).toBeInTheDocument();
  });

  it('receives stock, taking the unit from earlier batches', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: me(['pharmacist']) }, ...routes({
        [`POST ${stockApi}/receive`]: { status: 201, body: batch({ id: 'b4', batchNo: 'V-2', expiresOn: '2031-01-31', onHand: 100 }) },
      }),
    });
    renderAt(`/practices/${A}/pharmacy`);
    const form = within(await screen.findByRole('form', { name: 'Receive stock' }));
    await userEvent.selectOptions(form.getByLabelText('Medicine'), 'Dummy vati');
    expect(form.getByLabelText('Counted in')).toBeDisabled();
    await userEvent.type(form.getByLabelText('Batch number'), ' V-2 ');
    await userEvent.type(form.getByLabelText('Expiry date'), '2031-01-31');
    await userEvent.type(form.getByLabelText('Quantity received'), '100');
    await userEvent.type(form.getByLabelText('Supplier invoice number (optional)'), 'INV 9');
    await userEvent.click(form.getByRole('button', { name: 'Receive' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Received 100 tablets of Dummy vati, batch V-2. Now 100 tablets in this batch.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      branchId: MAIN_BRANCH.id, medicineId: VATI, batchNo: 'V-2', expiresOn: '2031-01-31', unit: 'tablet', quantity: 100, reference: 'INV 9',
    });
  });

  it('writes off expired stock with a reason', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: me(['pharmacist']) }, ...routes({
        [`POST ${stockApi}/batches/b1/adjust`]: { body: batch({ id: 'b1', batchNo: 'V-OLD', expiresOn: '2020-01-31', onHand: 0, expired: true }) },
      }),
    });
    renderAt(`/practices/${A}/pharmacy`);
    await userEvent.click(await screen.findByRole('button', { name: 'Adjust Dummy vati, batch V-OLD' }));
    const form = within(screen.getByRole('form', { name: 'Adjust Dummy vati, batch V-OLD' }));
    expect(form.getByLabelText('Reason')).toHaveValue('expired');
    await userEvent.type(form.getByLabelText('How many'), '7');
    await userEvent.click(form.getByRole('button', { name: 'Save change' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Took away 7 tablets (Expired, written off). Batch V-OLD now has 0 tablets.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ quantity: -7, reason: 'expired', note: null });
  });

  it('sets a reorder level', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: me(['admin']) }, ...routes({
        [`PUT ${stockApi}/reorder-levels`]: { body: { branchId: MAIN_BRANCH.id, medicineId: CHURNA, reorderLevel: 200 } },
      }),
    });
    renderAt(`/practices/${A}/pharmacy`);
    await userEvent.type(await screen.findByLabelText('Reorder level for Dummy churna'), '200');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Reorder level for Dummy churna set to 200.');
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ branchId: MAIN_BRANCH.id, medicineId: CHURNA, reorderLevel: 200 }));
  });

  it('sends stock to another branch and shows it in the history', async () => {
    signedIn();
    const BANER = { ...MAIN_BRANCH, id: 'a6000000-0000-0000-0000-000000000002', name: 'Baner (dummy)', isMain: false };
    const calls = fakeApi({
      'GET /api/me': { body: me(['pharmacist']) }, ...routes({
        [`GET /api/practices/${A}/branches`]: { body: { branches: [MAIN_BRANCH, BANER] } },
        [`POST ${stockApi}/batches/b3/transfer`]: { body: {
          from: batch({ id: 'b3', batchNo: 'V-1', expiresOn: '2030-06-30', onHand: 12 }),
          to: batch({ id: 'b9', branchId: BANER.id, batchNo: 'V-1', expiresOn: '2030-06-30', onHand: 8 }) } },
        [`GET ${stockApi}/batches/b3/movements`]: { body: { batch: {}, movements: [
          { id: 'm1', kind: 'received', quantity: 20, reason: null, reference: 'INV 1', note: null, otherBranchId: null, createdBy: null, createdAt: '2026-12-01T10:00:00Z' },
          { id: 'm2', kind: 'transfer_out', quantity: -8, reason: null, reference: null, note: null, otherBranchId: BANER.id, createdBy: null, createdAt: '2026-12-02T10:00:00Z' },
        ] } },
      }),
    });
    renderAt(`/practices/${A}/pharmacy`);
    expect(await screen.findByRole('combobox', { name: 'Branch' })).toHaveValue(MAIN_BRANCH.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Send Dummy vati, batch V-1 to another branch' }));
    expect(screen.queryByRole('button', { name: 'Send Dummy vati, batch V-OLD to another branch' })).not.toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Send Dummy vati, batch V-1 to another branch' }));
    expect(form.getByLabelText('To branch')).toHaveValue(BANER.id);
    await userEvent.type(form.getByLabelText('How many'), '8');
    await userEvent.click(form.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Sent 8 tablets of Dummy vati, batch V-1, to Baner (dummy). 12 tablets left here; 8 tablets there.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ toBranchId: BANER.id, quantity: 8, note: null });
    await userEvent.click(screen.getByRole('button', { name: 'History of Dummy vati, batch V-1' }));
    const history = within(await screen.findByRole('table', { name: 'History of Dummy vati, batch V-1' }));
    expect(history.getByText('Sent to Baner (dummy)')).toBeInTheDocument();
    expect(history.getByText('Received, invoice INV 1')).toBeInTheDocument();
  });

  it('lets a practitioner look but not change anything', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: me(['practitioner']) }, ...routes() });
    renderAt(`/practices/${A}/pharmacy`);
    expect(await screen.findByRole('region', { name: 'Batches' })).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Receive stock' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Adjust/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Reorder level for/)).not.toBeInTheDocument();
  });

  it('is not offered to data entry', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA } });
    renderAt(`/practices/${A}/pharmacy`);
    expect(await screen.findByText('Pharmacy stock is for admins, pharmacists and practitioners only.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Pharmacy' })).not.toBeInTheDocument();
  });
});
