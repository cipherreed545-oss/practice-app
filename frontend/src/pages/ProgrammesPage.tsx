// Panchakarma programmes (clinic suite step 7). Three screens:
// - Programmes: the day's sessions (a therapist sees their own), the active programmes, and for
//   practitioners and admins a form to plan a programme for a patient from a template.
// - One programme: its balance, the procedure consent, booking every session with a therapist and a
//   room at once, each day's sessions with cancel and rebook, notes, and stopping the programme.
// - Programme templates: the day-by-day plans the practice uses; admins and practitioners add and retire them.
// Patients appear by their code only. Times are India time.
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  can, PHASE_LABELS, PROCEDURE_CONSENT_FORMS, PROGRAMME_PHASES,
  type NewTemplateItem, type ProgrammeDetail, type ProgrammePhase, type ProgrammeSession, type ProgrammeSummary,
  type ProgrammeTemplate, type Role, type ScheduleStaff, type SessionListItem,
} from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, formatDate, formatDateTime, useCurrentPractice } from '../ui.tsx';
import { useMe, useNames } from '../session.ts';
import { atIndia, dayHeading, indiaTime, indiaToday, patientByCode, useRooms, useScheduleStaff, staffName } from '../schedule.ts';
import { BranchPicker, useBranchChoice } from './AppointmentsPage.tsx';
import { useMedicines } from './MedicinesPage.tsx';

const NOT_SHOWN = 'Programmes are shown to admins, practitioners and therapists only.';

function useTemplates(orgId: string) {
  return useQuery({
    queryKey: ['programme-templates', orgId],
    queryFn: () => api<{ templates: ProgrammeTemplate[] }>(`/api/practices/${orgId}/programme-templates`),
    select: (r) => r.templates,
  });
}

function sessionWord(n: number): string {
  return `${n} ${n === 1 ? 'session' : 'sessions'}`;
}

function balanceText(p: ProgrammeSummary): string {
  const b = p.balance;
  return `${b.done} of ${sessionWord(b.included)} given, ${b.remaining} to go (${b.booked} booked)` +
    (b.cancelled ? `, ${b.cancelled} cancelled` : '');
}

function therapists(staff: ScheduleStaff[] | undefined): ScheduleStaff[] {
  return (staff ?? []).filter((s) => s.roles.some((r) => r === 'therapist' || r === 'practitioner' || r === 'visiting_practitioner'));
}

// ---- Programmes ---------------------------------------------------------------------------------------

export function ProgrammesPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'seeProgrammes')) return <main className="narrow"><h1>Panchakarma</h1><p>{NOT_SHOWN}</p></main>;
  return <Programmes orgId={practice.id} roles={practice.roles} />;
}

function Programmes({ orgId, roles }: { orgId: string; roles: readonly Role[] }) {
  const planner = can(roles, 'planProgrammes');
  const list = useQuery({
    queryKey: ['programmes', orgId],
    queryFn: () => api<{ programmes: ProgrammeSummary[] }>(`/api/practices/${orgId}/programmes`),
    select: (r) => r.programmes,
  });
  return (
    <main>
      <h1>Panchakarma</h1>
      <p className="muted">
        <Link to={`/practices/${orgId}/programme-templates`}>Programme templates</Link>
      </p>
      <TodaysSessions orgId={orgId} roles={roles} />
      {planner && <PlanForm orgId={orgId} />}
      <section className="card" aria-label="Active programmes">
        <h2>Active programmes</h2>
        {list.isPending ? <p>Loading…</p> : list.isError ? <ErrorMessage error={list.error} /> : list.data.length === 0
          ? <p className="muted">No active programmes.</p>
          : (
            <ul>
              {list.data.map((p) => (
                <li key={p.id}>
                  <Link to={`/practices/${orgId}/programmes/${p.id}`}>{p.patientCode}: {p.name}</Link>
                  {' · '}{formatDate(p.startDate)} to {formatDate(p.endDate)} · {balanceText(p)}
                  {!p.consentGiven && <strong> · Consent not recorded</strong>}
                </li>
              ))}
            </ul>
          )}
      </section>
    </main>
  );
}

function TodaysSessions({ orgId, roles }: { orgId: string; roles: readonly Role[] }) {
  const queryClient = useQueryClient();
  const me = useMe();
  const rooms = useRooms(orgId);
  const today = indiaToday();
  // A therapist sees their own sessions; practitioners and admins see everyone's.
  const onlyMine = !can(roles, 'planProgrammes');
  const myId = me.data?.userId;
  const sessions = useQuery({
    queryKey: ['programme-sessions', orgId, today, onlyMine ? myId : null],
    queryFn: () => api<{ sessions: SessionListItem[] }>(`/api/practices/${orgId}/programme-sessions?${new URLSearchParams({
      from: today, to: today, ...(onlyMine && myId ? { staffId: myId } : {}),
    })}`),
    enabled: !onlyMine || !!myId,
    select: (r) => r.sessions,
  });
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  async function act(s: SessionListItem, step: 'start' | 'finish') {
    setError(null);
    setMessage(null);
    try {
      await api(`/api/practices/${orgId}/appointments/${s.appointmentId}/${step}`, { method: 'POST' });
      setMessage(step === 'start' ? `Started ${s.therapy} for ${s.patientCode}.` : `Finished ${s.therapy} for ${s.patientCode}.`);
      await queryClient.invalidateQueries({ queryKey: ['programme-sessions', orgId] });
      await queryClient.invalidateQueries({ queryKey: ['programmes', orgId] });
    } catch (err) {
      setError(err);
    }
  }
  const roomName = (id: string | null) => rooms.data?.find((r) => r.id === id)?.name ?? 'no room';
  return (
    <section className="card" aria-label="Today's sessions">
      <h2>{onlyMine ? 'Your sessions today' : "Today's sessions"}</h2>
      {message && <p role="status">{message}</p>}
      {error !== null && <ErrorMessage error={error} />}
      {sessions.isPending ? <p>Loading…</p> : sessions.isError ? <ErrorMessage error={sessions.error} /> : sessions.data.length === 0
        ? <p className="muted">No sessions today.</p>
        : (
          <ul>
            {sessions.data.map((s) => {
              const mine = s.staffId === myId;
              const runs = mine || can(roles, 'startConsult');
              return (
                <li key={s.sessionId}>
                  {indiaTime(s.startsAt)} · {s.patientCode} · {s.therapy} ({s.minutes} min) · day {s.dayNo} of {s.days} · {roomName(s.roomId)}
                  {' · '}<Link to={`/practices/${orgId}/programmes/${s.programmeId}`}>Programme</Link>
                  {!s.consentGiven && <strong> · Consent not recorded</strong>}
                  {s.appointmentStatus === 'booked' && <span className="muted"> · Not checked in yet</span>}
                  {runs && s.appointmentStatus === 'checked_in' && (
                    <> {' '}<button type="button" disabled={!s.consentGiven} aria-label={`Start ${s.therapy} for ${s.patientCode}`}
                      onClick={() => act(s, 'start')}>Start</button></>
                  )}
                  {runs && s.appointmentStatus === 'in_consult' && (
                    <> {' '}<button type="button" aria-label={`Finish ${s.therapy} for ${s.patientCode}`}
                      onClick={() => act(s, 'finish')}>Finish</button></>
                  )}
                  {s.appointmentStatus === 'done' && <span className="muted"> · Done</span>}
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
}

function PlanForm({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const templates = useTemplates(orgId);
  const { open, branchId, setBranchId } = useBranchChoice(orgId);
  const [code, setCode] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [planned, setPlanned] = useState<ProgrammeDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const active = templates.data?.filter((t) => t.status === 'active') ?? [];
  const chosen = templateId || active[0]?.id || '';

  async function plan(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const patient = await patientByCode(orgId, code);
      const p = await api<ProgrammeDetail>(`/api/practices/${orgId}/programmes`, {
        method: 'POST', body: { branchId, patientId: patient.id, templateId: chosen, startDate },
      });
      setPlanned(p);
      setCode('');
      await queryClient.invalidateQueries({ queryKey: ['programmes', orgId] });
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="card" onSubmit={plan} aria-label="Plan a programme">
      <h2>Plan a programme</h2>
      {planned && (
        <p role="status">
          Planned {planned.name} for {planned.patientCode}, {formatDate(planned.startDate)} to {formatDate(planned.endDate)}.{' '}
          <Link to={`/practices/${orgId}/programmes/${planned.id}`}>Book its sessions and record consent</Link>.
        </p>
      )}
      {templates.isError && <ErrorMessage error={templates.error} />}
      {templates.isSuccess && active.length === 0 ? (
        <p className="muted">Add a programme template first.</p>
      ) : (
        <>
          <div className="actions">
            <BranchPicker open={open} branchId={branchId} onChange={setBranchId} />
            <label className="field">
              <span>Patient code</span>
              <input required value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <label className="field">
              <span>Template</span>
              <select value={chosen} onChange={(e) => setTemplateId(e.target.value)}>
                {active.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.days} days)</option>)}
              </select>
            </label>
            <label className="field">
              <span>First day</span>
              <input type="date" required min={indiaToday()} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </label>
          </div>
          <button type="submit" className="primary" disabled={!code.trim() || !chosen || !startDate || !branchId}>Plan programme</button>
        </>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

// ---- One programme -------------------------------------------------------------------------------------

export function ProgrammePage() {
  const { practice, loading } = useCurrentPractice();
  const { programmeId } = useParams();
  if (loading) return <p>Loading…</p>;
  if (!practice || !programmeId) return <NotFound />;
  if (!can(practice.roles, 'seeProgrammes')) return <main className="narrow"><h1>Panchakarma</h1><p>{NOT_SHOWN}</p></main>;
  return <Programme orgId={practice.id} roles={practice.roles} programmeId={programmeId} />;
}

function Programme({ orgId, roles, programmeId }: { orgId: string; roles: readonly Role[]; programmeId: string }) {
  const queryClient = useQueryClient();
  const planner = can(roles, 'planProgrammes');
  const key = ['programme', orgId, programmeId];
  const detail = useQuery({
    queryKey: key,
    queryFn: () => api<ProgrammeDetail>(`/api/practices/${orgId}/programmes/${programmeId}`),
  });
  const staff = useScheduleStaff(orgId);
  const rooms = useRooms(orgId);
  const names = useNames(orgId);
  const [message, setMessage] = useState<string | null>(null);

  if (detail.isPending) return <p>Loading…</p>;
  if (detail.isError) return <ErrorMessage error={detail.error} />;
  const p = detail.data;
  const active = p.status === 'active';
  /** Every change answers with the whole programme: show it and say what happened. */
  const changed = async (next: ProgrammeDetail, text: string) => {
    queryClient.setQueryData(key, next);
    setMessage(text);
    await queryClient.invalidateQueries({ queryKey: ['programmes', orgId] });
    await queryClient.invalidateQueries({ queryKey: ['programme-sessions', orgId] });
  };
  const roomName = (id: string | null) => rooms.data?.find((r) => r.id === id)?.name ?? 'no room';
  const days = [...new Set(p.sessions.map((s) => s.dayNo))];

  return (
    <main>
      <p><Link to={`/practices/${orgId}/programmes`}>All programmes</Link></p>
      <h1>{p.patientCode}: {p.name}</h1>
      <p>
        {formatDate(p.startDate)} to {formatDate(p.endDate)} · {p.days} days · {balanceText(p)}
        {p.status === 'completed' && ' · Completed'}
        {p.status === 'stopped' && ` · Stopped: ${p.stopReason ?? ''}`}
      </p>
      <p className="muted">The package balance is counted in sessions. Charging for the package comes with billing.</p>
      {message && <p className="card" role="status">{message}</p>}

      <ConsentSection orgId={orgId} p={p} planner={planner} names={names} onChanged={changed} />
      {planner && active && p.balance.remaining > p.balance.booked && (
        <BookAllForm orgId={orgId} p={p} staff={staff.data} rooms={rooms.data ?? []} onChanged={changed} />
      )}

      <section className="card" aria-label="Sessions">
        <h2>Sessions</h2>
        {days.map((d) => {
          const list = p.sessions.filter((s) => s.dayNo === d);
          return (
            <div key={d} aria-label={`Day ${d}`} role="group">
              <h3>Day {d} · {dayHeading(list[0]!.date)} · {PHASE_LABELS[list[0]!.phase]}</h3>
              <ul>
                {list.map((s) => (
                  <SessionRow key={s.id} orgId={orgId} programmeId={p.id} s={s} planner={planner && active} staff={staff.data} rooms={rooms.data ?? []}
                    roomName={roomName} notes={p.notes.filter((n) => n.sessionId === s.id)} names={names} onChanged={changed} />
                ))}
              </ul>
            </div>
          );
        })}
      </section>

      {planner && active && <StopForm orgId={orgId} p={p} onChanged={changed} />}
    </main>
  );
}

type Changed = (next: ProgrammeDetail, text: string) => Promise<void>;

function ConsentSection({ orgId, p, planner, names, onChanged }: {
  orgId: string; p: ProgrammeDetail; planner: boolean; names: (id: string | null) => string; onChanged: Changed;
}) {
  const current = PROCEDURE_CONSENT_FORMS.filter((f) => f.current);
  const [givenBy, setGivenBy] = useState<'patient' | 'guardian'>('patient');
  const [version, setVersion] = useState<string>(current[0]?.version ?? '');
  const [error, setError] = useState<unknown>(null);
  async function record(status: 'given' | 'withdrawn') {
    setError(null);
    try {
      const next = await api<ProgrammeDetail>(`/api/practices/${orgId}/programmes/${p.id}/consents`, {
        method: 'POST', body: { status, givenBy, noticeVersion: version },
      });
      await onChanged(next, status === 'given' ? 'Consent recorded. Sessions can start.' : 'Consent withdrawn. No further session can start.');
    } catch (err) {
      setError(err);
    }
  }
  const label = (v: string) => PROCEDURE_CONSENT_FORMS.find((f) => f.version === v)?.label ?? v;
  return (
    <section className="card" aria-label="Procedure consent">
      <h2>Procedure consent</h2>
      <p>{p.consentGiven ? 'Consent is recorded.' : 'No session can start until the patient\'s consent to this programme is recorded.'}</p>
      {p.consents.length > 0 && (
        <ul>
          {p.consents.map((c, i) => (
            <li key={i}>
              {c.status === 'given' ? 'Given' : 'Withdrawn'} by the {c.givenBy} · {label(c.noticeVersion)} · recorded by {names(c.recordedBy)},{' '}
              {formatDateTime(c.recordedAt)}
            </li>
          ))}
        </ul>
      )}
      {planner && p.status === 'active' && (
        <div className="actions">
          <label className="field">
            <span>Given by</span>
            <select value={givenBy} onChange={(e) => setGivenBy(e.target.value as 'patient' | 'guardian')}>
              <option value="patient">The patient</option>
              <option value="guardian">A guardian</option>
            </select>
          </label>
          <label className="field">
            <span>Consent form</span>
            <select value={version} onChange={(e) => setVersion(e.target.value)}>
              {current.map((f) => <option key={f.version} value={f.version}>{f.label}</option>)}
            </select>
          </label>
          {!p.consentGiven
            ? <button type="button" className="primary" disabled={!version} onClick={() => record('given')}>Record consent</button>
            : <button type="button" onClick={() => record('withdrawn')}>Record withdrawal</button>}
        </div>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </section>
  );
}

function StaffAndRoom({ staff, rooms, therapistId, roomId, setTherapistId, setRoomId }: {
  staff: ScheduleStaff[] | undefined; rooms: { id: string; name: string; status: string }[];
  therapistId: string; roomId: string; setTherapistId: (v: string) => void; setRoomId: (v: string) => void;
}) {
  return (
    <>
      <label className="field">
        <span>Therapist</span>
        <select required value={therapistId} onChange={(e) => setTherapistId(e.target.value)}>
          <option value="">Choose…</option>
          {therapists(staff).map((s) => <option key={s.userId} value={s.userId}>{s.displayName ?? 'Unnamed'}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Room</span>
        <select required value={roomId} onChange={(e) => setRoomId(e.target.value)}>
          <option value="">Choose…</option>
          {rooms.filter((r) => r.status === 'active').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
    </>
  );
}

function BookAllForm({ orgId, p, staff, rooms, onChanged }: {
  orgId: string; p: ProgrammeDetail; staff: ScheduleStaff[] | undefined; rooms: { id: string; name: string; status: string; branchId: string }[];
  onChanged: Changed;
}) {
  const [therapistId, setTherapistId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [firstStart, setFirstStart] = useState('08:00');
  const [error, setError] = useState<unknown>(null);
  async function book(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const next = await api<ProgrammeDetail>(`/api/practices/${orgId}/programmes/${p.id}/book`, {
        method: 'POST', body: { therapistId, roomId, firstStart },
      });
      const n = next.balance.booked - p.balance.booked;
      await onChanged(next, `Booked ${sessionWord(n)} with ${staffName(staff, therapistId)} in ${rooms.find((r) => r.id === roomId)?.name ?? 'the room'}.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="card" onSubmit={book} aria-label="Book the sessions">
      <h2>Book the sessions</h2>
      <p className="muted">
        Books every session not booked yet with one therapist and one room, each day's therapies one after another from the start
        time. If any session clashes, nothing is booked and the clashing days are listed.
      </p>
      <div className="actions">
        <StaffAndRoom staff={staff} rooms={rooms.filter((r) => r.branchId === p.branchId)} therapistId={therapistId} roomId={roomId}
          setTherapistId={setTherapistId} setRoomId={setRoomId} />
        <label className="field">
          <span>Daily start time</span>
          <input type="time" required value={firstStart} onChange={(e) => setFirstStart(e.target.value)} />
        </label>
      </div>
      <button type="submit" className="primary" disabled={!therapistId || !roomId || !firstStart}>Book sessions</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

function SessionRow({ orgId, programmeId, s, planner, staff, rooms, roomName, notes, names, onChanged }: {
  orgId: string; programmeId: string; s: ProgrammeSession; planner: boolean; staff: ScheduleStaff[] | undefined;
  rooms: { id: string; name: string; status: string }[]; roomName: (id: string | null) => string;
  notes: ProgrammeDetail['notes']; names: (id: string | null) => string; onChanged: Changed;
}) {
  const me = useMe();
  const [mode, setMode] = useState<'none' | 'cancel' | 'rebook' | 'note'>('none');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [therapistId, setTherapistId] = useState(s.appointment?.staffId ?? '');
  const [roomId, setRoomId] = useState(s.appointment?.roomId ?? '');
  const [clock, setClock] = useState('08:00');
  const [error, setError] = useState<unknown>(null);
  const a = s.appointment;
  const live = a && !['cancelled', 'no_show'].includes(a.status) ? a : null;
  const started = live && (live.status === 'in_consult' || live.status === 'done');
  const canNote = started && (live.staffId === me.data?.userId || planner);
  const what = `${s.therapy}, day ${s.dayNo}`;

  async function post(path: string, body: object, text: string) {
    setError(null);
    try {
      const next = await api<ProgrammeDetail>(`/api/practices/${orgId}/programme-sessions/${s.id}/${path}`, { method: 'POST', body });
      setMode('none');
      setReason('');
      await onChanged(next, text);
    } catch (err) {
      setError(err);
    }
  }
  async function addNote(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/api/practices/${orgId}/programme-sessions/${s.id}/notes`, { method: 'POST', body: { note: note.trim() } });
      const next = await api<ProgrammeDetail>(`/api/practices/${orgId}/programmes/${programmeId}`);
      setNote('');
      setMode('none');
      await onChanged(next, `Note added to ${what}.`);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <li aria-label={what}>
      {s.therapy} ({s.minutes} min){s.oilMedicine && ` · ${s.oilMedicine}: ${s.oilQuantity}`}
      {s.oilUsed.length > 0 && ` (taken from stock: ${s.oilUsed.map((o) => `${o.used} ${o.unit} from batch ${o.batchNo}`).join(', ')})`}
      {' · '}
      {s.status === 'done' && 'Done'}
      {s.status === 'cancelled' && `Cancelled: ${s.cancelReason ?? ''}`}
      {s.status === 'planned' && (live
        ? `${indiaTime(live.startsAt)} with ${staffName(staff, live.staffId)} in ${roomName(live.roomId)}${live.status === 'in_consult' ? ' · In progress' : ''}`
        : 'Not booked')}
      {planner && s.status === 'planned' && !started && mode === 'none' && (
        <>
          {' '}<button type="button" aria-label={`Book ${what}`} onClick={() => setMode('rebook')}>{live ? 'Move' : 'Book'}</button>
          {' '}<button type="button" aria-label={`Cancel ${what}`} onClick={() => setMode('cancel')}>Cancel session</button>
        </>
      )}
      {canNote && mode === 'none' && (
        <> {' '}<button type="button" aria-label={`Add a note to ${what}`} onClick={() => setMode('note')}>Add note</button></>
      )}
      {notes.length > 0 && (
        <ul>{notes.map((n) => <li key={n.id}>{n.note} <span className="muted">({names(n.createdBy)}, {formatDateTime(n.createdAt)})</span></li>)}</ul>
      )}
      {mode === 'cancel' && (
        <form className="actions" aria-label={`Cancel ${what}`} onSubmit={(e) => { e.preventDefault(); void post('cancel', { reason: reason.trim() }, `Cancelled ${what}.`); }}>
          <label className="field"><span>Reason</span><input required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button type="submit" disabled={!reason.trim()}>Cancel session</button>
          <button type="button" onClick={() => setMode('none')}>Keep it</button>
        </form>
      )}
      {mode === 'rebook' && (
        live ? (
          <p className="muted">
            To move a booked session, cancel its appointment on the Appointments page first, then book it again here.{' '}
            <button type="button" onClick={() => setMode('none')}>Close</button>
          </p>
        ) : (
          <form className="actions" aria-label={`Book ${what}`}
            onSubmit={(e) => { e.preventDefault(); void post('book', { therapistId, roomId, startsAt: new Date(atIndia(s.date, clock)).toISOString() }, `Booked ${what} at ${clock}.`); }}>
            <StaffAndRoom staff={staff} rooms={rooms} therapistId={therapistId} roomId={roomId} setTherapistId={setTherapistId} setRoomId={setRoomId} />
            <label className="field"><span>Time</span><input type="time" required value={clock} onChange={(e) => setClock(e.target.value)} /></label>
            <button type="submit" disabled={!therapistId || !roomId}>Book</button>
            <button type="button" onClick={() => setMode('none')}>Close</button>
          </form>
        )
      )}
      {mode === 'note' && (
        <form className="actions" aria-label={`Note for ${what}`} onSubmit={addNote}>
          <label className="field"><span>Session note</span><textarea required maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button type="submit" disabled={!note.trim()}>Save note</button>
          <button type="button" onClick={() => setMode('none')}>Close</button>
        </form>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </li>
  );
}

function StopForm({ orgId, p, onChanged }: { orgId: string; p: ProgrammeDetail; onChanged: Changed }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  async function stop(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const next = await api<ProgrammeDetail>(`/api/practices/${orgId}/programmes/${p.id}/stop`, { method: 'POST', body: { reason: reason.trim() } });
      await onChanged(next, 'Programme stopped. Its booked sessions are cancelled.');
    } catch (err) {
      setError(err);
    }
  }
  if (!open) return <p><button type="button" onClick={() => setOpen(true)}>Stop this programme</button></p>;
  return (
    <form className="card" aria-label="Stop the programme" onSubmit={stop}>
      <p>Stopping cancels every session not given yet and frees their appointments.</p>
      <label className="field"><span>Reason</span><input required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="actions">
        <button type="submit" disabled={!reason.trim()}>Stop programme</button>
        <button type="button" onClick={() => setOpen(false)}>Keep going</button>
      </div>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

// ---- Templates ------------------------------------------------------------------------------------------

export function ProgrammeTemplatesPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'seeProgrammes')) return <main className="narrow"><h1>Programme templates</h1><p>{NOT_SHOWN}</p></main>;
  return <Templates orgId={practice.id} canManage={can(practice.roles, 'manageTemplates')} />;
}

interface Row { from: string; to: string; phase: ProgrammePhase; therapy: string; minutes: string; oilId: string; oilQuantity: string }
const emptyRow = (phase: ProgrammePhase = 'preparation'): Row => ({ from: '', to: '', phase, therapy: '', minutes: '30', oilId: '', oilQuantity: '' });

/** Turn "days 4 to 5: Abhyanga" rows into one item per day, in the order the rows were written. */
export function rowsToItems(rows: Row[]): NewTemplateItem[] {
  const items: NewTemplateItem[] = [];
  for (const r of rows) {
    const from = Number(r.from);
    const to = r.to ? Number(r.to) : from;
    for (let d = from; d <= to; d += 1) {
      items.push({
        dayNo: d, phase: r.phase, therapy: r.therapy.trim(), minutes: Number(r.minutes),
        oilMedicineId: r.oilId || null, oilQuantity: r.oilId ? Number(r.oilQuantity) : null,
      });
    }
  }
  return items.sort((a, b) => a.dayNo - b.dayNo);
}

function Templates({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const queryClient = useQueryClient();
  const templates = useTemplates(orgId);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['programme-templates', orgId] });
  async function setStatus(t: ProgrammeTemplate, status: 'active' | 'retired') {
    setError(null);
    try {
      await api(`/api/practices/${orgId}/programme-templates/${t.id}`, { method: 'PATCH', body: { status } });
      setMessage(status === 'retired' ? `Retired ${t.name}. Programmes already planned from it carry on.` : `Brought back ${t.name}.`);
      await refresh();
    } catch (err) {
      setError(err);
    }
  }
  return (
    <main>
      <p><Link to={`/practices/${orgId}/programmes`}>Panchakarma</Link></p>
      <h1>Programme templates</h1>
      <p className="muted">A template is never changed once added, so planned programmes keep their plan. To change one, add a new template and retire the old one.</p>
      {message && <p className="card" role="status">{message}</p>}
      {error !== null && <ErrorMessage error={error} />}
      {canManage && <TemplateForm orgId={orgId} onDone={async (text) => { setMessage(text); await refresh(); }} />}
      {templates.isPending ? <p>Loading…</p> : templates.isError ? <ErrorMessage error={templates.error} /> : templates.data.map((t) => (
        <section key={t.id} className="card" aria-label={t.name}>
          <h2>{t.name}{t.status === 'retired' && <span className="muted"> (retired)</span>}</h2>
          <p>{t.days} days · {sessionWord(t.items.length)}{t.description && ` · ${t.description}`}</p>
          <ul>
            {PROGRAMME_PHASES.map((phase) => {
              const items = t.items.filter((i) => i.phase === phase);
              if (items.length === 0) return null;
              const days = [...new Set(items.map((i) => i.dayNo))];
              return (
                <li key={phase}>
                  {PHASE_LABELS[phase]}, day {days[0]}{days.length > 1 && ` to ${days[days.length - 1]}`}:{' '}
                  {[...new Set(items.map((i) => i.therapy + (i.oilMedicine ? ` (${i.oilMedicine})` : '')))].join(', ')}
                </li>
              );
            })}
          </ul>
          {canManage && (t.status === 'active'
            ? <button type="button" aria-label={`Retire ${t.name}`} onClick={() => setStatus(t, 'retired')}>Retire</button>
            : <button type="button" aria-label={`Bring back ${t.name}`} onClick={() => setStatus(t, 'active')}>Bring back</button>)}
        </section>
      ))}
    </main>
  );
}

function TemplateForm({ orgId, onDone }: { orgId: string; onDone: (text: string) => Promise<void> }) {
  const medicines = useMedicines(orgId);
  const [name, setName] = useState('');
  const [days, setDays] = useState('15');
  const [description, setDescription] = useState('');
  const [rows, setRows] = useState<Row[]>([emptyRow()]);
  const [error, setError] = useState<unknown>(null);
  const update = (i: number, change: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const complete = rows.every((r) => r.from && r.therapy.trim() && r.minutes && (!r.oilId || r.oilQuantity));

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const t = await api<ProgrammeTemplate>(`/api/practices/${orgId}/programme-templates`, {
        method: 'POST', body: { name: name.trim(), days: Number(days), description: description.trim() || null, items: rowsToItems(rows) },
      });
      setName('');
      setDescription('');
      setRows([emptyRow()]);
      await onDone(`Added ${t.name}: ${t.days} days, ${sessionWord(t.items.length)}.`);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="card" onSubmit={add} aria-label="Add a template">
      <h2>Add a template</h2>
      <div className="actions">
        <label className="field"><span>Name</span><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Virechana 15 days" /></label>
        <label className="field"><span>Days</span><input type="number" required min={1} max={60} value={days} onChange={(e) => setDays(e.target.value)} /></label>
        <label className="field"><span>Description (optional)</span><input maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      </div>
      <p className="muted">One line per therapy. A line can cover several days, such as days 6 to 10. Two lines on the same day run one after the other, in the order written.</p>
      {rows.map((r, i) => (
        <fieldset key={i} className="actions" aria-label={`Therapy ${i + 1}`}>
          <label className="field"><span>From day</span><input type="number" required min={1} max={Number(days) || 60} value={r.from} onChange={(e) => update(i, { from: e.target.value })} /></label>
          <label className="field"><span>To day (optional)</span><input type="number" min={Number(r.from) || 1} max={Number(days) || 60} value={r.to} onChange={(e) => update(i, { to: e.target.value })} /></label>
          <label className="field">
            <span>Phase</span>
            <select value={r.phase} onChange={(e) => update(i, { phase: e.target.value as ProgrammePhase })}>
              {PROGRAMME_PHASES.map((ph) => <option key={ph} value={ph}>{PHASE_LABELS[ph]}</option>)}
            </select>
          </label>
          <label className="field"><span>Therapy</span><input required maxLength={100} value={r.therapy} onChange={(e) => update(i, { therapy: e.target.value })} /></label>
          <label className="field"><span>Minutes</span><input type="number" required min={5} max={240} value={r.minutes} onChange={(e) => update(i, { minutes: e.target.value })} /></label>
          <label className="field">
            <span>Oil (optional)</span>
            <select value={r.oilId} onChange={(e) => update(i, { oilId: e.target.value })}>
              <option value="">None</option>
              {(medicines.data ?? []).filter((m) => m.active).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          {r.oilId && (
            <label className="field"><span>Oil quantity</span><input type="number" required min={1} value={r.oilQuantity} onChange={(e) => update(i, { oilQuantity: e.target.value })} /></label>
          )}
          {rows.length > 1 && <button type="button" aria-label={`Remove therapy ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>}
        </fieldset>
      ))}
      <div className="actions">
        <button type="button" onClick={() => setRows([...rows, emptyRow(rows[rows.length - 1]?.phase)])}>Add another therapy</button>
        <button type="submit" className="primary" disabled={!name.trim() || !days || !complete}>Add template</button>
      </div>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}
