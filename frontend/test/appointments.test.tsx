// Appointments, the live queue and therapy rooms (clinic suite step 2), with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Appointment, MeResponse, Role, Room } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, renderAt, signedIn } from './helpers.tsx';
import { addDays, atIndia, dayHeading, indiaToday, weekStart } from '../src/schedule.ts';

const today = indiaToday();
const api = `/api/practices/${A}`;
const PRACT = 'a1000000-0000-0000-0000-000000000002';
const THER = 'a1000000-0000-0000-0000-000000000005';
const FRONT = 'a1000000-0000-0000-0000-000000000004';
const PID = 'a2000000-0000-0000-0000-000000000001';
const ROOM: Room = { id: 'a7000000-0000-0000-0000-000000000001', branchId: MAIN_BRANCH.id, name: 'Therapy room 1 (dummy)', status: 'active', createdAt: '2026-01-01T00:00:00Z' };
const STAFF = [
  { userId: PRACT, displayName: 'Dr Practitioner A (dummy)', roles: ['practitioner'] as Role[] },
  { userId: THER, displayName: 'Therapist A (dummy)', roles: ['therapist'] as Role[] },
];

function me(roles: Role[], userId = FRONT): MeResponse {
  return { userId, email: 'a.someone@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles, registration: roles.includes('practitioner') ? 'checked' : null }] };
}

function appt(over: Partial<Appointment> = {}): Appointment {
  return {
    id: 'a8000000-0000-0000-0000-000000000001', branchId: MAIN_BRANCH.id, patientId: PID, patientCode: 'P001', patientName: 'Dummy Patient One',
    kind: 'in_clinic', walkIn: false, staffId: PRACT, roomId: null, startsAt: atIndia(today, '10:00'), endsAt: atIndia(today, '10:15'),
    status: 'booked', queueNumber: null, checkedInAt: null, startedAt: null, finishedAt: null, visitId: null, ...over,
  };
}

/** Answers every schedule screen needs: who can be booked, the rooms, and nobody away. */
function scheduleApi(roles: Role[], routes: Record<string, unknown> = {}, userId?: string) {
  signedIn();
  return fakeApi({
    'GET /api/me': { body: me(roles, userId) },
    [`GET ${api}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
    [`GET ${api}/schedule-staff`]: { body: { staff: STAFF } },
    [`GET ${api}/rooms`]: { body: { rooms: [ROOM] } },
    [`GET ${api}/blocked-times`]: { body: { blockedTimes: [] } },
    ...(routes as Record<string, never>),
  });
}

describe('appointments calendar', () => {
  it('is linked for front desk, shows the day with names, and books with India times', async () => {
    const calls = scheduleApi(['front_desk'], {
      [`GET ${api}/appointments`]: { body: { appointments: [appt()] } },
      [`GET ${api}/patients`]: { body: { patients: [{ id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: true }], nextAfter: null } },
      [`POST ${api}/appointments`]: { status: 201, body: appt({ id: 'new' }) },
    });
    renderAt(`/practices/${A}/appointments`);
    expect(await screen.findByRole('link', { name: 'Appointments' })).toHaveAttribute('href', `/practices/${A}/appointments`);
    expect(screen.getByRole('link', { name: "Today's queue" })).toHaveAttribute('href', `/practices/${A}/queue`);
    const day = within(await screen.findByRole('region', { name: dayHeading(today) }));
    expect(await day.findByText(/10:00 am to 10:15 am · Dummy Patient One \(P001\) · In clinic · Dr Practitioner A \(dummy\)/)).toBeInTheDocument();
    expect(day.getByRole('button', { name: 'Check in P001' })).toBeInTheDocument();
    expect(day.queryByRole('button', { name: 'Start visit for P001' })).not.toBeInTheDocument();   // front desk never opens a visit
    const listCall = calls.find((c) => c.url.pathname === `${api}/appointments`)!;
    expect(Object.fromEntries(listCall.url.searchParams)).toEqual({ from: today, to: today, branchId: MAIN_BRANCH.id });

    const form = within(screen.getByRole('form', { name: 'Book an appointment' }));
    await userEvent.type(form.getByLabelText('Patient code'), 'p001');
    await userEvent.selectOptions(form.getByLabelText('Type'), 'therapy');
    // Therapy is with a therapist or practitioner, in a room.
    expect(form.getByRole('option', { name: 'Therapist A (dummy)' })).toBeInTheDocument();
    await userEvent.selectOptions(form.getByLabelText('With'), THER);
    await userEvent.selectOptions(form.getByLabelText('Room'), ROOM.id);
    const date = addDays(today, 1);
    await userEvent.clear(form.getByLabelText('Date'));
    await userEvent.type(form.getByLabelText('Date'), date);
    await userEvent.clear(form.getByLabelText('Start time'));
    await userEvent.type(form.getByLabelText('Start time'), '11:30');
    await userEvent.selectOptions(form.getByLabelText('Length'), '45');
    await userEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Booked P001 with Therapist A (dummy)');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      branchId: MAIN_BRANCH.id, patientId: PID, kind: 'therapy', staffId: THER, roomId: ROOM.id,
      startsAt: atIndia(date, '11:30'), endsAt: new Date(new Date(atIndia(date, '12:15')).getTime()).toISOString(),
    });
  });

  it('shows the plain message when the person or room is already booked', async () => {
    scheduleApi(['front_desk'], {
      [`GET ${api}/appointments`]: { body: { appointments: [] } },
      [`GET ${api}/patients`]: { body: { patients: [{ id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: false }], nextAfter: null } },
      [`POST ${api}/appointments`]: { status: 409, body: { error: 'This person already has an appointment at that time.' } },
    });
    renderAt(`/practices/${A}/appointments`);
    const form = within(await screen.findByRole('form', { name: 'Book an appointment' }));
    await userEvent.type(form.getByLabelText('Patient code'), 'P001');
    await userEvent.selectOptions(form.getByLabelText('With'), PRACT);
    await userEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This person already has an appointment at that time.');
  });

  it('refuses an unknown patient code before booking', async () => {
    const calls = scheduleApi(['front_desk'], {
      [`GET ${api}/appointments`]: { body: { appointments: [] } },
      [`GET ${api}/patients`]: { body: { patients: [], nextAfter: null } },
    });
    renderAt(`/practices/${A}/appointments`);
    const form = within(await screen.findByRole('form', { name: 'Book an appointment' }));
    await userEvent.type(form.getByLabelText('Patient code'), 'P999');
    await userEvent.selectOptions(form.getByLabelText('With'), PRACT);
    await userEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No patient has the code P999.');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows a week for one room, and moves a booking', async () => {
    const sameWeek = today;   // always inside this week, even on a Sunday
    const calls = scheduleApi(['admin'], {
      [`GET ${api}/appointments`]: { body: { appointments: [
        appt({ kind: 'therapy', staffId: THER, roomId: ROOM.id, startsAt: atIndia(sameWeek, '09:00'), endsAt: atIndia(sameWeek, '10:00') }),
        appt({ id: 'other', patientCode: 'P002', patientName: 'Dummy Patient Two' }),
      ] } },
      [`PATCH ${api}/appointments/a8000000-0000-0000-0000-000000000001`]: { body: appt() },
    });
    renderAt(`/practices/${A}/appointments`);
    expect(await screen.findByRole('link', { name: 'Therapy rooms' })).toHaveAttribute('href', `/practices/${A}/rooms`);
    await userEvent.click(screen.getByRole('button', { name: 'Week' }));
    await userEvent.selectOptions(screen.getByLabelText('Show'), `r:${ROOM.id}`);
    await waitFor(() => expect(calls.some((c) => c.url.searchParams.get('from') === weekStart(today))).toBe(true));
    expect(await screen.findAllByRole('region', { name: /\d{4}/ })).toHaveLength(7);
    expect(screen.getByText(/9:00 am to 10:00 am · Dummy Patient One \(P001\) · Therapy · Therapist A \(dummy\) · Therapy room 1/)).toBeInTheDocument();
    expect(screen.queryByText(/Dummy Patient Two/)).not.toBeInTheDocument();   // not in that room

    await userEvent.click(screen.getByRole('button', { name: 'Change time for P001' }));
    const move = within(screen.getByRole('form', { name: 'New time for P001' }));
    await userEvent.clear(move.getByLabelText('New start time'));
    await userEvent.type(move.getByLabelText('New start time'), '14:00');
    await userEvent.click(move.getByRole('button', { name: 'Save new time' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Moved P001 to');
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({
      startsAt: atIndia(sameWeek, '14:00'), endsAt: new Date(atIndia(sameWeek, '15:00')).toISOString(),
    });
  });

  it('lets a therapist see the calendar and enter only their own leave, and lists bookings inside it', async () => {
    const clash = appt({ kind: 'therapy', staffId: THER, roomId: ROOM.id, patientName: null });
    const calls = scheduleApi(['therapist'], {
      [`GET ${api}/appointments`]: { body: { appointments: [clash] } },
      [`POST ${api}/blocked-times`]: { status: 201, body: { blockedTime: { id: 'bt1', staffId: THER, roomId: null, kind: 'leave', startsAt: atIndia(today, '09:00'), endsAt: atIndia(today, '18:00'), status: 'active' }, clashes: [clash] } },
    }, THER);
    renderAt(`/practices/${A}/appointments`);
    expect(await screen.findByText(/10:00 am to 10:15 am · P001 · Therapy/)).toBeInTheDocument();   // code only, no name
    expect(screen.queryByRole('form', { name: 'Book an appointment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check in P001' })).not.toBeInTheDocument();
    const leave = within(screen.getByRole('form', { name: 'Leave or blocked time' }));
    const who = leave.getByLabelText('Who or what');
    expect(within(who).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose…', 'Therapist A (dummy)']);
    await userEvent.selectOptions(who, `p:${THER}`);
    await userEvent.click(leave.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('note')).toHaveTextContent('They have not been cancelled');
    expect(screen.getByRole('status')).toHaveTextContent('1 booking is already inside that time and still booked.');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ kind: 'leave', staffId: THER, startsAt: atIndia(today, '09:00'), endsAt: atIndia(today, '18:00') });
  });

  it.each([['data_entry'], ['pharmacist']] as [Role][])('is not offered to %s', async (role) => {
    scheduleApi([role]);
    renderAt(`/practices/${A}/appointments`);
    expect(await screen.findByText('Appointments are for admins, practitioners, front desk and therapists.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Appointments' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: "Today's queue" })).not.toBeInTheDocument();
  });

  it('is offered from the patient page to people who book', async () => {
    scheduleApi(['front_desk'], {
      [`GET ${api}/patients/${PID}`]: { body: { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, consents: [] } },
      [`GET ${api}/patients/${PID}/identity`]: { body: null },
    });
    renderAt(`/practices/${A}/patients/${PID}`);
    expect(await screen.findByRole('link', { name: 'Book an appointment' })).toHaveAttribute('href', `/practices/${A}/appointments?patient=P001`);
  });
});

describe("today's queue", () => {
  const queueUrl = `${api}/queue`;

  it('adds a walk-in, checks people in and groups the queue, for front desk', async () => {
    const calls = scheduleApi(['front_desk'], {
      [`GET ${queueUrl}`]: { body: { day: today, branchId: MAIN_BRANCH.id, appointments: [
        appt({ id: 'w', walkIn: true, status: 'checked_in', queueNumber: 1, checkedInAt: atIndia(today, '09:05'), patientCode: 'P002', patientName: 'Dummy Patient Two' }),
        appt(),
      ] } },
      [`GET ${api}/patients`]: { body: { patients: [{ id: 'p3', code: 'P003', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, hasIdentity: false }], nextAfter: null } },
      [`POST ${api}/walk-ins`]: { status: 201, body: appt({ id: 'w2', walkIn: true, status: 'checked_in', queueNumber: 2 }) },
      [`POST ${api}/appointments/a8000000-0000-0000-0000-000000000001/check-in`]: { body: appt({ status: 'checked_in', queueNumber: 3 }) },
    });
    renderAt(`/practices/${A}/queue`);
    const waiting = within(await screen.findByRole('region', { name: 'Waiting' }));
    expect(waiting.getByRole('listitem')).toHaveTextContent('No. 1 · Walk-in, came 9:05 am · Dummy Patient Two (P002)');
    expect(waiting.queryByRole('button', { name: 'Start visit for P002' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Expected today' })).getByText(/Dummy Patient One/)).toBeInTheDocument();
    expect(screen.getByText(/refreshes itself every 15 seconds/)).toBeInTheDocument();

    const form = within(screen.getByRole('form', { name: 'Add a walk-in' }));
    await userEvent.type(form.getByLabelText('Walk-in patient code'), 'P003');
    await userEvent.click(form.getByRole('button', { name: 'Add walk-in' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added P003 as a walk-in. Queue number 2.');
    expect(calls.find((c) => c.url.pathname.endsWith('/walk-ins'))!.body).toEqual({ branchId: MAIN_BRANCH.id, patientId: 'p3', kind: 'in_clinic' });

    await userEvent.click(screen.getByRole('button', { name: 'Check in P001' }));
    expect(await screen.findByText('Checked in P001.')).toBeInTheDocument();
  });

  it('lets a practitioner start the visit, which is saved against the appointment', async () => {
    const patientUrl = `${api}/patients/${PID}`;
    const calls = scheduleApi(['practitioner'], {
      [`GET ${queueUrl}`]: { body: { day: today, branchId: MAIN_BRANCH.id, appointments: [appt({ status: 'checked_in', queueNumber: 1 })] } },
      [`POST ${api}/appointments/a8000000-0000-0000-0000-000000000001/start`]: { body: appt({ status: 'in_consult', queueNumber: 1 }) },
      [`GET ${patientUrl}`]: { body: { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 0, lastVisitDate: null, consents: [] } },
      [`GET ${patientUrl}/timeline`]: { body: { patient: { id: PID, code: 'P001' }, visits: [] } },
      [`POST ${patientUrl}/visits`]: { status: 201, body: { visit: { id: 'v1', visitDate: today, status: 'draft' }, warnings: [] } },
    }, PRACT);
    renderAt(`/practices/${A}/queue`);
    await userEvent.click(await screen.findByRole('button', { name: 'Start visit for P001' }));
    expect(await screen.findByRole('heading', { name: 'Add new visit' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.pathname === `${patientUrl}/visits`)).toBe(true));
    const post = calls.find((c) => c.method === 'POST' && c.url.pathname === `${patientUrl}/visits`)!;
    expect(post.body).toMatchObject({ entryMode: 'new', appointmentId: 'a8000000-0000-0000-0000-000000000001' });
    expect(calls.findIndex((c) => c.url.pathname.endsWith('/start'))).toBeLessThan(calls.indexOf(post));
  });

  it('offers the visit and Finish once the consultation has started', async () => {
    scheduleApi(['practitioner'], {
      [`GET ${queueUrl}`]: { body: { day: today, branchId: MAIN_BRANCH.id, appointments: [appt({ status: 'in_consult', queueNumber: 1, visitId: 'v9' })] } },
    }, PRACT);
    renderAt(`/practices/${A}/queue`);
    const withPract = within(await screen.findByRole('region', { name: 'With a practitioner' }));
    expect(withPract.getByRole('link', { name: 'Open the visit' })).toHaveAttribute('href', `/practices/${A}/visits/v9`);
    expect(withPract.getByRole('button', { name: 'Finish P001' })).toBeInTheDocument();
  });
});

describe('therapy rooms', () => {
  it('lets admins add, rename and close rooms', async () => {
    const calls = scheduleApi(['admin'], {
      [`POST ${api}/rooms`]: { status: 201, body: { ...ROOM, id: 'r2', name: 'Therapy room 2 (dummy)' } },
      [`PATCH ${api}/rooms/${ROOM.id}`]: { body: { ...ROOM, status: 'closed' } },
    });
    renderAt(`/practices/${A}/rooms`);
    const list = within(await screen.findByRole('region', { name: `Rooms at ${MAIN_BRANCH.name}` }));
    expect(list.getByText('Therapy room 1 (dummy)')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('New room name'), 'Therapy room 2 (dummy)');
    await userEvent.click(screen.getByRole('button', { name: 'Add room' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added Therapy room 2 (dummy).');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ branchId: MAIN_BRANCH.id, name: 'Therapy room 2 (dummy)' });
    await userEvent.click(list.getByRole('button', { name: 'Close Therapy room 1 (dummy)' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'closed' }));
  });

  it('is only for admins', async () => {
    scheduleApi(['front_desk']);
    renderAt(`/practices/${A}/rooms`);
    expect(await screen.findByText('Only admins can change the therapy rooms.')).toBeInTheDocument();
  });
});
