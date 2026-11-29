// The people of a practice: admins invite, change roles and names, and remove people.
// Removing keeps the record: the person loses access at once, and their name stays on history.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Member, MemberList, NewMember, Role } from '@practice/shared';
import { api } from '../api.ts';
import { ROLE_LABELS, useMe } from '../session.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';

const ROLES: Role[] = ['admin', 'practitioner', 'data_entry'];

export function PeoplePage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (practice.role !== 'admin') {
    return (
      <main className="narrow">
        <h1>People</h1>
        <p>Only admins can manage the people of a practice.</p>
      </main>
    );
  }
  return <People orgId={practice.id} />;
}

function People({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const me = useMe();
  const list = useQuery({ queryKey: ['members', orgId], queryFn: () => api<MemberList>(`/api/practices/${orgId}/members`) });
  const [message, setMessage] = useState<string | null>(null);
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['members', orgId] }),
    queryClient.invalidateQueries({ queryKey: ['staff', orgId] }),
  ]);

  if (list.isPending) return <p>Loading…</p>;
  if (list.isError) return <ErrorMessage error={list.error} />;
  const active = list.data.members.filter((m) => m.status === 'active');
  const removed = list.data.members.filter((m) => m.status === 'removed');

  return (
    <main>
      <h1>People</h1>
      {message && <p className="card" role="status">{message}</p>}
      <InviteForm orgId={orgId} onDone={async (m) => { await refresh(); setMessage(`Added ${m.displayName} as ${ROLE_LABELS[m.role].toLowerCase()}. They can now sign in.`); }} />
      <section className="card" aria-label="In this practice">
        <h2>In this practice</h2>
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th /></tr></thead>
          <tbody>
            {active.map((m) => (
              <MemberRow key={m.userId} orgId={orgId} member={m} isMe={m.userId === me.data?.userId}
                onDone={async (text) => { await refresh(); setMessage(text); }} />
            ))}
          </tbody>
        </table>
      </section>
      {removed.length > 0 && (
        <section className="card" aria-label="Removed">
          <h2>Removed</h2>
          <p className="muted">They cannot sign in to this practice. Their names stay on the records they entered or verified. To bring someone back, add them again with the same email.</p>
          <ul>
            {removed.map((m) => <li key={m.userId}>{m.displayName ?? m.email} ({m.email}) · removed on {formatDate(m.updatedAt)}</li>)}
          </ul>
        </section>
      )}
    </main>
  );
}

function InviteForm({ orgId, onDone }: { orgId: string; onDone: (m: Member) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('data_entry');
  const add = useMutation({
    mutationFn: (body: NewMember) => api<Member>(`/api/practices/${orgId}/members`, { method: 'POST', body }),
    onSuccess: async (m) => {
      setEmail('');
      setName('');
      await onDone(m);
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    add.mutate({ email: email.trim(), displayName: name.trim(), role });
  }
  return (
    <form className="card" onSubmit={submit} aria-label="Add a person">
      <h2>Add a person</h2>
      <div className="grid">
        <label className="field"><span>Email</span><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></label>
        <label className="field"><span>Name shown to colleagues</span><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Dr Kulkarni" /></label>
        <label className="field">
          <span>Role</span>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
        </label>
      </div>
      <p className="muted">In the live system they get an email with a temporary password. On this development computer they appear in the dummy-user sign-in list instead.</p>
      <button type="submit" className="primary" disabled={add.isPending}>Add person</button>
      {add.isError && <ErrorMessage error={add.error} />}
    </form>
  );
}

function MemberRow({ orgId, member: m, isMe, onDone }: { orgId: string; member: Member; isMe: boolean; onDone: (text: string) => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState(m.displayName ?? '');
  const [error, setError] = useState<unknown>(null);
  const label = m.displayName ?? m.email ?? 'this person';

  async function run(work: () => Promise<unknown>, text: string) {
    setError(null);
    try {
      await work();
      setConfirming(false);
      setEditingName(false);
      await onDone(text);
    } catch (e) {
      setError(e);
    }
  }
  const patch = (body: object) => api<Member>(`/api/practices/${orgId}/members/${m.userId}`, { method: 'PATCH', body });

  return (
    <tr>
      <td>
        {editingName ? (
          <span className="actions">
            <input aria-label={`New name for ${label}`} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
            <button type="button" onClick={() => run(() => patch({ displayName: name.trim() }), `Renamed to ${name.trim()}.`)}>Save name</button>
            <button type="button" onClick={() => setEditingName(false)}>Cancel</button>
          </span>
        ) : (
          <>{label}{isMe && <span className="muted"> (you)</span>} <button type="button" onClick={() => setEditingName(true)} aria-label={`Rename ${label}`}>Rename</button></>
        )}
        {error !== null && <ErrorMessage error={error} />}
      </td>
      <td>{m.email}</td>
      <td>
        <select aria-label={`Role of ${label}`} value={m.role}
          onChange={(e) => run(() => patch({ role: e.target.value }), `${label} is now ${ROLE_LABELS[e.target.value as Role].toLowerCase()}.`)}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
        </select>
      </td>
      <td>
        {confirming ? (
          <span className="actions">
            <span>Remove {label}? They lose access at once.</span>
            <button type="button" className="primary" onClick={() => run(() => api<Member>(`/api/practices/${orgId}/members/${m.userId}/remove`, { method: 'POST' }), `Removed ${label}.`)}>
              Yes, remove
            </button>
            <button type="button" onClick={() => setConfirming(false)}>Cancel</button>
          </span>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} aria-label={`Remove ${label}`}>Remove</button>
        )}
      </td>
    </tr>
  );
}
