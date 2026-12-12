// Clinic suite step 3 "Done when": dispensing reduces the right batch, expired stock cannot be
// dispensed, and every movement is in the audit log (the audit log is checked by the database and API
// tests; here the browser shows the batches each movement came from). Dummy data only.
import { expect, test, type Page } from '@playwright/test';
import { PRACTICE_A, addOldVisit, signInAs, signOut } from './helpers.ts';

const MEDICINE = 'Dummy e2e vati';

/** Call the API as the signed-in person. */
async function apiCall(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ({ method, path, body }) => {
    const token = sessionStorage.getItem('practice.accessToken');
    const res = await fetch(path, {
      method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  }, { method, path, body });
}

test('dispensing takes the batch that expires first and never expired stock', async ({ page }) => {
  // The admin adds the medicine and receives three batches at the main branch: one already expired.
  await signInAs(page, 'Practice A admin');
  expect((await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/formulary`, { names: [MEDICINE] })).status).toBe(200);
  const meds = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/formulary`);
  const medicineId = meds.body.medicines.find((m: { name: string }) => m.name === MEDICINE).id;
  const branches = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/branches`);
  const branchId = branches.body.branches.find((b: { isMain: boolean }) => b.isMain).id;
  for (const [batchNo, expiresOn, quantity] of [['E2E-OLD', '2020-01-31', 30], ['E2E-LATE', '2031-06-30', 50], ['E2E-EARLY', '2029-01-31', 5]] as const) {
    const r = await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/stock/receive`,
      { branchId, medicineId, batchNo, expiresOn, unit: 'tablet', quantity });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  await signOut(page);

  // The practitioner records a visit prescribing it and verifies it.
  await signInAs(page, 'Practice A practitioner');
  await page.getByLabel('New patient code').fill('E2E30');
  await page.getByRole('button', { name: 'Add patient' }).click();
  await expect(page.getByRole('heading', { name: 'Patient E2E30' })).toBeVisible();
  await addOldVisit(page, '2026-01-15', 'Follow-up', 'acidity', MEDICINE);
  await page.getByRole('region', { name: 'Timeline' }).getByRole('link', { name: /15 Jan 2026/ }).click();
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Verified the visit on 15 Jan 2026');
  await page.getByRole('region', { name: 'Timeline' }).getByRole('link', { name: /15 Jan 2026/ }).click();
  const visitId = page.url().split('/visits/')[1]!.split('?')[0]!;
  await page.getByRole('link', { name: 'Dispense medicines' }).click();
  await expect(page.getByRole('heading', { name: 'Dispense for patient E2E30' })).toBeVisible();
  await signOut(page);

  // The admin dispenses 8: all 5 of the batch that expires first, then 3 of the next. The expired
  // batch is not touched.
  await signInAs(page, 'Practice A admin');
  await page.goto(`/practices/${PRACTICE_A}/dispensing/${visitId}`);
  const rx = page.getByRole('table', { name: 'Prescription' });
  await expect(rx).toContainText(MEDICINE);
  await expect(rx).toContainText('55 tablets');   // usable: 50 + 5, not the 30 expired
  await rx.getByLabel(`How many of ${MEDICINE}`).fill('8');
  await rx.getByRole('button', { name: 'Give' }).click();
  await expect(page.getByRole('status')).toContainText(`Gave 8 tablets of ${MEDICINE}`);
  const dispensed = page.getByRole('region', { name: 'Dispensed' });
  await expect(dispensed).toContainText('E2E-EARLY');
  await expect(dispensed).toContainText('Gave 5 tablets');
  await expect(dispensed).toContainText('E2E-LATE');
  await expect(dispensed).toContainText('Gave 3 tablets');
  await expect(dispensed).not.toContainText('E2E-OLD');

  // More than the usable stock is refused, even though expired stock would make up the difference:
  // the form will not send it, and the server refuses it too.
  const amount = rx.getByLabel(`How many of ${MEDICINE}`);
  await amount.fill('48');
  await rx.getByRole('button', { name: 'Give' }).click();
  expect(await amount.evaluate((el) => (el as HTMLInputElement).validity.rangeOverflow)).toBe(true);
  const tooMany = await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/visits/${visitId}/dispense`,
    { item: 0, branchId, quantity: 48 });
  expect(tooMany.status).toBe(400);
  expect(JSON.stringify(tooMany.body)).toContain('Not enough usable stock');

  const stock = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/stock?branchId=${branchId}`);
  const onHand = Object.fromEntries(stock.body.batches.filter((b: { medicineId: string }) => b.medicineId === medicineId)
    .map((b: { batchNo: string; onHand: number }) => [b.batchNo, b.onHand]));
  expect(onHand).toEqual({ 'E2E-OLD': 30, 'E2E-LATE': 47 });
  await signOut(page);

  // Data entry has no dispensing, and practice B cannot see the prescription.
  await signInAs(page, 'Practice A data entry');
  await expect(page.getByRole('link', { name: 'Dispensing' })).toHaveCount(0);
  await signOut(page);
  await signInAs(page, 'Practice B admin');
  expect((await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/visits/${visitId}/dispensing`)).status).toBe(404);
});
