// Steps shared by the browser tests. Dummy data only.
import { expect, type Page } from '@playwright/test';

export const PRACTICE_A = 'a0000000-0000-0000-0000-00000000000a';
export const PRACTICE_B = 'b0000000-0000-0000-0000-00000000000b';

export async function signInAs(page: Page, who: string) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: who }).click();
  await expect(page.getByRole('heading', { name: 'Patients' })).toBeVisible();
}

export async function addOldVisit(page: Page, date: string, type: 'First visit' | 'Follow-up', complaint: string, medicine: string) {
  await page.getByRole('link', { name: 'Add old visit from paper' }).click();
  await expect(page.getByRole('heading', { name: 'Add old visit from paper' })).toBeVisible();
  await page.getByLabel('Visit date *').fill(date);
  await page.getByLabel('Visit type *').selectOption({ label: type === 'First visit' ? 'First visit · पहिली भेट' : 'Follow-up · पुढील भेट' });
  await page.getByLabel('Original text, as written').fill(`[name] c/o ${complaint}. Dummy record.`);
  await page.getByLabel('Page reference').fill(`File E2E, visit of ${date}`);
  const row = page.getByRole('group', { name: 'Complaints 1' });
  await row.getByRole('textbox', { name: 'Complaint', exact: true }).fill(complaint);
  await row.getByRole('combobox', { name: 'Severity', exact: true }).selectOption({ label: 'Mild · सौम्य' });
  await page.getByRole('group', { name: 'Medicines 1' }).getByLabel('Medicine', { exact: true }).fill(medicine);  // a text box, or a combobox once the practice has a medicine list
  await page.getByRole('button', { name: 'Save as draft' }).click();
  await expect(page.getByRole('status')).toContainText('as a draft');
}

export async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
}
