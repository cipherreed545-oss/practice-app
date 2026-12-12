// Clinic suite step 1c: practitioner registration screens, with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse, Registration, RegistrationStatus, Visit } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const PRACT = 'a1000000-0000-0000-0000-000000000002';
const ADMIN = 'a1000000-0000-0000-0000-000000000001';
const VID = 'a3000000-0000-0000-0000-000000000001';
const regApi = `/api/practices/${A}/registrations`;
const mePract = (registration: RegistrationStatus | null): MeResponse =>
  ({ userId: PRACT, email: 'a.practitioner@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration }] });
const meAdmin: MeResponse = { userId: ADMIN, email: 'a.admin@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['admin'], registration: null }] };
const reg = (over: Partial<Registration> = {}): Registration => ({
  userId: PRACT, council: 'Dummy State Council', registrationNumber: 'AYU 1', validUntil: '2030-03-31',
  status: 'not_checked', checkedAt: null, updatedAt: '2026-12-01T10:00:00Z', ...over,
});
const draft: Visit = {
  id: VID, patientId: 'a2000000-0000-0000-0000-000000000001', patientCode: 'P001', visitDate: '2020-01-10', visitType: 'first_visit', entryMode: 'historical',
  status: 'draft', schemaVersion: '2.0', data: { complaints: { items: [{ complaint: 'cough' }] } }, sourceText: null, sourcePageRef: null, dataOrigin: 'manual',
  enteredBy: 'a1000000-0000-0000-0000-000000000003', verifiedBy: null, verifiedAt: null, createdAt: '2026-01-05T10:00:00Z', version: 'v1', reviews: [], scanIds: [],
  branchId: MAIN_BRANCH.id, possibleIdentifiers: [],
};

describe('verifying needs a checked registration', () => {
  for (const status of [null, 'not_checked', 'expired'] as const) {
    it(`hides Verify and says why when the registration is ${status ?? 'missing'}`, async () => {
      signedIn();
      fakeApi({ 'GET /api/me': { body: mePract(status) }, [`GET /api/practices/${A}/visits/${VID}`]: { body: draft } });
      renderAt(`/practices/${A}/visits/${VID}`);
      expect(await screen.findByText(/once your registration has been checked/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Verify' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Send back with a note' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Enter or renew it on the Registration page' })).toHaveAttribute('href', `/practices/${A}/registration`);
    });
  }

  it('shows Verify once the registration is checked', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: mePract('checked') }, [`GET /api/practices/${A}/visits/${VID}`]: { body: draft } });
    renderAt(`/practices/${A}/visits/${VID}`);
    expect(await screen.findByRole('button', { name: 'Verify' })).toBeInTheDocument();
    expect(screen.queryByText(/once your registration has been checked/)).not.toBeInTheDocument();
  });
});

describe('registration page', () => {
  it('lets a practitioner enter their own and says it will be checked', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract(null) },
      [`GET ${regApi}`]: { body: { registrations: [] } },
      [`PUT ${regApi}/${PRACT}`]: { body: reg() },
    });
    renderAt(`/practices/${A}/registration`);
    const own = within(await screen.findByRole('region', { name: 'Your registration' }));
    expect(own.getByText('Not entered yet.')).toBeInTheDocument();
    await userEvent.type(own.getByLabelText('Council or board'), ' Dummy State Council ');
    await userEvent.type(own.getByLabelText('Registration number'), 'AYU 1');
    await userEvent.type(own.getByLabelText('Valid until'), '2030-03-31');
    await userEvent.click(own.getByRole('button', { name: 'Save registration' }));
    expect(await own.findByText('Saved. It will be checked before visits can be verified.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ council: 'Dummy State Council', registrationNumber: 'AYU 1', validUntil: '2030-03-31' });
  });

  it('shows a checked registration and warns that changing it needs a new check', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: mePract('checked') }, [`GET ${regApi}`]: { body: { registrations: [reg({ status: 'checked', checkedAt: '2026-12-02T10:00:00Z' })] } } });
    renderAt(`/practices/${A}/registration`);
    const own = within(await screen.findByRole('region', { name: 'Your registration' }));
    expect(own.getByText('Checked. You can verify visits.')).toBeInTheDocument();
    await userEvent.click(own.getByRole('button', { name: 'Change or renew' }));
    expect(own.getByText(/checked again before visits can be verified/)).toBeInTheDocument();
  });

  it('shows admins each practitioner with the status of their registration', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: meAdmin },
      [`GET ${regApi}`]: { body: { registrations: [reg({ status: 'expired', validUntil: '2020-01-31' })] } },
      [`GET /api/practices/${A}/members`]: { body: { members: [
        { userId: ADMIN, displayName: 'Admin A (dummy)', email: 'a.admin@example.test', roles: ['admin'], status: 'active', updatedAt: '2026-01-05T10:00:00Z' },
        { userId: PRACT, displayName: 'Dr Practitioner A (dummy)', email: 'a.practitioner@example.test', roles: ['practitioner'], status: 'active', updatedAt: '2026-01-05T10:00:00Z' },
        { userId: 'e1', displayName: 'Data entry A (dummy)', email: 'a.entry@example.test', roles: ['data_entry'], status: 'active', updatedAt: '2026-01-05T10:00:00Z' },
      ] } },
    });
    renderAt(`/practices/${A}/registration`);
    const list = within(await screen.findByRole('region', { name: 'Practitioners in this practice' }));
    expect(list.getByText('Dr Practitioner A (dummy)')).toBeInTheDocument();
    expect(list.getByText('Expired')).toBeInTheDocument();
    expect(list.queryByText('Data entry A (dummy)')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Your registration' })).not.toBeInTheDocument();
    expect(list.getByRole('button', { name: 'Change registration of Dr Practitioner A (dummy)' })).toBeInTheDocument();
  });

  it('is not offered to data entry', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA } });
    renderAt(`/practices/${A}/registration`);
    expect(await screen.findByText('Registrations are for practitioners and admins.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Registration' })).not.toBeInTheDocument());
  });
});
