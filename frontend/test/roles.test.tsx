// What each role sees in the app, with a fake API. Dummy people and patients only.
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MeResponse, Role } from '@practice/shared';
import { A, fakeApi, renderAt, signedIn } from './helpers.tsx';

const PID = 'a2000000-0000-0000-0000-000000000001';
const patientApi = `/api/practices/${A}/patients/${PID}`;
const patient = { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: true, consents: [] };
const identity = { fullName: 'Dummy Person A1', phone: '0000000000', address: 'Dummy address A', updatedAt: '2026-01-06T10:00:00Z' };
const me = (roles: Role[]): MeResponse => ({ userId: 'a1000000-0000-0000-0000-000000000009', email: 'x@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles, registration: roles.some((r) => r === 'practitioner' || r === 'visiting_practitioner') ? 'checked' : null }] });

function patientPage(roles: Role[]) {
  signedIn();
  return fakeApi({
    'GET /api/me': { body: me(roles) },
    [`GET ${patientApi}`]: { body: patient },
    [`GET ${patientApi}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
    [`GET ${patientApi}/identity`]: { body: identity },
    [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 2, visits: [], nextOffset: null } },
  });
}

describe('roles in the app', () => {
  it('shows every role a person holds in the header, and links for each', async () => {
    patientPage(['admin', 'practitioner']);
    renderAt(`/practices/${A}/patients/${PID}`);
    expect(await screen.findByText(/Practice A \(dummy\) · Admin, Practitioner/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Review queue (2)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'People' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Access log' })).toBeInTheDocument();
  });

  it('shows front desk names and phone numbers, but no visits or scanned pages', async () => {
    const calls = patientPage(['front_desk']);
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Identity details' }));
    expect(await section.findByText('Dummy Person A1')).toBeInTheDocument();
    expect(screen.getByText('Visits and scanned pages are shown to practitioners, admins and data entry only.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Timeline' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add new visit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Review queue/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'People' })).not.toBeInTheDocument();
    expect(calls.some((c) => /\/(timeline|scans|consents|review-queue)$/.test(c.url.pathname))).toBe(false);
  });

  it.each([['therapist'], ['pharmacist']] as [Role][])('shows a %s the patient code only', async (role) => {
    const calls = patientPage([role]);
    renderAt(`/practices/${A}/patients/${PID}`);
    expect(await screen.findByText('Names, phone numbers and addresses are shown to practitioners, admins and front desk only.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Patient P001' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Timeline' })).not.toBeInTheDocument();
    expect(calls.some((c) => /\/(identity|timeline|scans|consents|review-queue)$/.test(c.url.pathname))).toBe(false);
  });

  it('lets a visiting practitioner see the review queue', async () => {
    patientPage(['visiting_practitioner']);
    renderAt(`/practices/${A}/patients/${PID}`);
    expect(await screen.findByRole('link', { name: 'Review queue (2)' })).toBeInTheDocument();
    expect(await screen.findByText('Dummy Person A1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'People' })).not.toBeInTheDocument();
  });
});
