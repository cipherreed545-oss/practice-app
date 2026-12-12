// Today's queue at one branch (clinic suite step 2): who is expected, who is waiting in queue-number
// order, who is with a practitioner and who is done. It refreshes itself every 15 seconds. Front desk
// adds walk-ins and checks people in; practitioners start the visit from here.
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  APPOINTMENT_KIND_LABELS, can, type Appointment, type AppointmentKind, type NewWalkIn, type PracticeMembership,
  type Queue, type Room, type ScheduleStaff,
} from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, useCurrentPractice } from '../ui.tsx';
import { AppointmentActions, AppointmentLine, BranchPicker, bookable, useBranchChoice } from './AppointmentsPage.tsx';
import { dayHeading, patientByCode, useRooms, useScheduleStaff } from '../schedule.ts';

export const QUEUE_REFRESH_MS = 15_000;

export function QueuePage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'seeSchedule')) {
    return <main className="narrow"><h1>Today's queue</h1><p>The queue is for admins, practitioners, front desk and therapists.</p></main>;
  }
  return <TodaysQueue practice={practice} />;
}

const GROUPS: { title: string; statuses: Appointment['status'][] }[] = [
  { title: 'Waiting', statuses: ['checked_in'] },
  { title: 'With a practitioner', statuses: ['in_consult'] },
  { title: 'Expected today', statuses: ['booked'] },
  { title: 'Finished', statuses: ['done', 'cancelled', 'no_show'] },
];

function TodaysQueue({ practice }: { practice: PracticeMembership }) {
  const orgId = practice.id;
  const queryClient = useQueryClient();
  const { branches, open, branchId, setBranchId } = useBranchChoice(orgId);
  const staff = useScheduleStaff(orgId);
  const rooms = useRooms(orgId);
  const [message, setMessage] = useState<string | null>(null);
  const queue = useQuery({
    queryKey: ['queue', orgId, branchId],
    queryFn: () => api<Queue>(`/api/practices/${orgId}/queue?branchId=${branchId}`),
    enabled: !!branchId,
    refetchInterval: QUEUE_REFRESH_MS,
  });
  const refresh = async (text: string) => {
    setMessage(text);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['queue', orgId] }),
      queryClient.invalidateQueries({ queryKey: ['appointments', orgId] }),
    ]);
  };

  if (branches.isPending || staff.isPending || rooms.isPending) return <p>Loading…</p>;
  if (branches.isError) return <ErrorMessage error={branches.error} />;
  if (staff.isError) return <ErrorMessage error={staff.error} />;
  if (rooms.isError) return <ErrorMessage error={rooms.error} />;
  const branchRooms = rooms.data.filter((r) => r.branchId === branchId);

  return (
    <main>
      <h1>Today's queue</h1>
      <BranchPicker open={open} branchId={branchId} onChange={(id) => { setBranchId(id); setMessage(null); }} />
      {message && <p className="card" role="status">{message}</p>}
      {can(practice.roles, 'schedule') && branchId && (
        <WalkInForm orgId={orgId} branchId={branchId} staff={staff.data} rooms={branchRooms} onDone={refresh} />
      )}
      {queue.isPending ? <p>Loading…</p> : queue.isError ? <ErrorMessage error={queue.error} /> : (
        <>
          <p className="muted">{dayHeading(queue.data.day)}. This list refreshes itself every 15 seconds.</p>
          {GROUPS.map((g) => {
            const list = queue.data.appointments.filter((a) => g.statuses.includes(a.status));
            return (
              <section key={g.title} className="card" aria-label={g.title}>
                <h2>{g.title} ({list.length})</h2>
                {list.length === 0 ? <p className="muted">Nobody.</p> : (
                  <ul className="appointments">
                    {list.map((a) => (
                      <li key={a.id}>
                        <AppointmentLine a={a} staff={staff.data} rooms={rooms.data} />
                        <AppointmentActions orgId={orgId} a={a} roles={practice.roles} today={queue.data.day} onDone={refresh} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </>
      )}
    </main>
  );
}

const WALK_IN_KINDS: Exclude<AppointmentKind, 'video'>[] = ['in_clinic', 'new_patient', 'therapy'];

function WalkInForm({ orgId, branchId, staff, rooms, onDone }: {
  orgId: string; branchId: string; staff: ScheduleStaff[]; rooms: Room[]; onDone: (text: string) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<Exclude<AppointmentKind, 'video'>>('in_clinic');
  const [staffId, setStaffId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const openRooms = rooms.filter((r) => r.status === 'active');

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (kind === 'therapy' && !roomId) throw new Error('Choose a therapy room.');
      const patient = await patientByCode(orgId, code);
      const body: NewWalkIn = {
        branchId, patientId: patient.id, kind,
        ...(staffId ? { staffId } : {}),
        ...(kind === 'therapy' ? { roomId } : {}),
      };
      const a = await api<Appointment>(`/api/practices/${orgId}/walk-ins`, { method: 'POST', body });
      setCode('');
      await onDone(`Added ${patient.code} as a walk-in. Queue number ${a.queueNumber}.`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={add} aria-label="Add a walk-in">
      <h2>Add a walk-in</h2>
      <div className="actions">
        <label className="field">
          <span>Walk-in patient code</span>
          <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="For example P001" autoComplete="off" />
        </label>
        <label className="field">
          <span>Walk-in type</span>
          <select value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setStaffId(''); setRoomId(''); }}>
            {WALK_IN_KINDS.map((k) => <option key={k} value={k}>{APPOINTMENT_KIND_LABELS[k]}</option>)}
          </select>
        </label>
        <label className="field">
          <span>To see</span>
          <select value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Anyone free</option>
            {bookable(staff, kind).map((s) => <option key={s.userId} value={s.userId}>{s.displayName ?? 'Unnamed'}</option>)}
          </select>
        </label>
        {kind === 'therapy' && (
          <label className="field">
            <span>Walk-in room</span>
            <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">Choose…</option>
              {openRooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <p className="muted">A walk-in joins the queue at once and takes the next number.</p>
      <button type="submit" className="primary" disabled={busy || !code.trim()}>Add walk-in</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}
