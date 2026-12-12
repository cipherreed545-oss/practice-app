// Branches: the admin page, the branch of a visit and the timeline, with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse, Visit } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const meAdmin: MeResponse = { userId: 'a1000000-0000-0000-0000-000000000001', email: 'a.admin@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['admin'], registration: null }] };
const branchesApi = `/api/practices/${A}/branches`;
const KOTHRUD = { id: 'a6000000-0000-0000-0000-000000000002', name: 'Kothrud (dummy)', isMain: false, status: 'active' as const, createdAt: '2026-02-01T00:00:00Z' };
const OLD = { ...KOTHRUD, id: 'a6000000-0000-0000-0000-000000000003', name: 'Old place (dummy)', status: 'closed' as const };
const PID = 'a2000000-0000-0000-0000-000000000001';
const patientUrl = `/api/practices/${A}/patients/${PID}`;
const patient = { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, consents: [] };
const visit = (over: Partial<Visit> = {}): Visit => ({
  id: 'a3000000-0000-0000-0000-000000000001', patientId: PID, patientCode: 'P001', visitDate: '2020-01-10',
  visitType: 'first_visit', entryMode: 'new', status: 'draft', schemaVersion: '2.0', data: {},
  sourceText: null, sourcePageRef: null, dataOrigin: 'manual', enteredBy: meA.userId, verifiedBy: null, verifiedAt: null,
  createdAt: '2026-01-05T10:00:00Z', version: 'v1', reviews: [], scanIds: [], branchId: MAIN_BRANCH.id, possibleIdentifiers: null, ...over,
});

describe('branches page', () => {
  it('is linked for admins, and adds and closes branches', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: meAdmin },
      [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
      [`GET ${branchesApi}`]: { body: { branches: [MAIN_BRANCH, KOTHRUD, OLD] } },
      [`POST ${branchesApi}`]: { status: 201, body: { ...KOTHRUD, id: 'new', name: 'Baner (dummy)' } },
      [`PATCH ${branchesApi}/${KOTHRUD.id}`]: { body: { ...KOTHRUD, status: 'closed' } },
    });
    renderAt(`/practices/${A}/branches`);
    expect(await screen.findByRole('link', { name: 'Branches' })).toHaveAttribute('href', `/practices/${A}/branches`);
    const open = within(await screen.findByRole('region', { name: 'Open branches' }));
    expect(open.getByText('(main branch)')).toBeInTheDocument();
    expect(open.queryByRole('button', { name: 'Close Main branch' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Closed branches' })).getByRole('button', { name: 'Reopen Old place (dummy)' })).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('New branch name'), 'Baner (dummy)');
    await userEvent.click(screen.getByRole('button', { name: 'Add branch' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added Baner (dummy).');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Baner (dummy)' });

    await userEvent.click(open.getByRole('button', { name: 'Close Kothrud (dummy)' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'closed' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Closed Kothrud (dummy). Its old visits keep it.');
  });

  it('is not offered to anyone else', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA } });
    renderAt(`/practices/${A}/branches`);
    expect(await screen.findByText('Only admins can change the branches of a practice.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Branches' })).not.toBeInTheDocument();
  });
});

describe('the branch of a visit', () => {
  function setup(branches: object[]) {
    signedIn();
    return fakeApi({
      'GET /api/me': { body: meA },
      [`GET ${patientUrl}`]: { body: patient },
      [`GET ${patientUrl}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
      [`GET ${branchesApi}`]: { body: { branches } },
      [`POST ${patientUrl}/visits`]: { status: 201, body: { visit: visit({ branchId: KOTHRUD.id }), warnings: [] } },
    });
  }

  it('is asked only when the practice has more than one open branch, and is sent', async () => {
    const calls = setup([MAIN_BRANCH, KOTHRUD, OLD]);
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=new`);
    const branch = await screen.findByLabelText('Branch');
    expect(within(branch).getAllByRole('option').map((o) => o.textContent)).toEqual(['Main branch', 'Kothrud (dummy)']);
    expect(branch).toHaveValue(MAIN_BRANCH.id);
    await userEvent.selectOptions(branch, KOTHRUD.id);
    const complaint = within(screen.getByRole('group', { name: 'Complaints 1' }));
    await userEvent.type(complaint.getByLabelText('Complaint'), 'cold');
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ branchId: KOTHRUD.id }));
  });

  it('is not asked when there is only the main branch', async () => {
    setup([MAIN_BRANCH, OLD]);
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=new`);
    expect(await screen.findByRole('heading', { name: 'Add new visit' })).toBeInTheDocument();
    await screen.findByRole('group', { name: 'Complaints 1' });
    expect(screen.queryByLabelText('Branch')).not.toBeInTheDocument();
  });

  it('is shown on the timeline when the practice has more than one branch', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: meA },
      [`GET ${patientUrl}`]: { body: { ...patient, visitCount: 1 } },
      [`GET ${patientUrl}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [
        { id: 'v1', branchId: KOTHRUD.id, visitDate: '2020-01-10', visitType: 'first_visit', entryMode: 'new', status: 'draft', schemaVersion: '2.0',
          enteredBy: meA.userId, verifiedBy: null, verifiedAt: null, sentBack: null, daysSincePrevious: null, complaints: [], medicines: [], scanCount: 0 },
      ] } },
      [`GET ${branchesApi}`]: { body: { branches: [MAIN_BRANCH, KOTHRUD] } },
    });
    renderAt(`/practices/${A}/patients/${PID}`);
    const list = within(await screen.findByRole('region', { name: 'Timeline' }));
    expect(await list.findByText(/at Kothrud \(dummy\)/)).toBeInTheDocument();
  });
});
