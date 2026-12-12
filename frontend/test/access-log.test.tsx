// The access log screens, with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AccessLog, MeResponse } from '@practice/shared';
import { A, STAFF, fakeApi, renderAt, signedIn } from './helpers.tsx';

const ADMIN = 'a1000000-0000-0000-0000-000000000001';
const meAdmin: MeResponse = { userId: ADMIN, email: 'a.admin@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['admin'], registration: null }] };
const mePract: MeResponse = { userId: STAFF[0]!.userId, email: 'p@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration: 'checked' }] };
const PID = 'a2000000-0000-0000-0000-000000000001';
const logApi = `/api/practices/${A}/access-log`;
const log: AccessLog = {
  nextBefore: null,
  entries: [
    { id: 3, at: '2026-03-05T09:34:00Z', userId: STAFF[0]!.userId, kind: 'identity', patientId: PID, patientCode: 'P001', objectId: null, resultCount: null },
    { id: 2, at: '2026-03-05T09:30:00Z', userId: STAFF[0]!.userId, kind: 'identity_search', patientId: null, patientCode: null, objectId: null, resultCount: 2 },
    { id: 1, at: '2026-03-04T10:00:00Z', userId: STAFF[1]!.userId, kind: 'scan_image', patientId: PID, patientCode: 'P001', objectId: 's1', resultCount: null },
  ],
};

describe('access log page', () => {
  it('shows admins who viewed what, with names and patient links', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meAdmin }, [`GET ${logApi}`]: { body: log }, [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } } });
    renderAt(`/practices/${A}/access-log`);
    expect(await screen.findByRole('link', { name: 'Access log' })).toBeInTheDocument();
    const rows = within(await screen.findByRole('table', { name: 'Access log entries' })).getAllByRole('row').slice(1);
    await waitFor(() => expect(rows[0]).toHaveTextContent('Dr Practitioner A (dummy)'));
    expect(rows[0]).toHaveTextContent('Viewed name, phone and address');
    expect(within(rows[0]!).getByRole('link', { name: 'P001' })).toHaveAttribute('href', `/practices/${A}/patients/${PID}`);
    expect(rows[1]).toHaveTextContent('Searched by name (2 results)');
    expect(rows[2]).toHaveTextContent('Data entry A (dummy)');
    expect(rows[2]).toHaveTextContent('Opened a scanned page');
  });

  it('filters by person', async () => {
    signedIn();
    const calls = fakeApi({ 'GET /api/me': { body: meAdmin }, [`GET ${logApi}`]: { body: log }, [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } } });
    renderAt(`/practices/${A}/access-log`);
    await screen.findByRole('option', { name: 'Data entry A (dummy)' });   // staff names arrive a moment later
    await userEvent.selectOptions(screen.getByLabelText('Person'), 'Data entry A (dummy)');
    await waitFor(() => expect(calls.filter((c) => c.url.pathname === logApi).at(-1)?.url.searchParams.get('userId')).toBe(STAFF[1]!.userId));
  });

  it('is for admins only', async () => {
    signedIn();
    const calls = fakeApi({ 'GET /api/me': { body: mePract }, [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } } });
    renderAt(`/practices/${A}/access-log`);
    expect(await screen.findByText('Only admins can see the access log.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Access log' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname === logApi)).toBe(false);
  });
});

describe('who has viewed this patient', () => {
  function patientPage(me: MeResponse) {
    signedIn();
    return fakeApi({
      'GET /api/me': { body: me },
      [`GET /api/practices/${A}/patients/${PID}`]: { body: { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: true, consents: [] } },
      [`GET /api/practices/${A}/patients/${PID}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
      [`GET /api/practices/${A}/patients/${PID}/identity`]: { body: { fullName: 'Dummy Person A1', phone: null, address: null, updatedAt: null } },
      [`GET ${logApi}`]: { body: log },
      [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
    });
  }

  it('shows admins one line per person who viewed this patient', async () => {
    const calls = patientPage(meAdmin);
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Who has viewed this patient' }));
    const rows = within(await section.findByRole('table', { name: 'People who viewed this patient' })).getAllByRole('row').slice(1);
    await waitFor(() => expect(rows[0]).toHaveTextContent('Dr Practitioner A (dummy)'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(/Dr Practitioner A \(dummy\)\s*2.*Yes/);   // two views, one of them the identity details
    expect(rows[1]).toHaveTextContent(/Data entry A \(dummy\)\s*1.*No/);
    expect(section.getByRole('link', { name: 'See every view of this patient' })).toHaveAttribute('href', `/practices/${A}/access-log?patientId=${PID}`);
    const req = calls.find((c) => c.url.pathname === logApi)!;
    expect(req.url.searchParams.get('patientId')).toBe(PID);
  });

  it('is not shown to practitioners', async () => {
    const calls = patientPage(mePract);
    renderAt(`/practices/${A}/patients/${PID}`);
    await screen.findByRole('heading', { name: 'Patient P001' });
    expect(screen.queryByRole('region', { name: 'Who has viewed this patient' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname === logApi)).toBe(false);
  });
});
