// Clinic suite step 2, "Done when": in a real browser, front desk books an appointment and checks the
// patient in, a practitioner starts the visit from the queue, double booking of a practitioner and of a
// therapy room is refused, and another practice sees none of it. Dummy people and data only.
import { expect, test, type Page } from '@playwright/test';
import { PRACTICE_A, PRACTICE_B, signInAs, signOut } from './helpers.ts';

const FRONT_EMAIL = 'e2e.frontdesk@example.test';
const FRONT_NAME = 'Front desk E2E (dummy)';
const THER_EMAIL = 'e2e.therapist@example.test';
const THER_NAME = 'Therapist E2E (dummy)';
const PRACTITIONER = 'Dr Practitioner A (dummy)';
const ROOM = 'Therapy room E2E (dummy)';

/** Today's date in India, as the app uses it. */
function indiaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

async function addPerson(page: Page, email: string, name: string, role: RegExp) {
  await page.getByRole('link', { name: 'People' }).click();
  const form = page.getByRole('form', { name: 'Add a person' });
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Name shown to colleagues').fill(name);
  const roles = form.getByRole('group', { name: 'Roles (tick one or more)' });
  await roles.getByRole('checkbox', { name: /^Data entry/ }).uncheck();
  await roles.getByRole('checkbox', { name: role }).check();
  await form.getByRole('button', { name: 'Add person' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${name}`);
}

async function addPatient(page: Page, code: string) {
  await page.getByRole('link', { name: 'Practice records' }).click();
  await page.getByLabel('New patient code').fill(code);
  await page.getByRole('button', { name: 'Add patient' }).click();
  await expect(page.getByRole('heading', { name: `Patient ${code}` })).toBeVisible();
}

async function book(page: Page, code: string, kind: string, withWhom: string, time: string, room?: string) {
  const form = page.getByRole('form', { name: 'Book an appointment' });
  await form.getByLabel('Patient code').fill(code);
  await form.getByLabel('Type').selectOption({ label: kind });
  await form.getByLabel('With').selectOption({ label: withWhom });
  if (room) await form.getByLabel('Room').selectOption({ label: room });
  await form.getByLabel('Date').fill(indiaToday());
  await form.getByLabel('Start time').fill(time);
  await form.getByLabel('Length').selectOption({ label: '30 minutes' });
  await form.getByRole('button', { name: 'Book' }).click();
}

async function apiGet(page: Page, url: string) {
  return page.evaluate(async (u) => {
    const res = await fetch(u, { headers: { authorization: `Bearer ${sessionStorage.getItem('practice.accessToken')}` } });
    return { status: res.status, body: await res.text() };
  }, url);
}

test('book, check in and start a visit; double booking refused; another practice sees nothing', async ({ page }) => {
  // The admin adds a front desk person, a therapist and a therapy room.
  await signInAs(page, 'Practice A admin');
  await addPerson(page, FRONT_EMAIL, FRONT_NAME, /^Front desk/);
  await addPerson(page, THER_EMAIL, THER_NAME, /^Therapist/);
  await page.getByRole('link', { name: 'Appointments' }).click();
  await page.getByRole('link', { name: 'Therapy rooms' }).click();
  await page.getByLabel('New room name').fill(ROOM);
  await page.getByRole('button', { name: 'Add room' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${ROOM}.`);
  await signOut(page);

  // Front desk adds three patients and books two of them.
  await signInAs(page, `${FRONT_EMAIL} (invited)`);
  for (const code of ['E2E21', 'E2E22', 'E2E23']) await addPatient(page, code);
  await page.getByRole('link', { name: 'Appointments' }).click();
  await book(page, 'E2E21', 'In clinic', PRACTITIONER, '20:00');
  await expect(page.getByRole('status')).toContainText(`Booked E2E21 with ${PRACTITIONER}`);
  await book(page, 'E2E23', 'Therapy', THER_NAME, '21:00', ROOM);
  await expect(page.getByRole('status')).toContainText(`Booked E2E23 with ${THER_NAME}`);

  // The same practitioner, or the same room, at an overlapping time is refused.
  await book(page, 'E2E22', 'In clinic', PRACTITIONER, '20:15');
  await expect(page.getByRole('alert')).toContainText('This person already has an appointment at that time.');
  await book(page, 'E2E22', 'Therapy', PRACTITIONER, '21:15', ROOM);
  await expect(page.getByRole('alert')).toContainText('This room is already booked at that time.');
  await expect(page.getByRole('region', { name: /\d{4}/ }).getByText(/· E2E22 ·/)).toHaveCount(0);

  // Front desk checks the patient in from today's queue; only practitioners can start the visit.
  await page.getByRole('link', { name: "Today's queue" }).click();
  await page.getByRole('button', { name: 'Check in E2E21' }).click();
  await expect(page.getByRole('status')).toContainText('Checked in E2E21.');
  const waiting = page.getByRole('region', { name: 'Waiting' });
  await expect(waiting.getByRole('listitem').filter({ hasText: 'E2E21' })).toContainText(/No\. \d+/);
  await expect(page.getByRole('button', { name: 'Start visit for E2E21' })).toHaveCount(0);
  await signOut(page);

  // The practitioner starts the visit from the queue and saves it; it is linked to the appointment.
  await signInAs(page, 'Practice A practitioner');
  await page.getByRole('link', { name: "Today's queue" }).click();
  await page.getByRole('button', { name: 'Start visit for E2E21' }).click();
  await expect(page.getByRole('heading', { name: 'Add new visit' })).toBeVisible();
  const complaint = page.getByRole('group', { name: 'Complaints 1' });
  await complaint.getByRole('textbox', { name: 'Complaint', exact: true }).fill('dummy cough');
  await complaint.getByRole('combobox', { name: 'Severity', exact: true }).selectOption({ label: 'Mild · सौम्य' });
  await page.getByRole('button', { name: 'Save as draft' }).click();
  await expect(page.getByRole('status')).toContainText('as a draft');
  await page.getByRole('link', { name: "Today's queue" }).click();
  const withPract = page.getByRole('region', { name: 'With a practitioner' });
  await expect(withPract.getByRole('link', { name: 'Open the visit' })).toBeVisible();
  await withPract.getByRole('button', { name: 'Finish E2E21' }).click();
  await expect(page.getByRole('region', { name: 'Finished' }).getByRole('listitem').filter({ hasText: 'E2E21' })).toContainText('Done');
  await signOut(page);

  // Front desk never gets a way into the visit.
  await signInAs(page, `${FRONT_EMAIL} (invited)`);
  await page.getByRole('link', { name: "Today's queue" }).click();
  await expect(page.getByRole('region', { name: 'Finished' }).getByRole('listitem').filter({ hasText: 'E2E21' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the visit' })).toHaveCount(0);
  await signOut(page);

  // Practice B sees none of it: not on its own calendar, not by address, not through the API.
  await signInAs(page, 'Practice B admin');
  await page.getByRole('link', { name: 'Appointments' }).click();
  await expect(page.getByRole('heading', { name: 'Appointments' })).toBeVisible();
  await expect(page.getByText(/E2E2\d/)).toHaveCount(0);
  await page.goto(`/practices/${PRACTICE_A}/queue`);
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
  const day = indiaToday();
  for (const url of [`/api/practices/${PRACTICE_A}/appointments?from=${day}&to=${day}`, `/api/practices/${PRACTICE_A}/rooms`]) {
    const r = await apiGet(page, url);
    expect([403, 404]).toContain(r.status);
    expect(r.body).not.toContain('E2E2');
    expect(r.body).not.toContain(ROOM);
  }
  const own = await apiGet(page, `/api/practices/${PRACTICE_B}/appointments?from=${day}&to=${day}`);
  expect(own.status).toBe(200);
  expect(own.body).not.toContain('E2E2');
});
