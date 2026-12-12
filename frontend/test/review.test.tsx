// Phase 3 screens: the review queue and reviewing a visit, with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse, ReviewQueue, Visit } from '@practice/shared';
import { A, fakeApi, meA, renderAt, signedIn, MAIN_BRANCH } from './helpers.tsx';

const PRACT = 'a1000000-0000-0000-0000-000000000002';
const ENTRY = 'a1000000-0000-0000-0000-000000000003';
const mePract: MeResponse = { userId: PRACT, email: 'a.practitioner@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration: 'checked' }] };
const meAdmin: MeResponse = { userId: 'a1000000-0000-0000-0000-000000000001', email: 'a.admin@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['admin'], registration: null }] };
const VID = 'a3000000-0000-0000-0000-000000000001';
const PID = 'a2000000-0000-0000-0000-000000000001';
const visitApi = `/api/practices/${A}/visits/${VID}`;

const queue: ReviewQueue = {
  waiting: 3,
  nextOffset: null,
  visits: [
    { id: VID, patientId: PID, patientCode: 'P001', visitDate: '2020-01-10', visitType: 'first_visit', entryMode: 'historical', enteredBy: ENTRY, createdAt: '2026-01-05T10:00:00Z', sentBack: null },
    { id: 'v2', patientId: PID, patientCode: 'P001', visitDate: '2020-03-02', visitType: 'follow_up', entryMode: 'historical', enteredBy: ENTRY, createdAt: '2026-01-05T10:00:00Z',
      sentBack: { note: 'Dose unclear, check page 7', byUser: PRACT, at: '2026-01-06T10:00:00Z', changedSince: true } },
    { id: 'v3', patientId: 'p2', patientCode: 'P002', visitDate: '2019-05-05', visitType: 'first_visit', entryMode: 'new', enteredBy: PRACT, createdAt: '2026-01-05T10:00:00Z', sentBack: null },
  ],
};

function draft(over: Partial<Visit> = {}): Visit {
  return {
    id: VID, patientId: PID, patientCode: 'P001', visitDate: '2020-01-10', visitType: 'first_visit', entryMode: 'historical',
    status: 'draft', schemaVersion: '2.0', data: { complaints: { items: [{ complaint: 'cough' }] } },
    sourceText: '[name] c/o cough. 1-1-1 x 7 दि', sourcePageRef: 'File 1, page 3', dataOrigin: 'manual',
    enteredBy: ENTRY, verifiedBy: null, verifiedAt: null, createdAt: '2026-01-05T10:00:00Z', version: 'v1', reviews: [], scanIds: [], branchId: MAIN_BRANCH.id, possibleIdentifiers: [], ...over,
  };
}

describe('review queue', () => {
  it('shows practitioners how many visits wait, grouped by patient, with send-back notes', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: mePract }, [`GET /api/practices/${A}/review-queue`]: { body: queue } });
    renderAt(`/practices/${A}/review`);
    expect(await screen.findByRole('link', { name: 'Review queue (3)' })).toHaveAttribute('href', `/practices/${A}/review`);
    expect(await screen.findByText('3 visits are waiting for review.')).toBeInTheDocument();
    const p1 = within(screen.getByRole('region', { name: 'Patient P001' }));
    const items = p1.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('10 Jan 2020 · First visit · entered from paper by Data entry A (dummy)');
    expect(items[1]).toHaveTextContent('Sent back by you: Dose unclear, check page 7 (changed since)');
    expect(p1.getByRole('link', { name: /10 Jan 2020/ })).toHaveAttribute('href', `/practices/${A}/visits/${VID}?from=review`);
    expect(within(screen.getByRole('region', { name: 'Patient P002' })).getByText(/new visit by you/)).toBeInTheDocument();
  });

  it('tells admins only practitioners can verify', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meAdmin }, [`GET /api/practices/${A}/review-queue`]: { body: queue } });
    renderAt(`/practices/${A}/review`);
    expect(await screen.findByText(/Only practitioners can verify/)).toBeInTheDocument();
  });

  it('is not offered to data entry', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET /api/practices/${A}/patients`]: { body: { patients: [], nextAfter: null } } });
    renderAt(`/practices/${A}/patients`);
    await screen.findByRole('heading', { name: 'Patients' });
    expect(screen.queryByRole('link', { name: /Review queue/ })).not.toBeInTheDocument();
  });
});

describe('reviewing a visit', () => {
  it('shows the paper record beside the form, and verifies with the version read', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: draft() },
      [`POST ${visitApi}/verify`]: { body: draft({ status: 'verified', verifiedBy: PRACT }) },
      [`GET /api/practices/${A}/review-queue`]: { body: { ...queue, waiting: 2, visits: queue.visits.slice(1) } },
    });
    renderAt(`/practices/${A}/visits/${VID}?from=review`);
    const paper = within(await screen.findByRole('complementary', { name: 'Paper record' }));
    expect(paper.getByText('[name] c/o cough. 1-1-1 x 7 दि')).toBeInTheDocument();
    expect(paper.getByText('File 1, page 3')).toBeInTheDocument();
    expect(await screen.findByText(/entered by Data entry A \(dummy\)/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('Verified the visit on 10 Jan 2020 (patient P001).')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review queue' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ version: 'v1' });
  });

  it('offers "Save changes and verify" once something is changed', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: draft() },
      [`PATCH ${visitApi}`]: { body: { visit: draft({ status: 'verified' }), warnings: [] } },
      [`GET /api/practices/${A}/review-queue`]: { body: queue },
    });
    renderAt(`/practices/${A}/visits/${VID}?from=review`);
    const complaint = within(await screen.findByRole('group', { name: 'Complaints 1' }));
    expect(screen.queryByRole('button', { name: 'Save changes and verify' })).not.toBeInTheDocument();
    await userEvent.type(complaint.getByLabelText('Complaint'), ' at night');
    expect(screen.queryByRole('button', { name: 'Verify' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save changes and verify' }));
    expect(await screen.findByText(/Saved and verified the visit on 10 Jan 2020/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ version: 'v1', verify: true, data: { complaints: { items: [{ complaint: 'cough at night' }] } } });
  });

  it('sends a visit back with a note', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: draft() },
      [`POST ${visitApi}/send-back`]: { body: draft() },
      [`GET /api/practices/${A}/review-queue`]: { body: queue },
    });
    renderAt(`/practices/${A}/visits/${VID}?from=review`);
    await userEvent.click(await screen.findByRole('button', { name: 'Send back with a note' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send back' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Write a note saying what needs checking.');
    await userEvent.type(screen.getByLabelText('What needs checking?'), 'Dose unclear, check page 7');
    await userEvent.click(screen.getByRole('button', { name: 'Send back' }));
    expect(await screen.findByText(/Sent the visit on 10 Jan 2020 back with your note/)).toBeInTheDocument();
    expect(calls.find((c) => c.url.pathname.endsWith('/send-back'))?.body).toEqual({ version: 'v1', note: 'Dose unclear, check page 7' });
  });

  it('shows data entry the note, the history and names, with no way to verify', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: meA },
      [`GET ${visitApi}`]: { body: draft({ reviews: [{ action: 'sent_back', note: 'Dose unclear, check page 7', byUser: PRACT, at: '2026-01-06T10:00:00Z' }] }) },
    });
    renderAt(`/practices/${A}/visits/${VID}`);
    await waitFor(() => expect(screen.getByRole('note')).toHaveTextContent('Sent back by Dr Practitioner A (dummy) on 6 Jan 2026: Dose unclear, check page 7'));
    expect(within(screen.getByRole('region', { name: 'Review history' })).getByText(/Sent back by Dr Practitioner A \(dummy\): Dose unclear/)).toBeInTheDocument();
    expect(screen.getByText(/entered by you/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send back with a note' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Paper record' })).not.toBeInTheDocument();
  });

  it('shows who verified a visit, and warns a practitioner that changes reopen it', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: draft({ status: 'verified', verifiedBy: PRACT, verifiedAt: '2026-01-07T10:00:00Z',
        reviews: [{ action: 'verified', note: null, byUser: PRACT, at: '2026-01-07T10:00:00Z' }] }) },
    });
    renderAt(`/practices/${A}/visits/${VID}`);
    expect(await screen.findByText(/verified by you on 7 Jan 2026/)).toBeInTheDocument();
    expect(screen.getByText(/Changing anything sends this visit back to draft/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify' })).not.toBeInTheDocument();
  });
});

describe('possible names in a visit (security review F3)', () => {
  const flaggedVisit = () => draft({ possibleIdentifiers: ['source_text', 'complaints.items.complaint'] });

  it('shows a practitioner where, and asks before verifying', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: flaggedVisit() },
      [`POST ${visitApi}/verify`]: { body: draft({ status: 'verified', verifiedBy: PRACT }) },
      [`GET /api/practices/${A}/review-queue`]: { body: queue },
    });
    renderAt(`/practices/${A}/visits/${VID}?from=review`);
    const warning = await screen.findByText(/This visit may contain the patient's name or phone number/);
    expect(warning.closest('[role="note"]')).toHaveTextContent('in: Original text, as written; Complaints: Complaint.');
    expect(screen.getAllByText('· may contain a name or phone number')).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    const ask = screen.getByRole('alertdialog', { name: 'Verify anyway?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Go back' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Verify anyway' }));
    expect(await screen.findByText('Verified the visit on 10 Jan 2020 (patient P001).')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('verifies without asking when nothing was found', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: draft({ possibleIdentifiers: [] }) },
      [`POST ${visitApi}/verify`]: { body: draft({ status: 'verified', verifiedBy: PRACT }) },
      [`GET /api/practices/${A}/review-queue`]: { body: queue },
    });
    renderAt(`/practices/${A}/visits/${VID}?from=review`);
    await userEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('Verified the visit on 10 Jan 2020 (patient P001).')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(screen.queryByText(/may contain the patient's name/)).not.toBeInTheDocument();
  });

  it('shows data entry nothing (the API sends them null)', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET ${visitApi}`]: { body: draft({ possibleIdentifiers: null }) } });
    renderAt(`/practices/${A}/visits/${VID}`);
    expect(await screen.findByText(/entered by you/)).toBeInTheDocument();
    expect(screen.queryByText(/may contain/)).not.toBeInTheDocument();
  });
});
