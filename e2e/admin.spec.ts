// Phase 5 in a real browser: an admin invites a practitioner, who adds identity details and consent;
// data entry cannot see the name; the admin removes the practitioner, who is locked out at once and,
// with no practice left, is no longer offered at sign-in (F17); practice B sees none of it. Dummy people and identities only.
import { expect, test, type Page } from '@playwright/test';
import { PRACTICE_A, PRACTICE_B, signInAs, signOut } from './helpers.ts';

const EMAIL = 'e2e.practitioner@example.test';
const NAME = 'Dr E2E (dummy)';
const PATIENT_NAME = 'Dummy E2E Person';

async function apiGet(page: Page, url: string, token?: string) {
  return page.evaluate(async ([u, t]) => {
    const res = await fetch(u!, { headers: { authorization: `Bearer ${t ?? sessionStorage.getItem('practice.accessToken')}` } });
    return { status: res.status, body: await res.text() };
  }, [url, token] as const);
}

test('people, identity details and consent, end to end', async ({ page }) => {
  // The admin adds a practitioner.
  await signInAs(page, 'Practice A admin');
  await page.getByRole('link', { name: 'People' }).click();
  const form = page.getByRole('form', { name: 'Add a person' });
  await form.getByLabel('Email').fill(EMAIL);
  await form.getByLabel('Name shown to colleagues').fill(NAME);
  const roles = form.getByRole('group', { name: 'Roles (tick one or more)' });
  await roles.getByRole('checkbox', { name: /^Data entry/ }).uncheck();
  await roles.getByRole('checkbox', { name: /^Practitioner/ }).check();
  await form.getByRole('button', { name: 'Add person' }).click();
  await expect(page.getByRole('status')).toContainText(`Added ${NAME} as practitioner`);
  await signOut(page);

  // The new practitioner signs in (the local stand-in for Cognito lists them) and records a patient's details.
  await signInAs(page, `${EMAIL} (invited)`);
  await page.getByLabel('New patient code').fill('E2E04');
  await page.getByRole('button', { name: 'Add patient' }).click();
  await expect(page.getByRole('heading', { name: 'Patient E2E04' })).toBeVisible();
  const patientUrl = page.url();
  const identity = page.getByRole('region', { name: 'Identity details' });
  await expect(identity.getByText('No identity details yet.')).toBeVisible();
  await identity.getByRole('button', { name: 'Add identity details' }).click();
  await identity.getByLabel('Full name *').fill(PATIENT_NAME);
  await identity.getByLabel('Phone').fill('0000000000');
  await identity.getByLabel('Address').fill('Dummy road, Dummy town');
  await identity.getByRole('button', { name: 'Save identity details' }).click();
  await expect(identity.getByText(PATIENT_NAME)).toBeVisible();

  const consent = page.getByRole('form', { name: 'Record consent' });
  await expect(consent.getByText(/a draft that a lawyer has not approved yet/)).toBeVisible();
  await consent.getByLabel('Purpose').selectOption({ label: 'Keeping a care record' });
  await consent.getByRole('button', { name: 'Record consent' }).click();
  await expect(consent.getByRole('status')).toContainText('Recorded: Keeping a care record, given by the patient.');
  await expect(page.getByRole('row', { name: /Keeping a care record/ })).toContainText(`by you`);

  // Find by name works for them.
  await page.getByRole('link', { name: '← Patients' }).click();
  await page.getByRole('region', { name: 'Find by name' }).getByLabel(/Patient's name/).fill('e2e person');
  await expect(page.getByRole('link', { name: PATIENT_NAME })).toBeVisible();
  // Kept to show below that the sign-in they already hold stops working when they are removed.
  const practitionerToken = (await page.evaluate(() => sessionStorage.getItem('practice.accessToken')))!;
  await signOut(page);

  // Data entry sees the consent status but never the name.
  await signInAs(page, 'Practice A data entry');
  await expect(page.getByRole('region', { name: 'Find by name' })).toHaveCount(0);
  await page.goto(patientUrl);
  await expect(page.getByRole('row', { name: /Keeping a care record/ })).toContainText(`Given`);
  await expect(page.getByRole('row', { name: /Keeping a care record/ })).toContainText(NAME);
  await expect(page.getByText('Names, phone numbers and addresses are shown to practitioners, admins and front desk only.')).toBeVisible();
  await expect(page.getByText(PATIENT_NAME)).toHaveCount(0);
  const patientId = patientUrl.split('/patients/')[1]!;
  const direct = await apiGet(page, `/api/practices/${PRACTICE_A}/patients/${patientId}/identity`);
  expect(direct.status).toBe(403);
  expect(direct.body).not.toContain(PATIENT_NAME);
  await signOut(page);

  // The admin sees who viewed the patient's identity details (Phase 6 access log)...
  await signInAs(page, 'Practice A admin');
  await page.goto(patientUrl);
  const views = page.getByRole('region', { name: 'Who has viewed this patient' });
  const practitionerRow = views.getByRole('row', { name: new RegExp(NAME.replace(/[()]/g, '\\$&')) });
  await expect(practitionerRow).toContainText('Yes');   // they saw the name, phone and address
  await expect(views.getByRole('row', { name: /Data entry A \(dummy\)/ })).toContainText('No');
  await expect(views).not.toContainText(PATIENT_NAME);

  // ...then removes the practitioner, who is locked out at once.
  await page.getByRole('link', { name: 'People' }).click();
  await page.getByRole('button', { name: `Remove ${NAME}` }).click();
  await page.getByRole('button', { name: 'Yes, remove' }).click();
  await expect(page.getByRole('status')).toContainText(`Removed ${NAME}.`);
  await expect(page.getByRole('region', { name: 'Removed' })).toContainText(EMAIL);
  await signOut(page);

  // The sign-in they already held is refused at once, and with no practice left their account is
  // turned off, so the sign-in page no longer offers them.
  expect((await apiGet(page, `/api/practices/${PRACTICE_A}/patients`, practitionerToken)).status).toBe(404);
  expect((await apiGet(page, `/api/practices/${PRACTICE_A}/patients/${patientUrl.split('/patients/')[1]}`, practitionerToken)).status).toBe(404);
  await expect(page.getByRole('button', { name: 'Practice A admin' })).toBeVisible();
  await expect(page.getByRole('button', { name: `${EMAIL} (invited)` })).toHaveCount(0);

  // Practice B sees none of it.
  await signInAs(page, 'Practice B admin');
  await page.getByRole('link', { name: 'People' }).click();
  await expect(page.getByRole('region', { name: 'In this practice' })).toBeVisible();
  await expect(page.getByText(EMAIL)).toHaveCount(0);
  for (const org of [PRACTICE_A, PRACTICE_B]) {
    const res = await apiGet(page, `/api/practices/${org}/patients/${patientId}/identity`);
    expect(res.status).toBe(404);
    expect(res.body).not.toContain(PATIENT_NAME);
  }
});
