// Panchakarma screens (clinic suite step 7), with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse, ProgrammeDetail, ProgrammeSession, ProgrammeTemplate, Role, Room, SessionListItem, StockOverview } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, renderAt, signedIn } from './helpers.tsx';
import { addDays, atIndia, indiaToday } from '../src/schedule.ts';
import { rowsToItems } from '../src/pages/ProgrammesPage.tsx';

const today = indiaToday();
const api = `/api/practices/${A}`;
const PRACT = 'a1000000-0000-0000-0000-000000000002';
const THER = 'a1000000-0000-0000-0000-000000000005';
const FRONT = 'a1000000-0000-0000-0000-000000000004';
const PID = 'a2000000-0000-0000-0000-000000000001';
const PROG = 'a9000000-0000-0000-0000-000000000001';
const TPL = 'a9100000-0000-0000-0000-000000000001';
const OIL = 'a9200000-0000-0000-0000-000000000001';
const ROOM: Room = { id: 'a7000000-0000-0000-0000-000000000001', branchId: MAIN_BRANCH.id, name: 'Therapy room 1 (dummy)', status: 'active', createdAt: '2026-01-01T00:00:00Z' };
const STAFF = [
  { userId: PRACT, displayName: 'Dr Practitioner A (dummy)', roles: ['practitioner'] as Role[] },
  { userId: THER, displayName: 'Therapist A (dummy)', roles: ['therapist'] as Role[] },
  { userId: FRONT, displayName: 'Front desk A (dummy)', roles: ['front_desk'] as Role[] },
];

function me(roles: Role[], userId: string): MeResponse {
  return { userId, email: 'a.someone@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles, registration: roles.includes('practitioner') ? 'checked' : null }] };
}

const template: ProgrammeTemplate = {
  id: TPL, name: 'Virechana 15 days (dummy)', days: 15, description: null, status: 'active',
  items: [
    { dayNo: 1, position: 1, phase: 'preparation', therapy: 'Snehapana', minutes: 30, oilMedicineId: null, oilMedicine: null, oilQuantity: null },
    { dayNo: 6, position: 1, phase: 'main', therapy: 'Virechana', minutes: 60, oilMedicineId: null, oilMedicine: null, oilQuantity: null },
    { dayNo: 11, position: 1, phase: 'recovery', therapy: 'Samsarjana karma', minutes: 30, oilMedicineId: OIL, oilMedicine: 'Dummy oil', oilQuantity: 40 },
  ],
};

function session(over: Partial<ProgrammeSession> = {}): ProgrammeSession {
  return {
    id: 's1', dayNo: 1, date: today, position: 1, phase: 'preparation', therapy: 'Abhyanga', minutes: 45, oilMedicineId: OIL,
    oilMedicine: 'Dummy oil', oilQuantity: 40, status: 'planned', cancelReason: null, doneAt: null, oilUsed: [], appointment: null, ...over,
  };
}

function programme(over: Partial<ProgrammeDetail> = {}): ProgrammeDetail {
  return {
    id: PROG, branchId: MAIN_BRANCH.id, patientId: PID, patientCode: 'P001', templateId: TPL, name: 'Virechana 15 days (dummy)', days: 2,
    startDate: today, endDate: addDays(today, 1), status: 'active', stopReason: null, consentGiven: false,
    balance: { included: 2, done: 0, cancelled: 0, remaining: 2, booked: 0 },
    sessions: [session(), session({ id: 's2', dayNo: 2, date: addDays(today, 1), therapy: 'Swedana', oilMedicineId: null, oilMedicine: null, oilQuantity: null })],
    consents: [], notes: [], ...over,
  };
}

function listItem(over: Partial<SessionListItem> = {}): SessionListItem {
  return {
    sessionId: 's1', programmeId: PROG, programmeName: 'Virechana 15 days (dummy)', patientId: PID, patientCode: 'P001', dayNo: 1, days: 15,
    phase: 'preparation', therapy: 'Abhyanga', minutes: 45, status: 'planned', consentGiven: true, appointmentId: 'ap1', staffId: THER,
    roomId: ROOM.id, startsAt: atIndia(today, '08:00'), endsAt: atIndia(today, '08:45'), appointmentStatus: 'checked_in', ...over,
  };
}

function setUp(roles: Role[], userId: string, routes: Record<string, unknown> = {}) {
  signedIn();
  return fakeApi({
    'GET /api/me': { body: me(roles, userId) },
    [`GET ${api}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
    [`GET ${api}/schedule-staff`]: { body: { staff: STAFF } },
    [`GET ${api}/rooms`]: { body: { rooms: [ROOM] } },
    [`GET ${api}/programme-templates`]: { body: { templates: [template] } },
    [`GET ${api}/programmes`]: { body: { programmes: [programme()] } },
    [`GET ${api}/programme-sessions`]: { body: { sessions: [] } },
    ...(routes as Record<string, never>),
  });
}

describe('panchakarma', () => {
  it('shows a therapist their own sessions today and lets them start one once consent is recorded', async () => {
    const calls = setUp(['therapist'], THER, {
      [`GET ${api}/programme-sessions`]: { body: { sessions: [listItem(), listItem({ sessionId: 's9', patientCode: 'P002', consentGiven: false, appointmentId: 'ap9' })] } },
      [`POST ${api}/appointments/ap1/start`]: { body: {} },
    });
    renderAt(`/practices/${A}/programmes`);
    expect(await screen.findByRole('link', { name: 'Panchakarma' })).toHaveAttribute('href', `/practices/${A}/programmes`);
    const mine = within(await screen.findByRole('region', { name: "Today's sessions" }));
    expect(mine.getByRole('heading', { name: 'Your sessions today' })).toBeInTheDocument();
    await mine.findByText(/8:00 am · P001 · Abhyanga \(45 min\) · day 1 of 15 · Therapy room 1 \(dummy\)/);
    expect(mine.getByRole('button', { name: 'Start Abhyanga for P002' })).toBeDisabled();
    expect(screen.queryByRole('form', { name: 'Plan a programme' })).not.toBeInTheDocument();
    await userEvent.click(mine.getByRole('button', { name: 'Start Abhyanga for P001' }));
    expect(await mine.findByRole('status')).toHaveTextContent('Started Abhyanga for P001.');
    const list = calls.find((c) => c.url.pathname === `${api}/programme-sessions`)!;
    expect(Object.fromEntries(list.url.searchParams)).toEqual({ from: today, to: today, staffId: THER });
  });

  it('is not shown to front desk', async () => {
    setUp(['front_desk'], FRONT, { [`GET ${api}/appointments`]: { body: { appointments: [] } } });
    renderAt(`/practices/${A}/programmes`);
    expect(await screen.findByText('Programmes are shown to admins, practitioners and therapists only.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Panchakarma' })).not.toBeInTheDocument();
  });

  it('lets a practitioner plan a programme for a patient code', async () => {
    const calls = setUp(['practitioner'], PRACT, {
      [`GET ${api}/patients`]: { body: { patients: [{ id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: true }], nextAfter: null } },
      [`POST ${api}/programmes`]: { status: 201, body: programme() },
    });
    renderAt(`/practices/${A}/programmes`);
    expect(await screen.findByText(/P001: Virechana 15 days \(dummy\)/)).toBeInTheDocument();
    expect(screen.getByText(/0 of 2 sessions given, 2 to go \(0 booked\)/)).toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Plan a programme' }));
    await userEvent.type(form.getByLabelText('Patient code'), 'p001');
    await userEvent.type(form.getByLabelText('First day'), addDays(today, 1));
    await userEvent.click(form.getByRole('button', { name: 'Plan programme' }));
    expect(await form.findByRole('link', { name: 'Book its sessions and record consent' })).toHaveAttribute('href', `/practices/${A}/programmes/${PROG}`);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ branchId: MAIN_BRANCH.id, patientId: PID, templateId: TPL, startDate: addDays(today, 1) });
  });
});

describe('one programme', () => {
  it('books every session with a therapist and a room, and shows a clash without booking anything', async () => {
    let attempt = 0;
    const booked = programme({
      balance: { included: 2, done: 0, cancelled: 0, remaining: 2, booked: 2 },
      sessions: programme().sessions.map((s, i) => ({ ...s, appointment: {
        id: `ap${i}`, staffId: THER, roomId: ROOM.id, startsAt: atIndia(s.date, '07:00'), endsAt: atIndia(s.date, '07:45'), status: 'booked' } })),
    });
    const calls = setUp(['practitioner'], PRACT, {
      [`GET ${api}/programmes/${PROG}`]: { body: programme() },
      [`POST ${api}/programmes/${PROG}/book`]: () => (++attempt === 1
        ? { status: 400, body: { error: 'Nothing was booked. These sessions could not be booked: day 2: the room is already booked' } }
        : { body: booked }),
    });
    renderAt(`/practices/${A}/programmes/${PROG}`);
    expect(await screen.findByRole('heading', { name: 'P001: Virechana 15 days (dummy)' })).toBeInTheDocument();
    expect(screen.getByText(/No session can start until the patient's consent/)).toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Book the sessions' }));
    expect(within(form.getByLabelText('Therapist')).queryByText('Front desk A (dummy)')).not.toBeInTheDocument();
    await userEvent.selectOptions(form.getByLabelText('Therapist'), 'Therapist A (dummy)');
    await userEvent.selectOptions(form.getByLabelText('Room'), 'Therapy room 1 (dummy)');
    await userEvent.clear(form.getByLabelText('Daily start time'));
    await userEvent.type(form.getByLabelText('Daily start time'), '07:00');
    await userEvent.click(form.getByRole('button', { name: 'Book sessions' }));
    expect(await form.findByRole('alert')).toHaveTextContent('Nothing was booked');
    await userEvent.click(form.getByRole('button', { name: 'Book sessions' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Booked 2 sessions with Therapist A (dummy) in Therapy room 1 (dummy).');
    expect(screen.getByRole('listitem', { name: 'Abhyanga, day 1' })).toHaveTextContent('7:00 am with Therapist A (dummy) in Therapy room 1 (dummy)');
    expect(calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({ therapistId: THER, roomId: ROOM.id, firstStart: '07:00' });
  });

  it('records the procedure consent against the practice form', async () => {
    const calls = setUp(['practitioner'], PRACT, {
      [`GET ${api}/programmes/${PROG}`]: { body: programme() },
      [`POST ${api}/programmes/${PROG}/consents`]: { status: 201, body: programme({ consentGiven: true,
        consents: [{ status: 'given', givenBy: 'patient', noticeVersion: 'practice-form-2026-12', scanId: null, recordedBy: PRACT, recordedAt: '2026-12-12T10:00:00Z' }] }) },
    });
    renderAt(`/practices/${A}/programmes/${PROG}`);
    const section = within(await screen.findByRole('region', { name: 'Procedure consent' }));
    expect(section.getByLabelText('Consent form')).toHaveDisplayValue("The practice's own signed consent form (not yet reviewed by a lawyer)");
    await userEvent.click(section.getByRole('button', { name: 'Record consent' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Consent recorded. Sessions can start.');
    expect(section.getByText(/Given by the patient/)).toBeInTheDocument();
    expect(section.getByRole('button', { name: 'Record withdrawal' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ status: 'given', givenBy: 'patient', noticeVersion: 'practice-form-2026-12' });
  });

  it('cancels a session with a reason and shows the oil a session took from stock', async () => {
    const withOil = programme({ sessions: [session({ status: 'done', oilUsed: [{ batchId: 'b1', batchNo: 'OIL-1', unit: 'ml', used: 40 }] }),
      programme().sessions[1]!] });
    const calls = setUp(['practitioner'], PRACT, {
      [`GET ${api}/programmes/${PROG}`]: { body: withOil },
      [`POST ${api}/programme-sessions/s2/cancel`]: { body: { ...withOil, sessions: [withOil.sessions[0]!, { ...withOil.sessions[1]!, status: 'cancelled', cancelReason: 'Travel (dummy)' }] } },
    });
    renderAt(`/practices/${A}/programmes/${PROG}`);
    expect(await screen.findByRole('listitem', { name: 'Abhyanga, day 1' })).toHaveTextContent('taken from stock: 40 ml from batch OIL-1');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Swedana, day 2' }));
    const form = within(screen.getByRole('form', { name: 'Cancel Swedana, day 2' }));
    await userEvent.type(form.getByLabelText('Reason'), ' Travel (dummy) ');
    await userEvent.click(form.getByRole('button', { name: 'Cancel session' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Cancelled Swedana, day 2.');
    expect(screen.getByRole('listitem', { name: 'Swedana, day 2' })).toHaveTextContent('Cancelled: Travel (dummy)');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'Travel (dummy)' });
  });

  it('lets the session\'s therapist add a note once it has started, and plan nothing', async () => {
    const started = programme({ consentGiven: true, sessions: [session({ appointment: {
      id: 'ap1', staffId: THER, roomId: ROOM.id, startsAt: atIndia(today, '08:00'), endsAt: atIndia(today, '08:45'), status: 'in_consult' } })] });
    const calls = setUp(['therapist'], THER, {
      [`GET ${api}/programmes/${PROG}`]: () => ({ body: calls.some((c) => c.method === 'POST')
        ? { ...started, notes: [{ id: 'n1', sessionId: 's1', note: 'Tolerated well (dummy)', createdBy: THER, createdAt: '2026-12-12T03:00:00Z' }] }
        : started }),
      [`POST ${api}/programme-sessions/s1/notes`]: { status: 201, body: {} },
      [`GET ${api}/staff`]: { body: { staff: [] } },
    });
    renderAt(`/practices/${A}/programmes/${PROG}`);
    const row = within(await screen.findByRole('listitem', { name: 'Abhyanga, day 1' }));
    expect(row.getByText(/In progress/)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Book the sessions' })).not.toBeInTheDocument();
    expect(row.queryByRole('button', { name: 'Cancel Abhyanga, day 1' })).not.toBeInTheDocument();
    await userEvent.click(row.getByRole('button', { name: 'Add a note to Abhyanga, day 1' }));
    await userEvent.type(row.getByLabelText('Session note'), 'Tolerated well (dummy)');
    await userEvent.click(row.getByRole('button', { name: 'Save note' }));
    expect(await row.findByText(/Tolerated well \(dummy\)/)).toBeInTheDocument();
  });
});

describe('programme templates', () => {
  it('turns lines that cover several days into one therapy per day, in order', () => {
    const row = (from: string, to: string, therapy: string, oilId = '') =>
      ({ from, to, phase: 'main' as const, therapy, minutes: '30', oilId, oilQuantity: oilId ? '50' : '' });
    expect(rowsToItems([row('2', '3', 'Abhyanga', OIL), row('1', '', 'Snehapana'), row('2', '2', 'Swedana')])).toEqual([
      { dayNo: 1, phase: 'main', therapy: 'Snehapana', minutes: 30, oilMedicineId: null, oilQuantity: null },
      { dayNo: 2, phase: 'main', therapy: 'Abhyanga', minutes: 30, oilMedicineId: OIL, oilQuantity: 50 },
      { dayNo: 2, phase: 'main', therapy: 'Swedana', minutes: 30, oilMedicineId: null, oilQuantity: null },
      { dayNo: 3, phase: 'main', therapy: 'Abhyanga', minutes: 30, oilMedicineId: OIL, oilQuantity: 50 },
    ]);
  });

  it('shows each template by phase and lets a practitioner add one', async () => {
    const calls = setUp(['practitioner'], PRACT, {
      [`POST ${api}/programme-templates`]: { status: 201, body: { ...template, id: 'new', name: 'Short (dummy)', days: 3 } },
      [`GET ${api}/formulary`]: { body: { medicines: [{ id: OIL, name: 'Dummy oil', active: true, createdAt: '2026-01-01T00:00:00Z' }] } },
    });
    renderAt(`/practices/${A}/programme-templates`);
    const card = within(await screen.findByRole('region', { name: 'Virechana 15 days (dummy)' }));
    expect(card.getByText('Recovery, day 11: Samsarjana karma (Dummy oil)')).toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Add a template' }));
    await userEvent.type(form.getByLabelText('Name'), 'Short (dummy)');
    await userEvent.clear(form.getByLabelText('Days'));
    await userEvent.type(form.getByLabelText('Days'), '3');
    const line = within(form.getByRole('group', { name: 'Therapy 1' }));
    await userEvent.type(line.getByLabelText('From day'), '1');
    await userEvent.type(line.getByLabelText('To day (optional)'), '3');
    await userEvent.type(line.getByLabelText('Therapy'), 'Abhyanga');
    await userEvent.selectOptions(line.getByLabelText('Oil (optional)'), 'Dummy oil');
    await userEvent.type(line.getByLabelText('Oil quantity'), '50');
    await userEvent.click(form.getByRole('button', { name: 'Add template' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added Short (dummy): 3 days, 3 sessions.');
    const body = calls.find((c) => c.method === 'POST')?.body as { items: unknown[]; days: number };
    expect(body.days).toBe(3);
    expect(body.items).toHaveLength(3);
  });

  it('does not let a therapist change templates', async () => {
    setUp(['therapist'], THER);
    renderAt(`/practices/${A}/programme-templates`);
    expect(await screen.findByRole('region', { name: 'Virechana 15 days (dummy)' })).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add a template' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retire Virechana 15 days (dummy)' })).not.toBeInTheDocument();
  });
});

describe('pharmacy', () => {
  it('lets a pharmacist take unused session oil back into its batch', async () => {
    const overview: StockOverview = {
      branchId: MAIN_BRANCH.id, soonDays: 90,
      medicines: [{ medicineId: OIL, name: 'Dummy oil', active: true, unit: 'ml', onHand: 460, expiredOnHand: 0, reorderLevel: null, low: false }],
      batches: [{ id: 'b1', branchId: MAIN_BRANCH.id, medicineId: OIL, medicine: 'Dummy oil', batchNo: 'OIL-1', expiresOn: '2031-06-30', unit: 'ml', onHand: 460, expired: false, expiringSoon: false }] as StockOverview['batches'],
    };
    const movement = { id: 'm1', kind: 'session_use', quantity: -40, reason: null, reference: null, note: null, otherBranchId: null,
      visitId: null, programmeSessionId: 's1', returnable: 40, createdBy: THER, createdAt: '2026-12-12T03:00:00Z' };
    const calls = setUp(['pharmacist'], 'a1000000-0000-0000-0000-000000000004', {
      [`GET ${api}/stock`]: { body: overview },
      [`GET ${api}/stock/batches/b1/movements`]: { body: { batch: overview.batches[0], movements: [movement] } },
      [`POST ${api}/programme-sessions/s1/oil-return`]: { status: 201, body: { returnable: 30 } },
      [`GET ${api}/staff`]: { body: { staff: [] } },
    });
    renderAt(`/practices/${A}/pharmacy`);
    await userEvent.click(await screen.findByRole('button', { name: 'History of Dummy oil, batch OIL-1' }));
    const history = within(await screen.findByRole('table', { name: 'History of Dummy oil, batch OIL-1' }));
    expect(await history.findByText(/Used in a therapy session/)).toBeInTheDocument();
    await userEvent.click(history.getByRole('button', { name: 'Take back unused oil' }));
    const form = within(history.getByRole('form', { name: 'Take back oil into batch OIL-1' }));
    await userEvent.type(form.getByLabelText('How much (up to 40)'), '10');
    await userEvent.click(form.getByRole('button', { name: 'Take back' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ batchId: 'b1', quantity: 10 }));
    expect(await screen.findByText('Took back 10 ml of Dummy oil into batch OIL-1.')).toBeInTheDocument();
  });
});
