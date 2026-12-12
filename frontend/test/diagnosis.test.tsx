// Clinic suite step 1e: choosing diagnosis codes on the visit form, with a fake API and test codes
// (not real codes). Only codes are saved. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse, Visit } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, renderAt, signedIn } from './helpers.tsx';

const PRACT = 'a1000000-0000-0000-0000-000000000002';
const VID = 'a3000000-0000-0000-0000-000000000001';
const visitApi = `/api/practices/${A}/visits/${VID}`;
const mePract: MeResponse = { userId: PRACT, email: 'p@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration: 'checked' }] };
const D1 = { code: 'TEST-D001', labelEn: 'Joint pain (test code)', labelMr: 'सांधेदुखी (चाचणी)', active: true };
const D9 = { code: 'TEST-D009', labelEn: 'No longer offered (test code)', labelMr: null, active: false };
function visit(assessment: object): Visit {
  return {
    id: VID, patientId: 'a2000000-0000-0000-0000-000000000001', patientCode: 'P001', visitDate: '2020-01-10', visitType: 'follow_up', entryMode: 'historical',
    status: 'draft', schemaVersion: '2.0', data: { assessment }, sourceText: null, sourcePageRef: null, dataOrigin: 'manual',
    enteredBy: PRACT, verifiedBy: null, verifiedAt: null, createdAt: '2026-01-05T10:00:00Z', version: 'v1', reviews: [], scanIds: [],
    branchId: MAIN_BRANCH.id, possibleIdentifiers: [],
  };
}

describe('diagnosis codes on a visit', () => {
  it('finds a code by name and saves only the code, beside the free text', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: visit({ diagnosis: 'Sandhivata (dummy)' }) },
      'GET /api/terminology/diagnosis': (url) => ({ body: { terms: url.searchParams.get('q') === 'joint' ? [D1] : url.searchParams.get('codes') ? [D1] : [] } }),
      [`PATCH ${visitApi}`]: { body: { visit: visit({ diagnosis: 'Sandhivata (dummy)', diagnosis_codes: ['TEST-D001'] }), warnings: [] } },
    });
    renderAt(`/practices/${A}/visits/${VID}`);
    const group = within(await screen.findByRole('group', { name: 'Diagnosis codes' }));
    await userEvent.type(group.getByLabelText('Find a code by name, synonym or code'), 'joint');
    await userEvent.click(await group.findByRole('button', { name: 'Add Joint pain (test code) · सांधेदुखी (चाचणी) (TEST-D001)' }));
    expect(await group.findByText(/\(TEST-D001\)/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect((patch.body as { data: unknown }).data).toEqual({ assessment: { diagnosis: 'Sandhivata (dummy)', diagnosis_codes: ['TEST-D001'] } });
  });

  it('names the codes already on a record, marks one no longer offered, and can remove it', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: mePract },
      [`GET ${visitApi}`]: { body: visit({ diagnosis_codes: ['TEST-D009', 'TEST-D001'] }) },
      'GET /api/terminology/diagnosis': { body: { terms: [D1, D9] } },
    });
    renderAt(`/practices/${A}/visits/${VID}`);
    const chosen = within(await screen.findByRole('list', { name: 'Chosen diagnosis codes' }));
    expect(await chosen.findByText(/TEST-D009, no longer offered/)).toBeInTheDocument();
    expect(chosen.getByText(/Joint pain \(test code\)/)).toBeInTheDocument();
    await userEvent.click(chosen.getByRole('button', { name: 'Remove TEST-D009' }));
    expect(chosen.queryByText(/TEST-D009/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
  });
});
