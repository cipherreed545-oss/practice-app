// Billing screens (clinic suite step 4c), with a fake API. Dummy data only. GST rates are the
// unconfirmed placeholders, so every screen that shows GST says so.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { BillableList, BillingItem, GstRate, Invoice, MeResponse, Role } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, renderAt, signedIn } from './helpers.tsx';

const me = (roles: Role[]): MeResponse => ({
  userId: 'a1000000-0000-0000-0000-000000000005', email: 'a.front@example.test',
  practices: [{ id: A, name: 'Practice A (dummy)', roles, registration: null }],
});
const api = `/api/practices/${A}`;
const PID = 'a9000000-0000-0000-0000-000000000001';
const APPT = 'a9000000-0000-0000-0000-0000000000b1';
const VISIT = 'a9000000-0000-0000-0000-0000000000f1';
const INV = 'a9000000-0000-0000-0000-0000000000a1';
const BRANCH = { ...MAIN_BRANCH, invoicePrefix: 'MB', gstin: '27ABCDE1234F1Z5' };
const rates: GstRate[] = [
  { category: 'consultation', validFrom: '2017-07-01', rateBp: 0, hsnSac: '9993', description: 'Health care', confirmed: false },
  { category: 'medicine', validFrom: '2017-07-01', rateBp: 500, hsnSac: '3004', description: 'Medicines', confirmed: false },
  { category: 'package', validFrom: '2017-07-01', rateBp: 0, hsnSac: '9993', description: 'Packages', confirmed: false },
];
const item = (over: Partial<BillingItem>): BillingItem => ({
  id: 'i1', kind: 'consultation', name: 'Consultation', medicineId: null, pricePaise: 50000, sessions: null, active: true, ...over,
});
const ITEMS = [item({}), item({ id: 'i2', kind: 'medicine', name: 'Dummy arishta', medicineId: 'm1', pricePaise: 18000 }),
  item({ id: 'i3', kind: 'package', name: 'Seven day package', pricePaise: 2100000, sessions: 7 })];
const billable: BillableList = {
  patientId: PID, patientCode: 'P001', branchId: BRANCH.id,
  billable: [
    { source: 'appointment', appointmentId: APPT, day: '2026-12-12', appointmentKind: 'in_clinic', visitId: null, prescriptionItem: null,
      medicineId: null, medicine: null, quantity: 1, itemId: null },
    { source: 'dispensed', appointmentId: null, day: '2026-12-12', appointmentKind: null, visitId: VISIT, prescriptionItem: 0,
      medicineId: 'm1', medicine: 'Dummy arishta', quantity: 2, itemId: 'i2' },
  ],
};
const invoice = (over: Partial<Invoice> = {}): Invoice => ({
  id: INV, number: 'MB/202627/1', invoiceDate: '2026-12-12', branchId: BRANCH.id, patientId: PID, patientCode: 'P001',
  documentType: 'tax_invoice', totalPaise: 86000, creditedPaise: 0, paidPaise: 0, refundedPaise: 0, duePaise: 86000,
  financialYear: '202627', branchName: 'Main branch', gstin: BRANCH.gstin, taxablePaise: 84286, cgstPaise: 857, sgstPaise: 857,
  note: null, issuedBy: 'a1000000-0000-0000-0000-000000000005', issuedAt: '2026-12-12T06:00:00Z', patientName: 'Dummy Person',
  gstConfirmed: false,
  lines: [
    { position: 0, kind: 'consultation', description: 'Consultation', quantity: 1, unitPricePaise: 50000, discountPaise: 0, gstRateBp: 0,
      hsnSac: '9993', taxablePaise: 50000, cgstPaise: 0, sgstPaise: 0, totalPaise: 50000, sessions: null, appointmentId: APPT, visitId: null,
      prescriptionItem: null, creditNoteId: null },
    { position: 1, kind: 'medicine', description: 'Dummy arishta', quantity: 2, unitPricePaise: 18000, discountPaise: 0, gstRateBp: 500,
      hsnSac: '3004', taxablePaise: 34286, cgstPaise: 857, sgstPaise: 857, totalPaise: 36000, sessions: null, appointmentId: null, visitId: VISIT,
      prescriptionItem: 0, creditNoteId: null },
  ],
  creditNotes: [], payments: [], ...over,
});
const base = (roles: Role[]) => ({
  'GET /api/me': { body: me(roles) },
  [`GET ${api}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
  [`GET ${api}/branches`]: { body: { branches: [BRANCH] } },
  [`GET ${api}/billing-items`]: { body: { items: ITEMS, rates } },
});

describe('a new invoice', () => {
  it('bills an appointment and dispensed medicine with the GST worked out, then opens the issued invoice', async () => {
    signedIn();
    const calls = fakeApi({
      ...base(['front_desk']),
      [`GET ${api}/patients`]: { body: { patients: [{ id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 1, lastVisitDate: null, hasIdentity: true }], nextAfter: null } },
      [`GET ${api}/patients/${PID}/billable`]: { body: billable },
      [`POST ${api}/invoices`]: { status: 201, body: invoice() },
      [`GET ${api}/invoices/${INV}`]: { body: invoice() },
      [`GET ${api}/invoices`]: { body: { from: '2026-11-12', to: '2026-12-12', invoices: [] } },
    });
    renderAt(`/practices/${A}/billing/new?patient=P001`);
    expect(await screen.findByRole('link', { name: 'Billing' })).toHaveAttribute('href', `/practices/${A}/billing`);
    expect(await screen.findByRole('note')).toHaveTextContent('placeholders');
    await userEvent.click(screen.getByRole('button', { name: 'Find' }));
    const toBill = within(await screen.findByRole('region', { name: 'To bill' }));
    await userEvent.click(await toBill.findByRole('button', { name: /^Add Consultation on/ }));
    await userEvent.click(toBill.getByRole('button', { name: /^Add Dummy arishta: 2 dispensed/ }));
    const preview = within(screen.getByRole('region', { name: 'Invoice preview' }));
    expect(preview.getByText(/Taxable value ₹842.86 · CGST ₹8.57 · SGST ₹8.57/)).toBeInTheDocument();
    expect(preview.getByText('Total ₹860.00')).toBeInTheDocument();
    expect(preview.getByText('5%')).toBeInTheDocument();
    await userEvent.click(preview.getByRole('button', { name: 'Issue invoice' }));
    expect(await screen.findByRole('heading', { name: 'Tax invoice MB/202627/1' })).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.body).toEqual({
      branchId: BRANCH.id, patientId: PID, note: null,
      lines: [
        { itemId: 'i1', quantity: 1, discountPaise: 0, appointmentId: APPT },
        { itemId: 'i2', quantity: 2, discountPaise: 0, visitId: VISIT, prescriptionItem: 0 },
      ],
    });
  });

  it('says a branch with no GSTIN issues a bill of supply with no GST', async () => {
    signedIn();
    fakeApi({ ...base(['pharmacist']), [`GET ${api}/branches`]: { body: { branches: [{ ...BRANCH, gstin: null }] } } });
    renderAt(`/practices/${A}/billing/new`);
    expect(await screen.findByText(/has no GSTIN, so this will be a bill of supply/)).toBeInTheDocument();
  });

  it('is not shown to data entry or therapists', async () => {
    signedIn();
    fakeApi(base(['therapist']));
    renderAt(`/practices/${A}/billing/new`);
    expect(await screen.findByText(/Billing is for admins, practitioners, front desk and pharmacists only/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Billing' })).not.toBeInTheDocument();
  });
});

describe('an invoice', () => {
  it('records a part payment by UPI and shows what is still due', async () => {
    signedIn();
    const paid = invoice({ paidPaise: 50000, duePaise: 36000, payments: [{ id: 'p1', kind: 'payment', method: 'upi', amountPaise: 50000,
      reference: 'UPI-1', note: null, receivedBy: 'a1000000-0000-0000-0000-000000000005', receivedAt: '2026-12-12T07:00:00Z' }] });
    const calls = fakeApi({
      ...base(['front_desk']),
      [`GET ${api}/invoices/${INV}`]: { body: invoice() },
      [`POST ${api}/invoices/${INV}/payments`]: { body: paid },
      [`GET ${api}/invoices`]: { body: { from: '2026-11-12', to: '2026-12-12', invoices: [] } },
    });
    renderAt(`/practices/${A}/billing/invoices/${INV}`);
    const lines = within(await screen.findByRole('table', { name: 'Invoice lines' }));
    expect(lines.getByText('Dummy arishta')).toBeInTheDocument();
    expect(screen.getByText(/Dummy Person/)).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('placeholders');
    expect(screen.queryByRole('form', { name: 'Issue a credit note' })).not.toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Record a payment' }));
    await userEvent.type(form.getByLabelText('Amount in rupees'), '500');
    await userEvent.selectOptions(form.getByLabelText('How'), 'upi');
    await userEvent.type(form.getByLabelText('Reference (optional)'), 'UPI-1');
    await userEvent.click(form.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Recorded a payment of ₹500.00 by UPI.');
    expect(screen.getByText('Due ₹360.00')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ method: 'upi', amountPaise: 50000, reference: 'UPI-1', note: null });
  });

  it('lets an admin cancel a line with a credit note', async () => {
    signedIn();
    const credited = invoice({ creditedPaise: 36000, duePaise: 50000,
      creditNotes: [{ id: 'c1', number: 'MB/CN202627/1', noteDate: '2026-12-12', reason: 'Returned unopened', totalPaise: 36000,
        taxablePaise: 34286, cgstPaise: 857, sgstPaise: 857, issuedBy: 'a1000000-0000-0000-0000-000000000005', issuedAt: '2026-12-12T08:00:00Z' }] });
    credited.lines[1] = { ...credited.lines[1]!, creditNoteId: 'c1' };
    const calls = fakeApi({
      ...base(['admin']),
      [`GET ${api}/invoices/${INV}`]: { body: invoice() },
      [`POST ${api}/invoices/${INV}/credit-notes`]: { body: credited },
      [`GET ${api}/invoices`]: { body: { from: '2026-11-12', to: '2026-12-12', invoices: [] } },
    });
    renderAt(`/practices/${A}/billing/invoices/${INV}`);
    const form = within(await screen.findByRole('form', { name: 'Issue a credit note' }));
    await userEvent.click(form.getByRole('checkbox', { name: /Dummy arishta/ }));
    await userEvent.type(form.getByLabelText('Why'), 'Returned unopened');
    await userEvent.click(form.getByRole('button', { name: 'Issue credit note' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Issued credit note MB/CN202627/1.');
    expect(screen.getByText(/cancelled by credit note MB\/CN202627\/1/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ positions: [1], reason: 'Returned unopened' });
  });
});

describe('the price list', () => {
  it('lets an admin add a package, and shows the GST rates as placeholders', async () => {
    signedIn();
    const calls = fakeApi({
      ...base(['admin']),
      [`POST ${api}/billing-items`]: { status: 201, body: item({ id: 'i4', kind: 'package', name: 'Three day package', pricePaise: 900000, sessions: 3 }) },
    });
    renderAt(`/practices/${A}/price-list`);
    const rateTable = within(await screen.findByRole('region', { name: 'GST rates' }));
    expect(rateTable.getAllByText('No, placeholder')).toHaveLength(3);
    const form = within(screen.getByRole('form', { name: 'Add to the price list' }));
    await userEvent.selectOptions(form.getByLabelText('Type'), 'package');
    await userEvent.type(form.getByLabelText('Name'), 'Three day package');
    await userEvent.type(form.getByLabelText('Price in rupees, including GST'), '9,000');
    await userEvent.type(form.getByLabelText('Number of sessions'), '3');
    await userEvent.click(form.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added Three day package at ₹9,000.00.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ kind: 'package', name: 'Three day package', pricePaise: 900000, sessions: 3 });
  });

  it('is read-only for front desk', async () => {
    signedIn();
    fakeApi(base(['front_desk']));
    renderAt(`/practices/${A}/price-list`);
    expect(await screen.findByText('Seven day package')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add to the price list' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change price/ })).not.toBeInTheDocument();
  });
});

describe('the GST report', () => {
  it('shows admins invoices and credit notes with totals', async () => {
    signedIn();
    fakeApi({
      ...base(['admin']),
      [`GET ${api}/gst-report`]: { body: { from: '2026-12-01', to: '2026-12-12', gstConfirmed: false, rows: [
        { document: 'invoice', number: 'MB/202627/1', date: '2026-12-12', branch: 'Main branch', gstin: BRANCH.gstin, documentType: 'tax_invoice',
          invoiceNumber: 'MB/202627/1', hsnSac: '3004', gstRateBp: 500, taxablePaise: 34286, cgstPaise: 857, sgstPaise: 857, totalPaise: 36000 },
        { document: 'credit_note', number: 'MB/CN202627/1', date: '2026-12-12', branch: 'Main branch', gstin: BRANCH.gstin, documentType: 'tax_invoice',
          invoiceNumber: 'MB/202627/1', hsnSac: '3004', gstRateBp: 500, taxablePaise: -34286, cgstPaise: -857, sgstPaise: -857, totalPaise: -36000 },
      ] } },
    });
    renderAt(`/practices/${A}/gst-report`);
    const table = within(await screen.findByRole('table', { name: 'GST report' }));
    expect(table.getByText('MB/CN202627/1 (credit note for MB/202627/1)')).toBeInTheDocument();
    expect(table.getAllByText('₹0.00').length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole('note')).toHaveTextContent('placeholders');
    expect(screen.getByRole('button', { name: 'Download for the accountant (CSV)' })).toBeEnabled();
  });

  it('is for admins only', async () => {
    signedIn();
    fakeApi(base(['practitioner']));
    renderAt(`/practices/${A}/gst-report`);
    expect(await screen.findByText('Only admins can see the GST report.')).toBeInTheDocument();
  });
});

describe('branch invoice details', () => {
  it('lets an admin set the invoice letters and GSTIN', async () => {
    signedIn();
    const calls = fakeApi({
      ...base(['admin']),
      [`GET ${api}/branches`]: { body: { branches: [{ ...MAIN_BRANCH, invoicePrefix: 'B1', gstin: null }] } },
      [`PATCH ${api}/branches/${MAIN_BRANCH.id}`]: { body: { ...MAIN_BRANCH, invoicePrefix: 'MB', gstin: BRANCH.gstin } },
    });
    renderAt(`/practices/${A}/branches`);
    expect(await screen.findByText(/Invoice numbers start B1 · No GSTIN, so no GST is charged/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Change invoice details of Main branch' }));
    const letters = screen.getByLabelText('Invoice number letters for Main branch');
    await userEvent.clear(letters);
    await userEvent.type(letters, 'mb');
    await userEvent.type(screen.getByLabelText('GSTIN of Main branch'), BRANCH.gstin.toLowerCase());
    await userEvent.click(screen.getByRole('button', { name: 'Save invoice details' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved the invoice details of Main branch.');
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ invoicePrefix: 'MB', gstin: BRANCH.gstin });
  });
});
