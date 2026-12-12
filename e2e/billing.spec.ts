// Clinic suite step 4 "Done when": totals and GST match the worked examples (docs/billing/
// gst-worked-examples.json, still to be signed off by the accountant), and an invoice can never be
// edited after it is issued. GST rates are the unconfirmed placeholders. Dummy data only.
import { expect, test, type Page } from '@playwright/test';
import { PRACTICE_A, addOldVisit, signInAs, signOut } from './helpers.ts';

const MEDICINE = 'Dummy e2e billing arishta';
const PACKAGE = 'E2E seven day package';

async function apiCall(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ({ method, path, body }) => {
    const token = sessionStorage.getItem('practice.accessToken');
    const res = await fetch(path, {
      method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }, { method, path, body });
}

test('an invoice from dispensed medicine and a package has the right GST, takes part payments and never changes', async ({ page }) => {
  // The admin gives the main branch a GSTIN, puts the medicine and a package on the price list and
  // stocks the medicine.
  await signInAs(page, 'Practice A admin');
  await page.getByRole('link', { name: 'Branches' }).click();
  await page.getByRole('button', { name: 'Change invoice details of Main branch' }).first().click();
  await page.getByLabel('GSTIN of Main branch').fill('27ABCDE1234F1Z5');
  await page.getByRole('button', { name: 'Save invoice details' }).click();
  await expect(page.getByRole('status')).toContainText('Saved the invoice details');
  await expect(page.getByText(/GSTIN 27ABCDE1234F1Z5/)).toBeVisible();

  expect((await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/formulary`, { names: [MEDICINE] })).status).toBe(200);
  const meds = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/formulary`);
  const medicineId = meds.body.medicines.find((m: { name: string }) => m.name === MEDICINE).id;
  const branches = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/branches`);
  const branchId = branches.body.branches.find((b: { isMain: boolean }) => b.isMain).id;
  const received = await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/stock/receive`,
    { branchId, medicineId, batchNo: 'E2E-BILL', expiresOn: '2031-06-30', unit: 'bottle', quantity: 20 });
  expect(received.status, JSON.stringify(received.body)).toBe(201);

  await page.getByRole('link', { name: 'Billing' }).click();
  await page.getByRole('link', { name: 'Price list' }).click();
  await expect(page.getByRole('note')).toContainText('placeholders');
  const add = page.getByRole('form', { name: 'Add to the price list' });
  await add.getByLabel('Type').selectOption('medicine');
  await add.getByRole('combobox', { name: /^Medicine/ }).selectOption({ label: MEDICINE });   // the Type list also offers "Medicine"
  await add.getByLabel('Price in rupees, including GST').fill('180');
  await add.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${MEDICINE} at ₹180.00`);
  await add.getByLabel('Type').selectOption('package');
  await add.getByLabel('Name').fill(PACKAGE);
  await add.getByLabel('Price in rupees, including GST').fill('21,000');
  await add.getByLabel('Number of sessions').fill('7');
  await add.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${PACKAGE} at ₹21,000.00`);
  await signOut(page);

  // The practitioner prescribes it on a verified visit; the admin dispenses 2 bottles.
  await signInAs(page, 'Practice A practitioner');
  await page.getByLabel('New patient code').fill('E2E40');
  await page.getByRole('button', { name: 'Add patient' }).click();
  await expect(page.getByRole('heading', { name: 'Patient E2E40' })).toBeVisible();
  await addOldVisit(page, '2026-02-10', 'Follow-up', 'acidity', MEDICINE);
  await page.getByRole('region', { name: 'Timeline' }).getByRole('link', { name: /10 Feb 2026/ }).click();
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Verified the visit on 10 Feb 2026');
  await page.getByRole('region', { name: 'Timeline' }).getByRole('link', { name: /10 Feb 2026/ }).click();
  const visitId = page.url().split('/visits/')[1]!.split('?')[0]!;
  await signOut(page);
  await signInAs(page, 'Practice A admin');
  const dispensed = await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/visits/${visitId}/dispense`, { item: 0, branchId, quantity: 2 });
  expect(dispensed.status, JSON.stringify(dispensed.body)).toBe(200);

  // The invoice: 2 bottles at ₹180 with 5% GST inside (worked example "two packs at Rs 180":
  // taxable ₹342.86, CGST ₹8.57, SGST ₹8.57) and the exempt package, ₹21,360 in all.
  await page.goto(`/practices/${PRACTICE_A}/billing/new?patient=E2E40`);
  await page.getByRole('button', { name: 'Find' }).click();
  const toBill = page.getByRole('region', { name: 'To bill' });
  await toBill.getByRole('button', { name: new RegExp(`^Add ${MEDICINE}: 2 dispensed`) }).click();
  await toBill.getByLabel('Add from the price list').selectOption({ label: `Package: ${PACKAGE}, 7 sessions (₹21,000.00)` });
  await toBill.getByRole('button', { name: 'Add item' }).click();
  const preview = page.getByRole('region', { name: 'Invoice preview' });
  await expect(preview).toContainText('Taxable value ₹21,342.86 · CGST ₹8.57 · SGST ₹8.57');
  await expect(preview).toContainText('Total ₹21,360.00');
  await preview.getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByRole('heading', { name: /^Tax invoice [A-Z0-9]{1,3}\/\d{6}\/\d+$/ })).toBeVisible();
  const invoiceId = page.url().split('/invoices/')[1]!;
  const lines = page.getByRole('table', { name: 'Invoice lines' });
  await expect(lines).toContainText('₹342.86');
  await expect(lines).toContainText('₹8.57');

  // The same medicine cannot be billed twice.
  const again = await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/invoices`, {
    branchId, patientId: (await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/invoices/${invoiceId}`)).body.patientId,
    lines: [{ itemId: (await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/billing-items`)).body.items.find((i: { name: string }) => i.name === MEDICINE).id,
      quantity: 1, visitId, prescriptionItem: 0 }],
  });
  expect(again.status).toBe(400);

  // A part payment by cash, then the rest by UPI.
  const pay = page.getByRole('form', { name: 'Record a payment' });
  await pay.getByLabel('Amount in rupees').fill('10000');
  await pay.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('status')).toContainText('Recorded a payment of ₹10,000.00 by Cash');
  await expect(page.getByRole('region', { name: 'Payments' })).toContainText('Due ₹11,360.00');
  await pay.getByLabel('Amount in rupees').fill('11360');
  await pay.getByLabel('How').selectOption('upi');
  await pay.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('region', { name: 'Payments' })).toContainText('Nothing due');

  // An issued invoice cannot be changed or deleted: there is no way to do it, through the app or the API.
  for (const method of ['PATCH', 'PUT', 'DELETE']) {
    expect((await apiCall(page, method, `/api/practices/${PRACTICE_A}/invoices/${invoiceId}`, method === 'DELETE' ? undefined : { totalPaise: 1 })).status).toBe(404);
  }

  // A mistake is put right with a credit note, which the GST report shows as negative.
  const credit = page.getByRole('form', { name: 'Issue a credit note' });
  await credit.getByRole('checkbox', { name: new RegExp(MEDICINE) }).check();
  await credit.getByLabel('Why').fill('Bottles returned unopened');
  await credit.getByRole('button', { name: 'Issue credit note' }).click();
  await expect(page.getByRole('status')).toContainText('Issued credit note');
  await expect(page.getByRole('region', { name: 'Payments' })).toContainText('₹360.00 to refund');
  await page.goto(`/practices/${PRACTICE_A}/gst-report`);
  await expect(page.getByRole('table', { name: 'GST report' })).toContainText('-₹342.86');
  await signOut(page);

  // Data entry has no billing; practice B cannot see the invoice.
  await signInAs(page, 'Practice A data entry');
  await expect(page.getByRole('link', { name: 'Billing' })).toHaveCount(0);
  await signOut(page);
  await signInAs(page, 'Practice B admin');
  expect((await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/invoices/${invoiceId}`)).status).toBe(404);
});
