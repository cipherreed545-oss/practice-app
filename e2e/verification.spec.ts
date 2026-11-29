// PLAN.md, Phase 3 "Done when": operators cannot verify, and the review queue works.
// The whole loop in a real browser: enter, send back with a note, fix, verify; data entry is refused
// by the screens and by the API; practice B sees none of it. Dummy data only.
import { expect, test, type Page } from '@playwright/test';
import { PRACTICE_A, addOldVisit, signInAs, signOut } from './helpers.ts';

/** The number shown in the header link "Review queue (n)". Other tests may have left drafts too. */
async function waitingCount(page: Page): Promise<number> {
  const link = page.getByRole('link', { name: /^Review queue \(\d+\)$/ });
  await expect(link).toBeVisible();
  return Number((await link.textContent())!.match(/\((\d+)\)/)![1]);
}

async function openPatient(page: Page, code: string) {
  await page.getByRole('link', { name: code, exact: true }).click();
  await expect(page.getByRole('heading', { name: `Patient ${code}` })).toBeVisible();
}

test('a practitioner reviews, sends back and verifies; data entry cannot verify', async ({ page }) => {
  // Data entry enters an old visit. No review queue for them.
  await signInAs(page, 'Practice A data entry');
  await expect(page.getByRole('link', { name: /Review queue/ })).toHaveCount(0);
  await page.getByLabel('New patient code').fill('E2E02');
  await page.getByRole('button', { name: 'Add patient' }).click();
  await addOldVisit(page, '2021-02-03', 'First visit', 'joint pain', 'Dummy taila');
  await signOut(page);

  // The practitioner finds it in the queue and sends it back with a note.
  await signInAs(page, 'Practice A practitioner');
  const waitingBefore = await waitingCount(page);
  expect(waitingBefore).toBeGreaterThanOrEqual(1);
  await page.getByRole('link', { name: /^Review queue/ }).click();
  const group = page.getByRole('region', { name: 'Patient E2E02' });
  await expect(group).toContainText('3 Feb 2021 · First visit');
  await expect(group).toContainText('entered from paper by Data entry A (dummy)');
  await group.getByRole('link', { name: /3 Feb 2021/ }).click();
  await expect(page.getByRole('complementary', { name: 'Paper record' })).toContainText('[name] c/o joint pain. Dummy record.');
  await page.getByRole('button', { name: 'Send back with a note' }).click();
  await page.getByLabel('What needs checking?').fill('Dose missing, check the page');
  await page.getByRole('button', { name: 'Send back', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('back with your note');
  await signOut(page);

  // Data entry sees the note, has no Verify button, and the API refuses them too. They fix the visit.
  await signInAs(page, 'Practice A data entry');
  await openPatient(page, 'E2E02');
  await expect(page.getByRole('region', { name: 'Timeline' })).toContainText('Sent back by Dr Practitioner A (dummy)');
  await page.getByRole('region', { name: 'Timeline' }).getByRole('link', { name: /3 Feb 2021/ }).click();
  await expect(page.getByRole('note')).toContainText('Dose missing, check the page');
  await expect(page.getByRole('button', { name: 'Verify' })).toHaveCount(0);
  const visitId = page.url().split('/visits/')[1]!.split('?')[0]!;
  const refused = await page.evaluate(async ({ org, id }) => {
    const token = sessionStorage.getItem('practice.accessToken');
    const visit = await (await fetch(`/api/practices/${org}/visits/${id}`, { headers: { authorization: `Bearer ${token}` } })).json();
    const res = await fetch(`/api/practices/${org}/visits/${id}/verify`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ version: visit.version }),
    });
    return { status: res.status, body: await res.json() };
  }, { org: PRACTICE_A, id: visitId });
  expect(refused).toEqual({ status: 403, body: { error: 'Only a practitioner can verify a visit.' } });
  await page.getByRole('group', { name: 'Medicines 1' }).getByRole('textbox', { name: 'Dose', exact: true }).fill('5 ml');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toContainText('as a draft');
  await signOut(page);

  // The practitioner sees it was changed, and verifies it. The queue is then empty.
  await signInAs(page, 'Practice A practitioner');
  expect(await waitingCount(page)).toBe(waitingBefore);   // sending back does not take it out of the queue
  await page.getByRole('link', { name: /^Review queue/ }).click();
  await expect(page.getByRole('region', { name: 'Patient E2E02' })).toContainText('(changed since)');
  await page.getByRole('region', { name: 'Patient E2E02' }).getByRole('link', { name: /3 Feb 2021/ }).click();
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Verified the visit on 3 Feb 2021');
  await expect(page.getByRole('region', { name: 'Patient E2E02' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: `Review queue (${waitingBefore - 1})` })).toBeVisible();
  await signOut(page);

  // Data entry sees who verified it, and can no longer change it.
  await signInAs(page, 'Practice A data entry');
  await openPatient(page, 'E2E02');
  const timeline = page.getByRole('region', { name: 'Timeline' });
  await expect(timeline).toContainText('Verified');
  await expect(timeline).toContainText('verified by Dr Practitioner A (dummy)');
  await timeline.getByRole('link', { name: /3 Feb 2021/ }).click();
  await expect(page.getByText('This visit has been verified. Only a practitioner or admin can change it.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Save/ })).toHaveCount(0);
  await signOut(page);

  // Practice B's practitioner sees an empty queue and none of A's patients.
  await signInAs(page, 'Practice B practitioner');
  await page.getByRole('link', { name: 'Review queue (0)' }).click();
  await expect(page.getByText('Nothing is waiting for review.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Patient E2E02' })).toHaveCount(0);
});
