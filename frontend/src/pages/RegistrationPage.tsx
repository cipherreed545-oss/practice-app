// Practitioner registration with a council or board. A practitioner can verify visits only while
// their registration has been checked and has not expired. They enter or renew their own here; an
// admin sees and enters everyone's. Nobody in the practice marks one checked: the platform owner
// checks it against the council's records. Changing any detail needs a new check.
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { can, rolesFor, type MemberList, type Registration, type RegistrationList, type RegistrationStatus } from '@practice/shared';
import { api } from '../api.ts';
import { useMe } from '../session.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';

export const STATUS_TEXT: Record<RegistrationStatus | 'none', string> = {
  checked: 'Checked. You can verify visits.',
  not_checked: 'Waiting to be checked. Until then, visits cannot be verified.',
  expired: 'Expired. Enter the renewed details to verify visits again.',
  none: 'Not entered yet.',
};
const SHORT_STATUS: Record<RegistrationStatus | 'none', string> = {
  checked: 'Checked', not_checked: 'Waiting to be checked', expired: 'Expired', none: 'Not entered',
};

export function RegistrationPage() {
  const { practice, loading } = useCurrentPractice();
  const me = useMe();
  if (loading || me.isPending) return <p>Loading…</p>;
  if (!practice || !me.data) return <NotFound />;
  const own = can(practice.roles, 'verify');
  const admin = can(practice.roles, 'admin');
  if (!own && !admin) {
    return <main className="narrow"><h1>Registration</h1><p>Registrations are for practitioners and admins.</p></main>;
  }
  return <Registrations orgId={practice.id} userId={me.data.userId} own={own} admin={admin} />;
}

function Registrations({ orgId, userId, own, admin }: { orgId: string; userId: string; own: boolean; admin: boolean }) {
  const list = useQuery({
    queryKey: ['registrations', orgId],
    queryFn: () => api<RegistrationList>(`/api/practices/${orgId}/registrations`),
    select: (r) => r.registrations,
  });
  const members = useQuery({
    queryKey: ['members', orgId],
    queryFn: () => api<MemberList>(`/api/practices/${orgId}/members`),
    enabled: admin,
  });
  if (list.isPending || (admin && members.isPending)) return <p>Loading…</p>;
  if (list.isError) return <ErrorMessage error={list.error} />;
  if (admin && members.isError) return <ErrorMessage error={members.error} />;
  const byUser = new Map(list.data.map((r) => [r.userId, r]));
  const verifiers = rolesFor('verify');
  const others = (members.data?.members ?? [])
    .filter((m) => m.userId !== userId && m.status === 'active' && m.roles.some((r) => verifiers.includes(r)));

  return (
    <main>
      <h1>Registration</h1>
      <p className="muted">
        A practitioner can verify visits only while their registration with their council or board has been checked and is current.
        We check each registration against the council's records. Changing any detail means it is checked again.
      </p>
      {own && (
        <section className="card" aria-label="Your registration">
          <h2>Your registration</h2>
          <RegistrationForm orgId={orgId} userId={userId} current={byUser.get(userId)} own />
        </section>
      )}
      {admin && (
        <section className="card" aria-label="Practitioners in this practice">
          <h2>Practitioners in this practice</h2>
          {others.length === 0 && <p className="muted">No other practitioners yet.</p>}
          <ul className="medicines">
            {others.map((m) => (
              <li key={m.userId}>
                <h3>{m.displayName ?? m.email ?? 'Unnamed person'}</h3>
                <RegistrationForm orgId={orgId} userId={m.userId} current={byUser.get(m.userId)} own={false} name={m.displayName ?? m.email ?? 'this person'} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function RegistrationForm({ orgId, userId, current, own, name }: { orgId: string; userId: string; current: Registration | undefined; own: boolean; name?: string }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(!current && own);
  const [council, setCouncil] = useState(current?.council ?? '');
  const [number, setNumber] = useState(current?.registrationNumber ?? '');
  const [validUntil, setValidUntil] = useState(current?.validUntil ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [message, setMessage] = useState<string | null>(null);
  const status: RegistrationStatus | 'none' = current?.status ?? 'none';

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await api<Registration>(`/api/practices/${orgId}/registrations/${userId}`, {
        method: 'PUT', body: { council: council.trim(), registrationNumber: number.trim(), validUntil },
      });
      setEditing(false);
      setMessage(saved.status === 'checked' ? 'Saved.' : 'Saved. It will be checked before visits can be verified.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['registrations', orgId] }),
        queryClient.invalidateQueries({ queryKey: ['me'] }),
      ]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p role="status">{own ? STATUS_TEXT[status] : SHORT_STATUS[status]}</p>
      {current && !editing && (
        <p className="muted">
          {current.council}, number {current.registrationNumber}, valid until {formatDate(current.validUntil)}.
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {editing ? (
        <form onSubmit={save} aria-label={name ? `Registration of ${name}` : 'Registration details'}>
          <label className="field">
            <span>Council or board</span>
            <input required maxLength={200} value={council} onChange={(e) => setCouncil(e.target.value)} placeholder="For example the state board of Ayurveda" />
          </label>
          <label className="field">
            <span>Registration number</span>
            <input required maxLength={50} value={number} onChange={(e) => setNumber(e.target.value)} />
          </label>
          <label className="field">
            <span>Valid until</span>
            <input required type="date" min="2000-01-01" max="2100-12-31" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          </label>
          <div className="actions">
            <button type="submit" className="primary" disabled={busy || !council.trim() || !number.trim() || !validUntil}>Save registration</button>
            {current && <button type="button" onClick={() => setEditing(false)}>Cancel</button>}
          </div>
          {current?.status === 'checked' && <p className="muted">Changing any detail means it is checked again before visits can be verified.</p>}
          {error !== null && <ErrorMessage error={error} />}
        </form>
      ) : (
        <button type="button" onClick={() => { setEditing(true); setMessage(null); }}>
          {current ? (name ? `Change registration of ${name}` : 'Change or renew') : (name ? `Enter registration of ${name}` : 'Enter registration')}
        </button>
      )}
    </div>
  );
}
