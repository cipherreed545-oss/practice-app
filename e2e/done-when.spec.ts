// PLAN.md, Phase 2 "Done when": an operator can enter a patient's old visits in date order and see
// the timeline. Plus: another practice cannot see any of it. Dummy data only.
import { expect, test } from '@playwright/test';
import { addOldVisit, signInAs } from './helpers.ts';

test('an operator enters old visits out of order and sees the timeline in date order', async ({ page }) => {
  await signInAs(page, 'Practice A data entry');

  await page.getByLabel('New patient code').fill('e2e01');
  await page.getByRole('button', { name: 'Add patient' }).click();
  await expect(page.getByRole('heading', { name: 'Patient E2E01' })).toBeVisible();
  const patientUrl = page.url();

  await addOldVisit(page, '2020-01-10', 'First visit', 'cough', 'Dummy churna');
  await addOldVisit(page, '2020-06-05', 'Follow-up', 'no cough', 'Dummy vati');
  // Entered late: a page found later in the paper file.
  await addOldVisit(page, '2020-03-01', 'Follow-up', 'less cough', 'Dummy kashaya');

  const items = page.getByRole('region', { name: 'Timeline' }).getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('10 Jan 2020 · First visit');
  await expect(items.nth(0)).toContainText('Earliest visit');
  await expect(items.nth(1)).toContainText('1 Mar 2020 · Follow-up');
  await expect(items.nth(1)).toContainText('51 days after the previous visit');
  await expect(items.nth(1)).toContainText('Medicines: Dummy kashaya');
  await expect(items.nth(2)).toContainText('5 Jun 2020 · Follow-up');
  await expect(items.nth(2)).toContainText('96 days after the previous visit');
  for (let i = 0; i < 3; i++) await expect(items.nth(i)).toContainText('Draft');

  // Open a visit: it shows what was saved, including the original text.
  await items.nth(1).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Visit on 1 Mar 2020' })).toBeVisible();
  await expect(page.getByLabel('Original text, as written')).toHaveValue('[name] c/o less cough. Dummy record.');
  await expect(page.getByRole('group', { name: 'Complaints 1' }).getByRole('combobox', { name: 'Severity', exact: true })).toHaveValue('mild');

  // Practice B sees none of it.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signInAs(page, 'Practice B data entry');
  await expect(page.getByRole('link', { name: 'P001' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'E2E01' })).toHaveCount(0);
  await page.goto(patientUrl.replace('a0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b'));
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
  await page.goto(patientUrl);
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
});
