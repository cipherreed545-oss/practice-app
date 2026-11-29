// PLAN.md, Phase 4 "Done when": practice A cannot open practice B's files.
// In a real browser: upload dummy page images, enter a visit with the scan beside the form (zoom,
// rotate, link pages), review it as a practitioner, and prove practice B cannot open A's image.
// The pages are generated test patterns, never real scans.
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { PRACTICE_A, signInAs, signOut } from './helpers.ts';

async function dummyPage(n: number): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="840"><rect width="100%" height="100%" fill="#f4f1e8"/>` +
    `<text x="60" y="140" font-size="48" font-family="sans-serif">DUMMY PAGE ${n}</text>` +
    `<text x="60" y="220" font-size="28" font-family="sans-serif">Test pattern for automated tests</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

async function fetchAs(page: Page, url: string) {
  return page.evaluate(async (u) => {
    const res = await fetch(u, { headers: { authorization: `Bearer ${sessionStorage.getItem('practice.accessToken')}` } });
    return { status: res.status, type: res.headers.get('content-type'), body: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
  }, url);
}

test('pages are uploaded, shown beside the form, linked to a visit, and closed to practice B', async ({ page }) => {
  // Data entry adds a patient and uploads three pages; the first is the identity page.
  await signInAs(page, 'Practice A data entry');
  await page.getByLabel('New patient code').fill('E2E03');
  await page.getByRole('button', { name: 'Add patient' }).click();
  await expect(page.getByRole('heading', { name: 'Patient E2E03' })).toBeVisible();
  const scanned = page.getByRole('region', { name: 'Scanned pages' });
  await scanned.getByLabel('Page number of the first file').fill('1');
  await scanned.getByLabel(/The first file is an identity page/).check();
  await scanned.getByLabel(/Upload page images/).setInputFiles(
    await Promise.all([1, 2, 3].map(async (n) => ({ name: `scan_000${n}.jpg`, mimeType: 'image/jpeg', buffer: await dummyPage(n) }))),
  );
  await expect(scanned.getByText('Uploaded 3 of 3 pages.')).toBeVisible();
  await expect(scanned.getByText('Identity page: practitioners and admins only')).toBeVisible();
  await expect(scanned.getByRole('img', { name: 'Scanned page 2' })).toBeVisible();

  // Enter an old visit with the scan beside the form.
  await page.getByRole('link', { name: 'Add old visit from paper' }).click();
  const viewer = page.getByRole('region', { name: 'Page viewer' });
  await expect(viewer.getByText(/Page 1 \(1 of 3\) · identity page/)).toBeVisible();
  await viewer.getByRole('button', { name: 'Next page' }).click();
  const img = viewer.getByRole('img', { name: 'Scanned page 2' });
  await expect(img).toBeVisible();
  expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(600);   // the real image arrived
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  await expect(viewer.getByLabel('Zoom level')).toHaveText('125%');
  await viewer.getByRole('button', { name: 'Rotate right' }).click();
  await expect(img).toHaveAttribute('style', /rotate\(90deg\)/);
  await viewer.getByLabel('This page belongs to this visit').check();
  await viewer.getByRole('button', { name: 'Next page' }).click();
  await viewer.getByLabel('This page belongs to this visit').check();
  await expect(page.getByLabel('Page reference')).toHaveValue('File E2E03, pages 2–3');
  await page.getByLabel('Visit date *').fill('2022-08-09');
  await page.getByRole('group', { name: 'Complaints 1' }).getByRole('textbox', { name: 'Complaint', exact: true }).fill('headache');
  await page.getByRole('button', { name: 'Save as draft' }).click();
  await expect(page.getByRole('status')).toContainText('as a draft');
  const timeline = page.getByRole('region', { name: 'Timeline' });
  await expect(timeline).toContainText('2 scanned pages');

  // Note the addresses of A's visit and of A's page 2 image, for the practice B check below.
  await timeline.getByRole('link', { name: /9 Aug 2022/ }).click();
  const visitUrl = page.url();
  const patientId = await page.evaluate(async ({ org, url }) => {
    const id = url.split('/visits/')[1];
    const res = await fetch(`/api/practices/${org}/visits/${id}`, { headers: { authorization: `Bearer ${sessionStorage.getItem('practice.accessToken')}` } });
    return (await res.json()).patientId as string;
  }, { org: PRACTICE_A, url: visitUrl });
  const list = await page.evaluate(async ({ org, pid }) => {
    const res = await fetch(`/api/practices/${org}/patients/${pid}/scans`, { headers: { authorization: `Bearer ${sessionStorage.getItem('practice.accessToken')}` } });
    return (await res.json()).scans as { id: string; pageNumber: number }[];
  }, { org: PRACTICE_A, pid: patientId });
  const page1 = list.find((s) => s.pageNumber === 1)!.id;
  const page2 = list.find((s) => s.pageNumber === 2)!.id;
  // Data entry cannot open the identity page, even directly.
  expect((await fetchAs(page, `/api/practices/${PRACTICE_A}/scans/${page1}/image`)).status).toBe(403);
  await signOut(page);

  // The practitioner reviews with the linked pages beside the form; the rotation was kept.
  await signInAs(page, 'Practice A practitioner');
  await page.goto(visitUrl);
  const reviewViewer = page.getByRole('region', { name: 'Page viewer' });
  await expect(reviewViewer.getByText('Page 2 (2 of 3)')).toBeVisible();
  await expect(reviewViewer.getByLabel('This page belongs to this visit')).toBeChecked();
  await expect(reviewViewer.getByRole('img', { name: 'Scanned page 2' })).toHaveAttribute('style', /rotate\(90deg\)/);
  await reviewViewer.getByRole('button', { name: 'Previous page' }).click();
  await expect(reviewViewer.getByRole('img', { name: 'Scanned page 1' })).toBeVisible();   // identity page opens for them
  expect((await fetchAs(page, `/api/practices/${PRACTICE_A}/scans/${page2}/image`))).toMatchObject({ status: 200, type: 'image/jpeg' });
  await signOut(page);

  // Practice B cannot open A's image or visit, by any address.
  await signInAs(page, 'Practice B practitioner');
  for (const org of [PRACTICE_A, 'b0000000-0000-0000-0000-00000000000b']) {
    expect(await fetchAs(page, `/api/practices/${org}/scans/${page2}/image`)).toEqual({ status: 404, type: expect.stringContaining('json'), body: { error: 'Not found.' } });
  }
  await page.goto(visitUrl);
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
});
