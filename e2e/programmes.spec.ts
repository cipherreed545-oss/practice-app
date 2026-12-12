// Clinic suite step 7, "Done when": in a real browser, a 15-day panchakarma programme books its
// sessions without clashes (a clashing booking books nothing), pharmacy stock and the package balance
// update per session, and no session runs without recorded consent. Another practice sees none of it.
// Dummy people and data only.
import { expect, test, type Page } from '@playwright/test';
import { PRACTICE_A, signInAs, signOut } from './helpers.ts';

const THER_EMAIL = 'e2e.panchakarma@example.test';
const THER = 'Panchakarma therapist E2E (dummy)';
const PRACTITIONER = 'Dr Practitioner A (dummy)';
const ROOM = 'Panchakarma room E2E (dummy)';
const OIL = 'Dummy e2e massage oil';
const TEMPLATE = 'Panchakarma E2E 15 days (dummy)';

function indiaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** Call the API as the signed-in person. */
async function apiCall(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ({ method, path, body }) => {
    const token = sessionStorage.getItem('practice.accessToken');
    const res = await fetch(path, {
      method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, text };
  }, { method, path, body });
}

async function planFor(page: Page, code: string) {
  await page.getByRole('banner').getByRole('link', { name: 'Panchakarma' }).click();
  const form = page.getByRole('form', { name: 'Plan a programme' });
  await form.getByLabel('Patient code').fill(code);
  await form.getByLabel('Template').selectOption({ label: `${TEMPLATE} (15 days)` });
  await form.getByLabel('First day').fill(indiaToday());
  await form.getByRole('button', { name: 'Plan programme' }).click();
  await form.getByRole('link', { name: 'Book its sessions and record consent' }).click();
  await expect(page.getByRole('heading', { name: `${code}: ${TEMPLATE}` })).toBeVisible();
  return page.url().split('/programmes/')[1]!;
}

async function bookAll(page: Page, therapist: string, time: string) {
  const form = page.getByRole('form', { name: 'Book the sessions' });
  await form.getByLabel('Therapist').selectOption({ label: therapist });
  await form.getByLabel('Room').selectOption({ label: ROOM });
  await form.getByLabel('Daily start time').fill(time);
  await form.getByRole('button', { name: 'Book sessions' }).click();
}

async function therapyLine(page: Page, n: number, from: string, to: string, phase: string, therapy: string, minutes: string, oil?: string) {
  const line = page.getByRole('group', { name: `Therapy ${n}` });
  await line.getByLabel('From day').fill(from);
  await line.getByLabel('To day (optional)').fill(to);
  await line.getByLabel('Phase').selectOption({ label: phase });
  await line.getByLabel('Therapy', { exact: true }).fill(therapy);
  await line.getByLabel('Minutes').fill(minutes);
  if (oil) {
    await line.getByLabel('Oil (optional)').selectOption({ label: OIL });
    await line.getByLabel('Oil quantity').fill(oil);
  }
}

test('a 15-day programme books without clashes, uses oil and package per session, and needs consent', async ({ page }) => {
  // The admin adds a therapist, a room and the oil, and receives 500 ml of it at the main branch.
  await signInAs(page, 'Practice A admin');
  await page.getByRole('link', { name: 'People' }).click();
  const person = page.getByRole('form', { name: 'Add a person' });
  await person.getByLabel('Email').fill(THER_EMAIL);
  await person.getByLabel('Name shown to colleagues').fill(THER);
  const roles = person.getByRole('group', { name: 'Roles (tick one or more)' });
  await roles.getByRole('checkbox', { name: /^Data entry/ }).uncheck();
  await roles.getByRole('checkbox', { name: /^Therapist/ }).check();
  await person.getByRole('button', { name: 'Add person' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${THER}`);
  await page.goto(`/practices/${PRACTICE_A}/rooms`);
  await page.getByLabel('New room name').fill(ROOM);
  await page.getByRole('button', { name: 'Add room' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${ROOM}.`);
  expect((await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/formulary`, { names: [OIL] })).status).toBe(200);
  const oilId = (await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/formulary`)).body.medicines.find((m: { name: string }) => m.name === OIL).id;
  const branchId = (await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/branches`)).body.branches.find((b: { isMain: boolean }) => b.isMain).id;
  const received = await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/stock/receive`,
    { branchId, medicineId: oilId, batchNo: 'E2E-OIL', expiresOn: '2031-06-30', unit: 'ml', quantity: 500 });
  expect(received.status, received.text).toBe(201);
  await signOut(page);

  // The practitioner adds two patients and a 15-day template: 5 days of oil massage, 5 of the main
  // therapy, 5 of recovery.
  await signInAs(page, 'Practice A practitioner');
  for (const code of ['E2E70', 'E2E71']) {
    await page.getByRole('link', { name: 'Practice records' }).click();
    await page.getByLabel('New patient code').fill(code);
    await page.getByRole('button', { name: 'Add patient' }).click();
    await expect(page.getByRole('heading', { name: `Patient ${code}` })).toBeVisible();
  }
  await page.getByRole('banner').getByRole('link', { name: 'Panchakarma' }).click();
  await page.getByRole('link', { name: 'Programme templates' }).click();
  const tpl = page.getByRole('form', { name: 'Add a template' });
  await tpl.getByLabel('Name').fill(TEMPLATE);
  await tpl.getByLabel('Days').fill('15');
  await therapyLine(page, 1, '1', '5', 'Preparation', 'Abhyanga', '45', '50');
  await tpl.getByRole('button', { name: 'Add another therapy' }).click();
  await therapyLine(page, 2, '6', '10', 'Main therapy', 'Virechana', '60');
  await tpl.getByRole('button', { name: 'Add another therapy' }).click();
  await therapyLine(page, 3, '11', '15', 'Recovery', 'Samsarjana karma', '30');
  await tpl.getByRole('button', { name: 'Add template' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${TEMPLATE}: 15 days, 15 sessions.`);

  // The programme for E2E70 books all 15 sessions with the therapist in the room, one a day from today.
  const programmeId = await planFor(page, 'E2E70');
  await expect(page.getByText(/0 of 15 sessions given, 15 to go \(0 booked\)/)).toBeVisible();
  await bookAll(page, THER, '05:00');
  await expect(page.getByRole('status')).toContainText(`Booked 15 sessions with ${THER} in ${ROOM}.`);
  await expect(page.getByText(/0 of 15 sessions given, 15 to go \(15 booked\)/)).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'Virechana, day 8' })).toContainText(`5:00 am with ${THER} in ${ROOM}`);

  // A second programme wanting the same room at an overlapping time books nothing at all.
  await planFor(page, 'E2E71');
  await bookAll(page, PRACTITIONER, '05:15');
  const refusal = page.getByRole('form', { name: 'Book the sessions' }).getByRole('alert');
  await expect(refusal).toContainText('Nothing was booked');
  await expect(refusal).toContainText('the room is already booked');
  await expect(page.getByText(/0 of 15 sessions given, 15 to go \(0 booked\)/)).toBeVisible();

  // Day 1 is checked in.
  const detail = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/programmes/${programmeId}`);
  const day1 = detail.body.sessions.find((s: { dayNo: number }) => s.dayNo === 1).appointment.id;
  expect((await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/appointments/${day1}/check-in`)).status).toBe(200);
  await signOut(page);

  // The therapist cannot start it while no consent is recorded, on screen or through the API.
  await signInAs(page, `${THER_EMAIL} (invited)`);
  await page.getByRole('banner').getByRole('link', { name: 'Panchakarma' }).click();
  const mine = page.getByRole('region', { name: "Today's sessions" });
  await expect(mine.getByRole('listitem').filter({ hasText: 'E2E70' })).toContainText('Consent not recorded');
  await expect(mine.getByRole('button', { name: 'Start Abhyanga for E2E70' })).toBeDisabled();
  const early = await apiCall(page, 'POST', `/api/practices/${PRACTICE_A}/appointments/${day1}/start`);
  expect(early.status).toBe(400);
  expect(early.text).toContain('consent');
  await signOut(page);

  // The practitioner records the patient's consent.
  await signInAs(page, 'Practice A practitioner');
  await page.goto(`/practices/${PRACTICE_A}/programmes/${programmeId}`);
  await page.getByRole('region', { name: 'Procedure consent' }).getByRole('button', { name: 'Record consent' }).click();
  await expect(page.getByRole('status')).toContainText('Consent recorded. Sessions can start.');
  await signOut(page);

  // Now the therapist starts and finishes day 1: 50 ml of oil leaves stock, and the balance moves on.
  await signInAs(page, `${THER_EMAIL} (invited)`);
  await page.getByRole('banner').getByRole('link', { name: 'Panchakarma' }).click();
  await mine.getByRole('button', { name: 'Start Abhyanga for E2E70' }).click();
  await expect(mine.getByRole('status')).toContainText('Started Abhyanga for E2E70.');
  await mine.getByRole('button', { name: 'Finish Abhyanga for E2E70' }).click();
  await expect(mine.getByRole('status')).toContainText('Finished Abhyanga for E2E70.');
  await page.goto(`/practices/${PRACTICE_A}/programmes/${programmeId}`);
  await expect(page.getByText(/1 of 15 sessions given, 14 to go \(14 booked\)/)).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'Abhyanga, day 1' })).toContainText('Done');
  await expect(page.getByRole('listitem', { name: 'Abhyanga, day 1' })).toContainText('taken from stock: 50 ml from batch E2E-OIL');
  await signOut(page);

  await signInAs(page, 'Practice A admin');
  const stock = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/stock?branchId=${branchId}`);
  expect(stock.body.medicines.find((m: { medicineId: string }) => m.medicineId === oilId).onHand).toBe(450);
  await signOut(page);

  // Practice B sees none of it.
  await signInAs(page, 'Practice B admin');
  await page.goto(`/practices/${PRACTICE_A}/programmes/${programmeId}`);
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
  const other = await apiCall(page, 'GET', `/api/practices/${PRACTICE_A}/programmes/${programmeId}`);
  expect([403, 404]).toContain(other.status);
  expect(other.text).not.toContain('E2E70');
});
