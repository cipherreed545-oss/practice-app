import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PatientList } from '@practice/shared';
import { A, B, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const list = (codes: string[], nextAfter: string | null = null): PatientList => ({
  patients: codes.map((code, i) => ({ id: `a2000000-0000-0000-0000-00000000000${i}`, code, createdAt: '2026-01-05T10:00:00Z', visitCount: i, lastVisitDate: i ? '2025-12-31' : null, hasIdentity: null })),
  nextAfter,
});

describe('signing in', () => {
  it('sends someone who is not signed in to the sign-in page', async () => {
    renderAt(`/practices/${A}/patients`);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Practice A data entry' })).toBeInTheDocument();
  });

  it('signs in as a dummy user and goes straight to their only practice', async () => {
    const calls = fakeApi({
      'POST /api/dev/login': { body: { accessToken: 'tok-1', expiresInSeconds: 60 } },
      'GET /api/me': { body: meA },
      'GET /api/practices/a0000000-0000-0000-0000-00000000000a/patients': { body: list(['P001']) },
    });
    renderAt('/sign-in');
    await userEvent.click(await screen.findByRole('button', { name: 'Practice A data entry' }));
    expect(await screen.findByRole('heading', { name: 'Patients' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ body: { userId: meA.userId } });
    expect(calls.find((c) => c.url.pathname === '/api/me')?.auth).toBe('Bearer tok-1');
    expect(screen.getByText(/Practice A \(dummy\) · Data entry/)).toBeInTheDocument();
  });

  it('lets someone in two practices choose', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: { ...meA, practices: [...meA.practices, { id: B, name: 'Practice B (dummy)', roles: ['admin'], registration: null }] } } });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Choose a practice' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Practice B \(dummy\) \(Admin\)/ })).toHaveAttribute('href', `/practices/${B}/patients`);
  });

  it('tells someone with no practice to ask their admin', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: { ...meA, practices: [] } } });
    renderAt('/');
    expect(await screen.findByText(/not a member of any practice/)).toBeInTheDocument();
  });

  it('goes back to sign-in when the API says the token is no longer valid', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { status: 401, body: { error: 'Please sign in again.' } } });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(sessionStorage.getItem('practice.accessToken')).toBeNull();
  });

  it('signs out', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET /api/practices/${A}/patients`]: { body: list([]) } });
    renderAt(`/practices/${A}/patients`);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(sessionStorage.getItem('practice.accessToken')).toBeNull();
  });
});

describe('patients list', () => {
  it('shows patients by code with their visit details', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET /api/practices/${A}/patients`]: { body: list(['P001', 'P002']) } });
    renderAt(`/practices/${A}/patients`);
    expect(await screen.findByRole('link', { name: 'P001' })).toHaveAttribute('href', `/practices/${A}/patients/a2000000-0000-0000-0000-000000000000`);
    expect(screen.getByRole('link', { name: 'P002' })).toBeInTheDocument();
    expect(screen.getByText('31 Dec 2025')).toBeInTheDocument();
  });

  it('searches by code', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: meA },
      [`GET /api/practices/${A}/patients`]: (url) => ({ body: list(url.searchParams.get('code') ? ['P010'] : ['P001', 'P010']) }),
    });
    renderAt(`/practices/${A}/patients`);
    await screen.findByRole('link', { name: 'P001' });
    await userEvent.type(screen.getByLabelText('Find by code'), 'p01');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'P001' })).not.toBeInTheDocument());
    expect(calls.at(-1)?.url.searchParams.get('code')).toBe('p01');
  });

  it('shows more when there are more pages', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: meA },
      [`GET /api/practices/${A}/patients`]: (url) => ({ body: url.searchParams.get('after') ? list(['P003']) : list(['P001', 'P002'], 'P002') }),
    });
    renderAt(`/practices/${A}/patients`);
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: 'P003' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it("shows 'Not found' for a practice the person is not a member of", async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA } });
    renderAt(`/practices/${B}/patients`);
    expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument();
  });
});

describe('adding a patient', () => {
  it("shows the API's explanation when a code is refused", async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: meA },
      [`GET /api/practices/${A}/patients`]: { body: list([]) },
      [`POST /api/practices/${A}/patients`]: { status: 400, body: { error: "Use the patient's file code: letters and numbers, with at least one number, for example P001. Never use a name." } },
    });
    renderAt(`/practices/${A}/patients`);
    await userEvent.type(await screen.findByLabelText('New patient code'), 'Ramesh');
    await userEvent.click(screen.getByRole('button', { name: 'Add patient' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Never use a name');
  });

  it('opens the new patient after adding', async () => {
    signedIn();
    const id = 'a2000000-0000-0000-0000-000000000099';
    const calls = fakeApi({
      'GET /api/me': { body: meA },
      [`GET /api/practices/${A}/patients`]: { body: list([]) },
      [`POST /api/practices/${A}/patients`]: { status: 201, body: { id, code: 'P099', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null } },
      [`GET /api/practices/${A}/patients/${id}`]: { body: { id, code: 'P099', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, consents: [] } },
    });
    renderAt(`/practices/${A}/patients`);
    await userEvent.type(await screen.findByLabelText('New patient code'), 'p099');
    await userEvent.click(screen.getByRole('button', { name: 'Add patient' }));
    expect(await screen.findByRole('heading', { name: 'Patient P099' })).toBeInTheDocument();
    expect(await screen.findAllByText('Not asked yet')).toHaveLength(4);   // one per consent purpose
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ code: 'p099' });
  });

  it("shows 'Not found' for a patient the API does not return", async () => {
    signedIn();
    const id = 'b2000000-0000-0000-0000-000000000001';
    fakeApi({ 'GET /api/me': { body: meA }, [`GET /api/practices/${A}/patients/${id}`]: { status: 404, body: { error: 'Not found.' } } });
    renderAt(`/practices/${A}/patients/${id}`);
    expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument();
  });
});
