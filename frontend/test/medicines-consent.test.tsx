// The medicine list, medicine suggestions in the visit form, and recording consent. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse } from '@practice/shared';
import { A, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const mePract: MeResponse = { userId: 'a1000000-0000-0000-0000-000000000002', email: 'p@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration: 'checked' }] };
const formularyApi = `/api/practices/${A}/formulary`;
const medicines = [
  { name: 'Dummy Churna', active: true, createdAt: '2026-01-05T10:00:00Z' },
  { name: 'Dummy Vati', active: true, createdAt: '2026-01-05T10:00:00Z' },
  { name: 'Old Dummy Taila', active: false, createdAt: '2026-01-05T10:00:00Z' },
];
const PID = 'a2000000-0000-0000-0000-000000000001';
const patientApi = `/api/practices/${A}/patients/${PID}`;

describe('medicine list', () => {
  function setup(me: MeResponse, extra: Record<string, { status?: number; body?: unknown }> = {}) {
    signedIn();
    return fakeApi({
      'GET /api/me': { body: me },
      [`GET ${formularyApi}`]: { body: { medicines } },
      [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
      ...extra,
    });
  }

  it('adds a pasted list, one per line, and says what was already there', async () => {
    const calls = setup(mePract, { [`POST ${formularyApi}`]: { body: { added: ['Dummy Kashaya'], skipped: ['Dummy Vati'] } } });
    renderAt(`/practices/${A}/medicines`);
    await userEvent.type(await screen.findByLabelText(/one per line/), 'Dummy Kashaya{enter}Dummy Vati');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added 1 medicine. Already on the list: Dummy Vati.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ names: ['Dummy Kashaya', 'Dummy Vati'] });
  });

  it('shows current and retired medicines, and retires one', async () => {
    const calls = setup(mePract, { [`PATCH ${formularyApi}`]: { body: { ...medicines[0], active: false } } });
    renderAt(`/practices/${A}/medicines`);
    expect(within(await screen.findByRole('region', { name: 'On the list' })).getByText('Dummy Churna')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Retired' })).getByText('Old Dummy Taila')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retire Dummy Churna' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'Dummy Churna', active: false }));
  });

  it('is read-only for data entry', async () => {
    setup(meA);
    renderAt(`/practices/${A}/medicines`);
    expect(await screen.findByText('Dummy Churna')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add medicines' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retire/ })).not.toBeInTheDocument();
  });

  it('suggests the current medicines in the visit form', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: meA },
      [`GET ${patientApi}`]: { body: { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, consents: [] } },
      [`GET ${formularyApi}`]: { body: { medicines: medicines.filter((m) => m.active) } },
    });
    const { container } = renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=historical`);
    await screen.findByRole('heading', { name: 'Add old visit from paper' });
    await waitFor(() => expect(container.querySelectorAll('datalist option')).toHaveLength(2));
    const input = within(screen.getByRole('group', { name: 'Medicines 1' })).getByLabelText('Medicine');
    const list = document.getElementById(input.getAttribute('list')!);
    expect(list?.tagName).toBe('DATALIST');
    expect([...list!.querySelectorAll('option')].map((o) => o.getAttribute('value'))).toEqual(['Dummy Churna', 'Dummy Vati']);
  });
});

describe('consent on the patient page', () => {
  function setup(me: MeResponse, history = { current: [] as object[], history: [] as object[] }) {
    signedIn();
    return fakeApi({
      'GET /api/me': { body: me },
      [`GET ${patientApi}`]: { body: { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, consents: [] } },
      [`GET ${patientApi}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
      [`GET ${patientApi}/consents`]: { body: history },
      [`POST ${patientApi}/consents`]: { status: 201, body: {} },
      [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
    });
  }

  it('lets a practitioner record consent given by a guardian, under the draft notice', async () => {
    const calls = setup(mePract);
    renderAt(`/practices/${A}/patients/${PID}`);
    const form = within(await screen.findByRole('form', { name: 'Record consent' }));
    expect(form.getByText(/a draft that a lawyer has not approved yet/)).toBeInTheDocument();
    await userEvent.selectOptions(form.getByLabelText('Purpose'), 'AI decision support');
    await userEvent.selectOptions(form.getByLabelText('Given by'), 'A parent or guardian (for a minor)');
    await userEvent.click(form.getByRole('button', { name: 'Record consent' }));
    expect(await form.findByRole('status')).toHaveTextContent('Recorded: AI decision support, given by a parent or guardian.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      purpose: 'ai_decision_support', status: 'given', givenBy: 'parent_or_guardian', noticeVersion: 'draft-2026-11',
    });
  });

  it('shows data entry the status and history, but no way to record', async () => {
    const rec = { purpose: 'care_record', status: 'withdrawn', givenBy: 'patient', noticeVersion: 'draft-2026-11',
      recordedBy: mePract.userId, recordedAt: '2026-02-03T10:00:00Z' };
    setup(meA, { current: [rec], history: [rec, { ...rec, status: 'given', recordedAt: '2026-01-03T10:00:00Z' }] });
    renderAt(`/practices/${A}/patients/${PID}`);
    const section = within(await screen.findByRole('region', { name: 'Consent' }));
    const row = section.getByRole('row', { name: /Keeping a care record/ });
    expect(row).toHaveTextContent('Withdrawn');
    await waitFor(() => expect(row).toHaveTextContent('3 Feb 2026 by Dr Practitioner A (dummy), given by the patient, notice draft-2026-11'));
    expect(section.getByText('Only practitioners and admins record consent.')).toBeInTheDocument();
    expect(section.queryByRole('form', { name: 'Record consent' })).not.toBeInTheDocument();
    await userEvent.click(section.getByRole('button', { name: 'Show history (2)' }));
    expect(within(section.getByRole('list', { name: 'Consent history' })).getAllByRole('listitem')).toHaveLength(2);
  });
});
