// Identity details and finding by name, with a fake API. Dummy identities only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse } from '@practice/shared';
import { A, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const mePract: MeResponse = { userId: 'a1000000-0000-0000-0000-000000000002', email: 'p@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration: 'checked' }] };
const PID = 'a2000000-0000-0000-0000-000000000001';
const patientApi = `/api/practices/${A}/patients/${PID}`;
const patient = { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: true, consents: [] };
const dummy = { fullName: 'Dummy Person A1', phone: '0000000000', address: 'Dummy address A', updatedAt: '2026-01-06T10:00:00Z' };

function patientPage(me: MeResponse, identity: object = dummy, extra: Record<string, { status?: number; body?: unknown }> = {}) {
  signedIn();
  return fakeApi({
    'GET /api/me': { body: me },
    [`GET ${patientApi}`]: { body: patient },
    [`GET ${patientApi}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
    [`GET ${patientApi}/identity`]: { body: identity },
    [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
    ...extra,
  });
}

describe('identity details on the patient page', () => {
  it('shows practitioners the name, phone and address, and saves changes', async () => {
    const calls = patientPage(mePract, dummy, { [`PUT ${patientApi}/identity`]: { body: { ...dummy, phone: '1111111111' } } });
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Identity details' }));
    expect(await section.findByText('Dummy Person A1')).toBeInTheDocument();
    expect(section.getByText('Dummy address A')).toBeInTheDocument();
    await userEvent.click(section.getByRole('button', { name: 'Edit identity details' }));
    const phone = section.getByLabelText('Phone');
    await userEvent.clear(phone);
    await userEvent.type(phone, '1111111111');
    await userEvent.click(section.getByRole('button', { name: 'Save identity details' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ fullName: 'Dummy Person A1', phone: '1111111111', address: 'Dummy address A' }));
  });

  it('offers to add details when there are none', async () => {
    patientPage(mePract, { fullName: null, phone: null, address: null, updatedAt: null });
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Identity details' }));
    expect(await section.findByText('No identity details yet.')).toBeInTheDocument();
    await userEvent.click(section.getByRole('button', { name: 'Add identity details' }));
    expect(section.getByLabelText('Full name *')).toHaveValue('');
  });

  it('never even asks for them as data entry', async () => {
    const calls = patientPage(meA);
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Identity details' }));
    expect(section.getByText('Names, phone numbers and addresses are shown to practitioners, admins and front desk only.')).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Timeline' });
    expect(calls.some((c) => c.url.pathname.endsWith('/identity'))).toBe(false);
    expect(screen.queryByText('Dummy Person A1')).not.toBeInTheDocument();
  });
});

describe('patients list', () => {
  const list = { patients: [
    { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: true },
    { id: 'p2', code: 'P002', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: false },
  ], nextAfter: null };

  it('lets practitioners find a patient by name, and marks patients without identity details', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract },
      [`GET /api/practices/${A}/patients`]: { body: list },
      [`GET /api/practices/${A}/identity-search`]: { body: { results: [{ patientId: PID, code: 'P001', fullName: 'Dummy Person A1' }] } },
      [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
    });
    renderAt(`/practices/${A}/patients`);
    expect(await screen.findByText('No identity details yet')).toBeInTheDocument();
    const find = within(screen.getByRole('region', { name: 'Find by name' }));
    await userEvent.type(find.getByLabelText(/Patient's name/), 'dummy');
    expect(await find.findByRole('link', { name: 'Dummy Person A1' })).toHaveAttribute('href', `/practices/${A}/patients/${PID}`);
    const searches = calls.filter((c) => c.url.pathname.endsWith('/identity-search'));
    expect(searches.map((c) => c.url.searchParams.get('name'))).toEqual(['dummy']);   // one search, after typing paused
  });

  it('offers neither to data entry', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: meA },
      [`GET /api/practices/${A}/patients`]: { body: { ...list, patients: list.patients.map((p) => ({ ...p, hasIdentity: null })) } },
    });
    renderAt(`/practices/${A}/patients`);
    await screen.findByRole('link', { name: 'P001' });
    expect(screen.queryByRole('region', { name: 'Find by name' })).not.toBeInTheDocument();
    expect(screen.queryByText('No identity details yet')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Identity details' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname.includes('identity'))).toBe(false);
  });
});
