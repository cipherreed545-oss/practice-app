// Visit screens and the timeline, with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Timeline, Visit } from '@practice/shared';
import { dataToSave, tidy, configFor, CURRENT_VERSION } from '../src/formConfig.ts';
import { A, fakeApi, meA, renderAt, signedIn, MAIN_BRANCH } from './helpers.tsx';

const PID = 'a2000000-0000-0000-0000-000000000001';
const patientUrl = `/api/practices/${A}/patients/${PID}`;
const patient = { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 1, lastVisitDate: '2020-01-10', consents: [] };

function visit(over: Partial<Visit> = {}): Visit {
  return {
    id: 'a3000000-0000-0000-0000-000000000001', patientId: PID, patientCode: 'P001', visitDate: '2020-01-10',
    visitType: 'first_visit', entryMode: 'historical', status: 'draft', schemaVersion: '2.0',
    data: { complaints: { items: [{ complaint: 'cough', severity: 'moderate' }] }, prescription: { items: [{ medicine: 'Dummy churna', frequency: 'twice_daily' }] } },
    sourceText: 'Dummy text', sourcePageRef: 'File 1, page 3', dataOrigin: 'manual', enteredBy: meA.userId, verifiedBy: null, verifiedAt: null,
    createdAt: '2026-01-05T10:00:00Z', version: 'v1', reviews: [], scanIds: [], branchId: MAIN_BRANCH.id, possibleIdentifiers: [], ...over,
  };
}

const timeline: Timeline = {
  patient: { id: PID, code: 'P001' },
  visits: [
    { id: 'v1', branchId: MAIN_BRANCH.id, visitDate: '2020-01-10', visitType: 'first_visit', entryMode: 'historical', status: 'verified', schemaVersion: '2.0',
      enteredBy: meA.userId, verifiedBy: 'x', verifiedAt: '2020-01-12T10:00:00Z', sentBack: null, daysSincePrevious: null, complaints: ['cough'], medicines: ['Dummy churna'], scanCount: 0 },
    { id: 'v2', branchId: MAIN_BRANCH.id, visitDate: '2020-03-02', visitType: 'follow_up', entryMode: 'historical', status: 'draft', schemaVersion: '2.0',
      enteredBy: 'someone-else', verifiedBy: null, verifiedAt: null, sentBack: null, daysSincePrevious: 52, complaints: ['cough less'], medicines: [], scanCount: 0 },
  ],
};

describe('timeline', () => {
  it('shows the visits in date order with their details', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET ${patientUrl}`]: { body: patient }, [`GET ${patientUrl}/timeline`]: { body: timeline } });
    renderAt(`/practices/${A}/patients/${PID}`);
    const list = within(await screen.findByRole('region', { name: 'Timeline' }));
    const items = await list.findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('10 Jan 2020 · First visit');
    expect(items[0]).toHaveTextContent('Verified');
    expect(items[0]).toHaveTextContent('Earliest visit · entered from paper · entered by you');
    expect(items[0]).toHaveTextContent('Medicines: Dummy churna');
    expect(items[1]).toHaveTextContent('52 days after the previous visit');
    expect(items[1]).toHaveTextContent('entered by a former colleague'); // not in the staff list
    expect(list.getByRole('link', { name: /2 Mar 2020/ })).toHaveAttribute('href', `/practices/${A}/visits/v2`);
  });

  it('suggests entering old visits in date order when there are none', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET ${patientUrl}`]: { body: { ...patient, visitCount: 0 } },
      [`GET ${patientUrl}/timeline`]: { body: { ...timeline, visits: [] } } });
    renderAt(`/practices/${A}/patients/${PID}`);
    expect(await screen.findByText(/in date order, starting with the first visit/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add old visit from paper' })).toHaveAttribute('href', `/practices/${A}/patients/${PID}/visits/new?mode=historical`);
  });
});

describe('adding an old visit from paper', () => {
  function setup(postReply: { status?: number; body?: unknown } = {}) {
    signedIn();
    return fakeApi({
      'GET /api/me': { body: meA },
      [`GET ${patientUrl}`]: { body: { ...patient, visitCount: 0 } },
      [`GET ${patientUrl}/timeline`]: { body: timeline },
      [`POST ${patientUrl}/visits`]: { status: 201, body: { visit: visit({ visitDate: '2019-12-01', visitType: 'follow_up' }), warnings: ["This follow-up is dated before the patient's first visit (2020-01-10). Check the date."] }, ...postReply },
      'GET /api/practices/a0000000-0000-0000-0000-00000000000a/visits/v2': { body: visit({ id: 'v2', branchId: MAIN_BRANCH.id, visitDate: '2020-03-02', visitType: 'follow_up' }) },
    });
  }

  it('saves codes, the original text and only what was entered, then shows the warnings', async () => {
    const calls = setup();
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=historical`);
    expect(await screen.findByRole('heading', { name: 'Add old visit from paper' })).toBeInTheDocument();
    expect(screen.getByText(/Write \[name\] in place of any name/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Visit date *'), '2019-12-01');
    await userEvent.selectOptions(screen.getByLabelText('Visit type *'), 'follow_up');
    await userEvent.type(screen.getByLabelText('Original text, as written'), '[[name] c/o cold'); // [[ types a literal [
    await userEvent.type(screen.getByLabelText('Page reference'), 'File 1, page 5');
    const complaint = within(screen.getByRole('group', { name: 'Complaints 1' }));
    await userEvent.type(complaint.getByLabelText('Complaint'), 'cold');
    await userEvent.selectOptions(complaint.getByLabelText('Severity'), 'Mild · सौम्य');
    const score = complaint.getByLabelText('Score (0 none, 10 worst)');   // on follow-ups too
    expect(score).toHaveAttribute('step', '1');
    await userEvent.type(score, '4');
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' }));

    expect(await screen.findByText(/Saved the visit on 1 Dec 2019 as a draft/)).toBeInTheDocument();
    expect(screen.getByText(/dated before the patient's first visit/)).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({
      visitDate: '2019-12-01', visitType: 'follow_up', entryMode: 'historical', schemaVersion: CURRENT_VERSION,
      data: { complaints: { items: [{ complaint: 'cold', severity: 'mild', score: 4 }] } },
      sourceText: '[name] c/o cold', sourcePageRef: 'File 1, page 5', scanIds: [],
    });
  });

  it('shows first-visit sections only on a first visit, with English and Marathi labels', async () => {
    setup();
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=historical`);
    await screen.findByRole('heading', { name: 'Add old visit from paper' });
    expect(screen.getByLabelText('Visit type *')).toHaveValue('first_visit'); // no visits yet
    expect(screen.getByText('Diet and lifestyle')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Vegetarian · शाकाहारी' })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Visit type *'), 'follow_up');
    expect(screen.queryByText('Diet and lifestyle')).not.toBeInTheDocument();
  });

  it('shows each problem the server finds', async () => {
    setup({ status: 400, body: { error: 'Some form details are not valid.', details: ['exam > bp_systolic must be <= 260'] } });
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=historical`);
    await userEvent.type(await screen.findByLabelText('Visit date *'), '2020-01-10');
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Some form details are not valid.');
    expect(alert).toHaveTextContent('exam > bp_systolic must be <= 260');
  });

  it('copies the previous visit, without its date, type or first-visit sections', async () => {
    const calls = setup();
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=historical`);
    await userEvent.type(await screen.findByLabelText('Visit date *'), '2020-04-01');
    await userEvent.click(screen.getByRole('button', { name: 'Copy from previous visit' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Copied from the visit on 2 Mar 2020');
    expect(within(screen.getByRole('group', { name: 'Medicines 1' })).getByLabelText('Medicine')).toHaveValue('Dummy churna');
    expect(screen.getByLabelText('Visit date *')).toHaveValue('2020-04-01');
    expect(calls.some((c) => c.url.pathname.endsWith('/visits/v2'))).toBe(true);
  });

  it('starts a new (not historical) visit at today without the paper record box', async () => {
    setup();
    renderAt(`/practices/${A}/patients/${PID}/visits/new?mode=new`);
    expect(await screen.findByRole('heading', { name: 'Add new visit' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Original text, as written')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Visit date *')).not.toHaveValue('');
  });
});

describe('opening an existing visit', () => {
  const url = `/api/practices/${A}/visits/a3000000-0000-0000-0000-000000000001`;

  it('is read-only for data entry once verified', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET ${url}`]: { body: visit({ status: 'verified' }) } });
    renderAt(`/practices/${A}/visits/a3000000-0000-0000-0000-000000000001`);
    expect(await screen.findByText(/Only a practitioner or admin can change it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Complaints 1' })).getByLabelText('Complaint')).toBeDisabled();
  });

  it('sends the version it read, and offers a reload when someone else saved first', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: meA },
      [`GET ${url}`]: { body: visit() },
      [`PATCH ${url}`]: { status: 409, body: { error: 'This visit was changed by someone else. Reload it to see the latest version.' } },
    });
    renderAt(`/practices/${A}/visits/a3000000-0000-0000-0000-000000000001`);
    const complaint = within(await screen.findByRole('group', { name: 'Complaints 1' }));
    expect(complaint.getByLabelText('Complaint')).toHaveValue('cough');
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument(); // nothing changed yet
    await userEvent.type(complaint.getByLabelText('Complaint'), ' at night');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed by someone else');
    expect(screen.getByRole('button', { name: 'Reload the latest version' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ version: 'v1', visitDate: '2020-01-10' });
  });

  it("shows 'Not found' for a visit the API does not return", async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET ${url}`]: { status: 404, body: { error: 'Not found.' } } });
    renderAt(`/practices/${A}/visits/a3000000-0000-0000-0000-000000000001`);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Not found' })).toBeInTheDocument());
  });
});

describe('preparing form data', () => {
  const config = configFor(CURRENT_VERSION)!;

  it('drops empty answers, rows and sections', () => {
    expect(tidy({ a: '', b: null, c: [], d: { e: ' ' }, f: [{}, { g: ' x ' }], h: 0 })).toEqual({ f: [{ g: 'x' }], h: 0 });
  });

  it("drops the visit's own details and first-visit sections on a follow-up", () => {
    const data = { visit_date: '2020-01-01', patient_id: 'P001', age: 40, lifestyle: { diet_type: 'vegetarian' }, exam: { chest: 'clear' } };
    expect(dataToSave(config, data, 'follow_up')).toEqual({ age: 40, exam: { chest: 'clear' } });
    expect(dataToSave(config, data, 'first_visit')).toEqual({ age: 40, lifestyle: { diet_type: 'vegetarian' }, exam: { chest: 'clear' } });
  });
});
