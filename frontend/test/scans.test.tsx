// Scan screens with a fake API. Dummy data only; the "images" here are tiny stand-in files.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse, Scan } from '@practice/shared';
import { pageReference } from '../src/scans.tsx';
import { A, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const PID = 'a2000000-0000-0000-0000-000000000001';
const patientApi = `/api/practices/${A}/patients/${PID}`;
const mePract: MeResponse = { userId: 'a1000000-0000-0000-0000-000000000002', email: 'p@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration: 'checked' }] };
const patient = { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, consents: [] };

function scan(n: number, over: Partial<Scan> = {}): Scan {
  return { id: `s${n}`, patientId: PID, pageNumber: n, rotation: 0, isIdentityPage: false, status: 'active', contentType: 'image/jpeg',
    byteSize: 1000, width: 300, height: 400, uploadedBy: meA.userId, uploadedAt: '2026-01-05T10:00:00Z', visitIds: [], ...over };
}
const image = (id: string) => `GET /api/practices/${A}/scans/${id}/image`;

describe('page reference', () => {
  it('describes the linked pages in page order', () => {
    const scans = [scan(8), scan(7), scan(1), scan(3), scan(4)];
    expect(pageReference('P001', scans, ['s8', 's7'])).toBe('File P001, pages 7–8');
    expect(pageReference('P001', scans, ['s3'])).toBe('File P001, page 3');
    expect(pageReference('P001', scans, ['s4', 's1', 's3'])).toBe('File P001, pages 1, 3–4');
    expect(pageReference('P001', scans, [])).toBe('');
  });
});

describe('scanned pages on the patient page', () => {
  function setup(me: MeResponse, scans: Scan[], uploadReply?: (url: URL) => { status?: number; body?: unknown }) {
    signedIn();
    return fakeApi({
      'GET /api/me': { body: me },
      [`GET ${patientApi}`]: { body: patient },
      [`GET ${patientApi}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
      [`GET ${patientApi}/scans`]: { body: { scans } },
      [`POST ${patientApi}/scans`]: uploadReply ?? ((url) => ({ status: 201, body: scan(Number(url.searchParams.get('pageNumber'))) })),
      [`PATCH /api/practices/${A}/scans/s2`]: { body: scan(2, { status: 'withdrawn' }) },
      [image('s1')]: { body: 'img' }, [image('s2')]: { body: 'img' },
    });
  }

  it('uploads files in name order, numbered from the first page, sending only the images', async () => {
    const calls = setup(meA, []);
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Scanned pages' }));
    await userEvent.type(section.getByLabelText('Page number of the first file'), '1');
    await userEvent.click(section.getByLabelText(/The first file is an identity page/));
    const second = new File(['two'], 'Ramesh Patil IMG_0002.jpg', { type: 'image/jpeg' });
    const first = new File(['one'], 'Ramesh Patil IMG_0001.jpg', { type: 'image/jpeg' });
    await userEvent.upload(section.getByLabelText(/Upload page images/), [second, first]);
    expect(await section.findByText('Uploaded 2 of 2 pages.')).toBeInTheDocument();

    const uploads = calls.filter((c) => c.method === 'POST');
    expect(uploads.map((c) => c.url.search)).toEqual(['?pageNumber=1&identityPage=true', '?pageNumber=2']);
    expect(uploads[0]!.body).toBe(first);
    expect(uploads[1]!.body).toBe(second);
    expect(uploads.every((c) => c.contentType === 'image/jpeg')).toBe(true);
    expect(uploads.some((c) => c.url.href.includes('Ramesh'))).toBe(false);   // the file name never leaves the browser
  });

  it('lists the pages that could not be uploaded, with the reason', async () => {
    setup(meA, [], () => ({ status: 409, body: { error: 'This image was already uploaded for this patient (page 4).' } }));
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Scanned pages' }));
    await userEvent.upload(section.getByLabelText(/Upload page images/), [new File(['x'], 'a.jpg', { type: 'image/jpeg' })]);
    expect(await section.findByText('Uploaded 0 of 1 page.')).toBeInTheDocument();
    expect(section.getByText('Page 1: This image was already uploaded for this patient (page 4).')).toBeInTheDocument();
  });

  it("does not fetch identity pages for data entry, and they cannot unmark them", async () => {
    const calls = setup(meA, [scan(1, { isIdentityPage: true }), scan(2)]);
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Scanned pages' }));
    expect(await section.findByText('Identity page: practitioners and admins only')).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.url.pathname.endsWith('/s2/image'))).toBe(true));
    expect(calls.some((c) => c.url.pathname.endsWith('/s1/image'))).toBe(false);
    expect(section.queryByRole('button', { name: 'Not an identity page' })).not.toBeInTheDocument();
  });

  it('shows identity pages to practitioners, who can unmark them', async () => {
    const calls = setup(mePract, [scan(1, { isIdentityPage: true })]);
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Scanned pages' }));
    expect(await section.findByRole('img', { name: 'Scanned page 1' })).toBeInTheDocument();
    expect(section.getByRole('button', { name: 'Not an identity page' })).toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname.endsWith('/s1/image'))).toBe(true);
  });

  it('withdraws a page', async () => {
    const calls = setup(meA, [scan(2)]);
    renderAt(`/practices/${A}/patients/${PID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw page 2' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'withdrawn' }));
  });
});

describe('the page viewer beside the form', () => {
  function setup() {
    signedIn();
    return fakeApi({
      'GET /api/me': { body: meA },
      [`GET ${patientApi}`]: { body: patient },
      [`GET ${patientApi}/scans`]: { body: { scans: [scan(1, { isIdentityPage: true }), scan(2), scan(3)] } },
      [`PATCH /api/practices/${A}/scans/s2`]: { body: scan(2, { rotation: 90 }) },
      [`POST ${patientApi}/visits`]: { status: 201, body: { visit: { visitDate: '2020-01-10', status: 'draft' }, warnings: [] } },
      [`GET ${patientApi}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
      [image('s2')]: { body: 'img' }, [image('s3')]: { body: 'img' },
    });
  }

  it('pages, zooms, rotates and links pages, filling in the page reference', async () => {
    const calls = setup();
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=historical`);
    const viewer = within(await screen.findByRole('region', { name: 'Page viewer' }));
    expect(viewer.getByText(/Page 1 \(1 of 3\) · identity page/)).toBeInTheDocument();
    expect(viewer.getByText('Identity page: practitioners and admins only')).toBeInTheDocument();

    await userEvent.click(viewer.getByRole('button', { name: 'Next page' }));
    expect(viewer.getByText('Page 2 (2 of 3)')).toBeInTheDocument();
    expect(await viewer.findByRole('img', { name: 'Scanned page 2' })).toBeInTheDocument();

    await userEvent.click(viewer.getByRole('button', { name: 'Zoom in' }));
    expect(viewer.getByLabelText('Zoom level')).toHaveTextContent('125%');
    expect(screen.getByTestId('page-box')).toHaveStyle({ width: '125%' });
    await userEvent.click(viewer.getByRole('button', { name: 'Fit to width' }));
    expect(viewer.getByLabelText('Zoom level')).toHaveTextContent('100%');

    await userEvent.click(viewer.getByRole('button', { name: 'Rotate right' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ rotation: 90 }));

    await userEvent.click(viewer.getByLabelText('This page belongs to this visit'));
    await userEvent.click(viewer.getByRole('button', { name: 'Next page' }));
    await userEvent.click(viewer.getByLabelText('This page belongs to this visit'));
    expect(screen.getByLabelText('Page reference')).toHaveValue('File P001, pages 2–3');

    await userEvent.type(screen.getByLabelText('Visit date *'), '2020-01-10');
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ scanIds: ['s2', 's3'], sourcePageRef: 'File P001, pages 2–3' }));
  });

  it('keeps a page reference someone typed', async () => {
    setup();
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=historical`);
    const viewer = within(await screen.findByRole('region', { name: 'Page viewer' }));
    await userEvent.type(screen.getByLabelText('Page reference'), 'Loose sheet in file');
    await userEvent.click(viewer.getByRole('button', { name: 'Next page' }));
    await userEvent.click(viewer.getByLabelText('This page belongs to this visit'));
    expect(screen.getByLabelText('Page reference')).toHaveValue('Loose sheet in file');
  });
});
