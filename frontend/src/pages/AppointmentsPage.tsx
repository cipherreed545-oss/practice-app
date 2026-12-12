// Appointments (clinic suite step 2): a day or week calendar of one branch, for everyone or for one
// person or therapy room, with booking, changing the time, check-in, cancelling, and leave or blocked
// time. Admins, practitioners, visiting practitioners and front desk book; therapists see it and
// enter their own leave. Appointments hold no clinical notes, so front desk never sees a visit here.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  APPOINTMENT_KINDS, APPOINTMENT_KIND_LABELS, APPOINTMENT_STATUS_LABELS, can,
  type Appointment, type AppointmentKind, type AppointmentList, type BlockedTime, type BlockedTimeList,
  type NewAppointment, type NewBlockedTime, type PracticeMembership, type Room, type SavedBlockedTime, type ScheduleStaff,
} from '@practice/shared';
import { api } from '../api.ts';
import { useMe } from '../session.ts';
import { ErrorMessage, NotFound, useCurrentPractice } from '../ui.tsx';
import { useBranches } from './BranchesPage.tsx';
import {
  addDays, addMinutes, atIndia, dayHeading, indiaClock, indiaDay, indiaTime, indiaToday, patientByCode, patientLabel,
  staffName, useRooms, useScheduleStaff, weekStart,
} from '../schedule.ts';

export const LENGTHS = [10, 15, 20, 30, 45, 60, 90, 120];

export function AppointmentsPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'seeSchedule')) {
    return <main className="narrow"><h1>Appointments</h1><p>Appointments are for admins, practitioners, front desk and therapists.</p></main>;
  }
  return <Schedule practice={practice} />;
}

/** The open branches of the practice, and the one chosen (the first open branch until someone picks). */
export function useBranchChoice(orgId: string) {
  const branches = useBranches(orgId);
  const [chosen, setChosen] = useState<string | null>(null);
  const open = branches.data?.filter((b) => b.status === 'active') ?? [];
  const branchId = chosen && open.some((b) => b.id === chosen) ? chosen : open[0]?.id;
  return { branches, open, branchId, setBranchId: setChosen };
}

export function BranchPicker({ open, branchId, onChange }: { open: { id: string; name: string }[]; branchId: string | undefined; onChange: (id: string) => void }) {
  if (open.length < 2) return null;
  return (
    <label className="field">
      <span>Branch</span>
      <select value={branchId} onChange={(e) => onChange(e.target.value)}>
        {open.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
}

/** Who can be booked for a kind of appointment: therapy with therapists or practitioners, the rest with practitioners. */
export function bookable(staff: ScheduleStaff[], kind: AppointmentKind): ScheduleStaff[] {
  const roles = kind === 'therapy' ? ['therapist', 'practitioner'] : ['practitioner', 'visiting_practitioner'];
  return staff.filter((s) => s.roles.some((r) => roles.includes(r)));
}

function Schedule({ practice }: { practice: PracticeMembership }) {
  const orgId = practice.id;
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const today = indiaToday();
  const { branches, open, branchId, setBranchId } = useBranchChoice(orgId);
  const staff = useScheduleStaff(orgId);
  const rooms = useRooms(orgId);
  const [day, setDay] = useState(today);
  const [view, setView] = useState<'day' | 'week'>('day');
  const [who, setWho] = useState('');   // '' everyone; 'p:<user id>' or 'r:<room id>'
  const [message, setMessage] = useState<string | null>(null);
  const canSchedule = can(practice.roles, 'schedule');
  const myId = useMe().data?.userId;

  const from = view === 'day' ? day : weekStart(day);
  const to = view === 'day' ? day : addDays(from, 6);
  const appointments = useQuery({
    queryKey: ['appointments', orgId, branchId, from, to],
    queryFn: () => api<AppointmentList>(`/api/practices/${orgId}/appointments?${new URLSearchParams({ from, to, branchId: branchId! })}`),
    enabled: !!branchId,
    select: (r) => r.appointments,
  });
  const blocked = useQuery({
    queryKey: ['blocked-times', orgId, from, to],
    queryFn: () => api<BlockedTimeList>(`/api/practices/${orgId}/blocked-times?${new URLSearchParams({ from, to })}`),
    select: (r) => r.blockedTimes,
  });
  const refresh = async (text: string) => {
    setMessage(text);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['appointments', orgId] }),
      queryClient.invalidateQueries({ queryKey: ['blocked-times', orgId] }),
      queryClient.invalidateQueries({ queryKey: ['queue', orgId] }),
    ]);
  };

  if (branches.isPending || staff.isPending || rooms.isPending) return <p>Loading…</p>;
  if (branches.isError) return <ErrorMessage error={branches.error} />;
  if (staff.isError) return <ErrorMessage error={staff.error} />;
  if (rooms.isError) return <ErrorMessage error={rooms.error} />;
  const branchRooms = rooms.data.filter((r) => r.branchId === branchId);
  const days = Array.from({ length: view === 'day' ? 1 : 7 }, (_, i) => addDays(from, i));
  const shows = (staffId: string | null, roomId: string | null) =>
    !who || who === `p:${staffId}` || who === `r:${roomId}`;
  const roomIds = new Set(branchRooms.map((r) => r.id));
  const visibleBlocked = (blocked.data ?? []).filter((b) => b.status === 'active' && (b.staffId || roomIds.has(b.roomId!)) && shows(b.staffId, b.roomId));

  return (
    <main>
      <h1>Appointments</h1>
      {message && <p className="card" role="status">{message}</p>}
      <section className="card actions" aria-label="What to show">
        <BranchPicker open={open} branchId={branchId} onChange={(id) => { setBranchId(id); setWho(''); setMessage(null); }} />
        <label className="field">
          <span>Show</span>
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Everyone</option>
            <optgroup label="People">
              {staff.data.map((s) => <option key={s.userId} value={`p:${s.userId}`}>{s.displayName ?? 'Unnamed'}</option>)}
            </optgroup>
            {branchRooms.length > 0 && (
              <optgroup label="Therapy rooms">
                {branchRooms.map((r) => <option key={r.id} value={`r:${r.id}`}>{r.name}{r.status === 'closed' ? ' (closed)' : ''}</option>)}
              </optgroup>
            )}
          </select>
        </label>
        <label className="field">
          <span>Date</span>
          <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        </label>
        <span className="actions" role="group" aria-label="Day or week">
          <button type="button" aria-pressed={view === 'day'} onClick={() => setView('day')}>Day</button>
          <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>Week</button>
        </span>
        <span className="actions">
          <button type="button" onClick={() => setDay(addDays(day, view === 'day' ? -1 : -7))}>{view === 'day' ? 'Previous day' : 'Previous week'}</button>
          <button type="button" onClick={() => setDay(today)}>Today</button>
          <button type="button" onClick={() => setDay(addDays(day, view === 'day' ? 1 : 7))}>{view === 'day' ? 'Next day' : 'Next week'}</button>
        </span>
        {can(practice.roles, 'admin') && <Link to={`/practices/${orgId}/rooms`}>Therapy rooms</Link>}
      </section>

      {canSchedule && branchId && (
        <BookForm orgId={orgId} branchId={branchId} staff={staff.data} rooms={branchRooms} day={day < today ? today : day}
          initialCode={params.get('patient') ?? ''} onDone={refresh} />
      )}

      {appointments.isPending ? <p>Loading…</p> : appointments.isError ? <ErrorMessage error={appointments.error} /> : days.map((d) => {
        const list = appointments.data.filter((a) => indiaDay(a.startsAt) === d && shows(a.staffId, a.roomId));
        const away = visibleBlocked.filter((b) => indiaDay(b.startsAt) <= d && indiaDay(addMinutes(b.endsAt, -1)) >= d);
        return (
          <section key={d} className="card" aria-label={dayHeading(d)}>
            <h2>{dayHeading(d)}{d === today && <span className="muted"> (today)</span>}</h2>
            {away.map((b) => (
              <BlockedRow key={b.id} orgId={orgId} entry={b} staff={staff.data} rooms={rooms.data}
                canLift={canSchedule || (!!myId && b.staffId === myId)} onDone={refresh} />
            ))}
            {list.length === 0 ? <p className="muted">No appointments.</p> : (
              <ul className="appointments">
                {list.map((a) => (
                  <li key={a.id}>
                    <AppointmentLine a={a} staff={staff.data} rooms={rooms.data} />
                    <AppointmentActions orgId={orgId} a={a} roles={practice.roles} today={today} onDone={refresh} allowMove />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <LeaveForm orgId={orgId} practice={practice} staff={staff.data} rooms={branchRooms} day={day} onDone={refresh} />
    </main>
  );
}

export function AppointmentLine({ a, staff, rooms }: { a: Appointment; staff: ScheduleStaff[]; rooms: Room[] }) {
  const room = a.roomId ? rooms.find((r) => r.id === a.roomId)?.name ?? 'A room' : null;
  return (
    <span>
      {a.queueNumber !== null && <strong>No. {a.queueNumber} · </strong>}
      {a.walkIn ? `Walk-in, came ${indiaTime(a.checkedInAt ?? a.startsAt)}` : `${indiaTime(a.startsAt)} to ${indiaTime(a.endsAt)}`}
      {' · '}{patientLabel(a)} · {APPOINTMENT_KIND_LABELS[a.kind]} · {staffName(staff, a.staffId)}
      {room && <> · {room}</>}
      {' '}<span className="badge">{APPOINTMENT_STATUS_LABELS[a.status]}</span>
    </span>
  );
}

/** The buttons for one appointment, by its status and what this person may do. */
export function AppointmentActions({ orgId, a, roles, today, onDone, allowMove = false }: {
  orgId: string; a: Appointment; roles: PracticeMembership['roles']; today: string; onDone: (text: string) => Promise<void>; allowMove?: boolean;
}) {
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const [moving, setMoving] = useState(false);
  const canSchedule = can(roles, 'schedule');
  const canStart = can(roles, 'startConsult');
  const day = indiaDay(a.startsAt);
  const who = a.patientCode;

  async function act(path: string, text: string) {
    setError(null);
    try {
      await api<Appointment>(`/api/practices/${orgId}/appointments/${a.id}/${path}`, { method: 'POST' });
      await onDone(text);
    } catch (err) {
      setError(err);
    }
  }
  async function start() {
    setError(null);
    try {
      await api<Appointment>(`/api/practices/${orgId}/appointments/${a.id}/start`, { method: 'POST' });
      navigate(writeVisit(orgId, a));
    } catch (err) {
      setError(err);
    }
  }

  return (
    <>
      <span className="actions">
        {a.status === 'booked' && canSchedule && day === today && (
          <button type="button" className="primary" aria-label={`Check in ${who}`} onClick={() => act('check-in', `Checked in ${who}.`)}>Check in</button>
        )}
        {a.status === 'checked_in' && canStart && (
          <button type="button" className="primary" aria-label={`Start visit for ${who}`} onClick={start}>Start visit</button>
        )}
        {a.status === 'in_consult' && canStart && (a.visitId
          ? <Link to={`/practices/${orgId}/visits/${a.visitId}`}>Open the visit</Link>
          : <Link to={writeVisit(orgId, a)}>Write the visit</Link>)}
        {a.status === 'in_consult' && canSchedule && (
          <button type="button" aria-label={`Finish ${who}`} onClick={() => act('finish', `Finished with ${who}.`)}>Finish</button>
        )}
        {a.status === 'booked' && canSchedule && allowMove && (
          <button type="button" aria-label={`Change time for ${who}`} onClick={() => setMoving(!moving)}>Change time</button>
        )}
        {(a.status === 'booked' || a.status === 'checked_in') && canSchedule && (
          <button type="button" aria-label={`Cancel ${who}`} onClick={() => act('cancel', `Cancelled the appointment for ${who}.`)}>Cancel</button>
        )}
        {a.status === 'booked' && canSchedule && day <= today && (
          <button type="button" aria-label={`Did not come: ${who}`} onClick={() => act('no-show', `Marked ${who} as did not come.`)}>Did not come</button>
        )}
      </span>
      {moving && <MoveForm orgId={orgId} a={a} onDone={async (text) => { setMoving(false); await onDone(text); }} />}
      {error !== null && <ErrorMessage error={error} />}
    </>
  );
}

function writeVisit(orgId: string, a: Appointment) {
  return `/practices/${orgId}/patients/${a.patientId}/visits/new?${new URLSearchParams({ mode: 'new', appointment: a.id })}`;
}

function minutesBetween(a: string, b: string) {
  return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000);
}

function MoveForm({ orgId, a, onDone }: { orgId: string; a: Appointment; onDone: (text: string) => Promise<void> }) {
  const [day, setDay] = useState(indiaDay(a.startsAt));
  const [clock, setClock] = useState(indiaClock(a.startsAt));
  const [length, setLength] = useState(minutesBetween(a.startsAt, a.endsAt));
  const [error, setError] = useState<unknown>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const startsAt = atIndia(day, clock);
      await api<Appointment>(`/api/practices/${orgId}/appointments/${a.id}`, { method: 'PATCH', body: { startsAt, endsAt: addMinutes(startsAt, length) } });
      await onDone(`Moved ${a.patientCode} to ${dayHeading(day)} at ${indiaTime(startsAt)}.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="actions" onSubmit={save} aria-label={`New time for ${a.patientCode}`}>
      <label className="field"><span>New date</span><input type="date" required value={day} onChange={(e) => setDay(e.target.value)} /></label>
      <label className="field"><span>New start time</span><input type="time" required value={clock} onChange={(e) => setClock(e.target.value)} /></label>
      <LengthField value={length} onChange={setLength} />
      <button type="submit">Save new time</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

function LengthField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const choices = LENGTHS.includes(value) ? LENGTHS : [...LENGTHS, value].sort((x, y) => x - y);
  return (
    <label className="field">
      <span>Length</span>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {choices.map((m) => <option key={m} value={m}>{m} minutes</option>)}
      </select>
    </label>
  );
}

function BookForm({ orgId, branchId, staff, rooms, day, initialCode, onDone }: {
  orgId: string; branchId: string; staff: ScheduleStaff[]; rooms: Room[]; day: string; initialCode: string; onDone: (text: string) => Promise<void>;
}) {
  const [code, setCode] = useState(initialCode);
  const [kind, setKind] = useState<AppointmentKind>('in_clinic');
  const [staffId, setStaffId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [date, setDate] = useState(day);
  const [clock, setClock] = useState('10:00');
  const [length, setLength] = useState(15);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const people = bookable(staff, kind);
  const openRooms = rooms.filter((r) => r.status === 'active');

  async function book(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (!staffId) throw new Error('Choose who the appointment is with.');
      if (kind === 'therapy' && !roomId) throw new Error('Choose a therapy room.');
      const patient = await patientByCode(orgId, code);
      const startsAt = atIndia(date, clock);
      const body: NewAppointment = {
        branchId, patientId: patient.id, kind, staffId, startsAt, endsAt: addMinutes(startsAt, length),
        ...(kind === 'therapy' ? { roomId } : {}),
      };
      await api<Appointment>(`/api/practices/${orgId}/appointments`, { method: 'POST', body });
      setCode('');
      await onDone(`Booked ${patient.code} with ${staffName(staff, staffId)} on ${dayHeading(date)} at ${indiaTime(startsAt)}.`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={book} aria-label="Book an appointment">
      <h2>Book an appointment</h2>
      <div className="actions">
        <label className="field">
          <span>Patient code</span>
          <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="For example P001" autoComplete="off" />
        </label>
        <label className="field">
          <span>Type</span>
          <select value={kind} onChange={(e) => { setKind(e.target.value as AppointmentKind); setStaffId(''); setRoomId(''); }}>
            {APPOINTMENT_KINDS.map((k) => <option key={k} value={k}>{APPOINTMENT_KIND_LABELS[k]}</option>)}
          </select>
        </label>
        <label className="field">
          <span>With</span>
          <select value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Choose…</option>
            {people.map((s) => <option key={s.userId} value={s.userId}>{s.displayName ?? 'Unnamed'}</option>)}
          </select>
        </label>
        {kind === 'therapy' && (
          <label className="field">
            <span>Room</span>
            <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">Choose…</option>
              {openRooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
        )}
        <label className="field"><span>Date</span><input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="field"><span>Start time</span><input type="time" required value={clock} onChange={(e) => setClock(e.target.value)} /></label>
        <LengthField value={length} onChange={setLength} />
      </div>
      {kind === 'therapy' && openRooms.length === 0 && <p className="note">This branch has no open therapy room. An admin can add one on the Therapy rooms page.</p>}
      {kind === 'video' && <p className="muted">Video appointments need a practitioner whose registration has been checked.</p>}
      <p className="muted">Times are India time. Do not put notes about the patient's health here; they go in the visit.</p>
      <button type="submit" className="primary" disabled={busy || !code.trim()}>Book</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

function BlockedRow({ orgId, entry: b, staff, rooms, canLift, onDone }: {
  orgId: string; entry: BlockedTime; staff: ScheduleStaff[]; rooms: Room[]; canLift: boolean; onDone: (text: string) => Promise<void>;
}) {
  const [error, setError] = useState<unknown>(null);
  const what = b.staffId ? staffName(staff, b.staffId) : rooms.find((r) => r.id === b.roomId)?.name ?? 'A room';
  const label = `${what}: ${b.kind === 'leave' ? 'on leave' : 'not available'} from ${dayHeading(indiaDay(b.startsAt))} ${indiaTime(b.startsAt)} to ${dayHeading(indiaDay(b.endsAt))} ${indiaTime(b.endsAt)}`;
  async function lift() {
    setError(null);
    try {
      await api<BlockedTime>(`/api/practices/${orgId}/blocked-times/${b.id}`, { method: 'PATCH', body: { status: 'cancelled' } });
      await onDone(`Lifted: ${what} can be booked again then.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <p className="notice">
      {label}{' '}
      {canLift && <button type="button" aria-label={`Lift ${b.kind === 'leave' ? 'leave' : 'blocked time'} for ${what}`} onClick={lift}>Lift</button>}
      {error !== null && <ErrorMessage error={error} />}
    </p>
  );
}

/**
 * Leave for a person, or a room blocked. Booking roles enter it for anyone; therapists and others
 * only their own leave. Bookings already inside it stay booked and are listed to move or cancel.
 */
function LeaveForm({ orgId, practice, staff, rooms, day, onDone }: {
  orgId: string; practice: PracticeMembership; staff: ScheduleStaff[]; rooms: Room[]; day: string; onDone: (text: string) => Promise<void>;
}) {
  const me = useMe();
  const myId = me.data?.userId ?? '';
  const anyone = can(practice.roles, 'schedule');
  const people = anyone ? staff : staff.filter((s) => s.userId === myId);
  const [target, setTarget] = useState('');
  const [fromDay, setFromDay] = useState(day);
  const [fromClock, setFromClock] = useState('09:00');
  const [toDay, setToDay] = useState(day);
  const [toClock, setToClock] = useState('18:00');
  const [clashes, setClashes] = useState<Appointment[]>([]);
  const [error, setError] = useState<unknown>(null);
  if (people.length === 0 && !anyone) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setClashes([]);
    try {
      if (!target) throw new Error('Choose a person or a room.');
      const isRoom = target.startsWith('r:');
      const body: NewBlockedTime = {
        kind: isRoom ? 'blocked' : 'leave',
        ...(isRoom ? { roomId: target.slice(2) } : { staffId: target.slice(2) }),
        startsAt: atIndia(fromDay, fromClock), endsAt: atIndia(toDay, toClock),
      };
      const saved = await api<SavedBlockedTime>(`/api/practices/${orgId}/blocked-times`, { method: 'POST', body });
      setClashes(saved.clashes);
      const what = isRoom ? rooms.find((r) => r.id === body.roomId)?.name ?? 'The room' : staffName(staff, body.staffId ?? null);
      await onDone(saved.clashes.length === 0
        ? `Saved. ${what} cannot be booked then.`
        : `Saved. ${what} cannot be booked then, but ${saved.clashes.length} booking${saved.clashes.length === 1 ? ' is' : 's are'} already inside that time and still booked.`);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="card" onSubmit={save} aria-label="Leave or blocked time">
      <h2>Leave or blocked time</h2>
      <div className="actions">
        <label className="field">
          <span>Who or what</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Choose…</option>
            {people.map((s) => <option key={s.userId} value={`p:${s.userId}`}>{s.displayName ?? 'Unnamed'}</option>)}
            {anyone && rooms.filter((r) => r.status === 'active').map((r) => <option key={r.id} value={`r:${r.id}`}>{r.name} (room)</option>)}
          </select>
        </label>
        <label className="field"><span>From date</span><input type="date" required value={fromDay} onChange={(e) => setFromDay(e.target.value)} /></label>
        <label className="field"><span>From time</span><input type="time" required value={fromClock} onChange={(e) => setFromClock(e.target.value)} /></label>
        <label className="field"><span>To date</span><input type="date" required value={toDay} onChange={(e) => setToDay(e.target.value)} /></label>
        <label className="field"><span>To time</span><input type="time" required value={toClock} onChange={(e) => setToClock(e.target.value)} /></label>
      </div>
      <button type="submit">Save</button>
      {error !== null && <ErrorMessage error={error} />}
      {clashes.length > 0 && (
        <div role="note" className="notice">
          <p>These bookings are inside that time. They have not been cancelled; move or cancel each one:</p>
          <ul>{clashes.map((a) => <li key={a.id}>{dayHeading(indiaDay(a.startsAt))} {indiaTime(a.startsAt)} · {patientLabel(a)}</li>)}</ul>
        </div>
      )}
    </form>
  );
}
