// The people of a practice: admins invite, change roles and names, and remove people.
// Removing keeps the record: the person loses access at once, and their name stays on history.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLES, ROLE_LABELS, can, roleList, type Member, type MemberList, type NewMember, type Role } from '@practice/shared';
import { api } from '../api.ts';
import { useMe } from '../session.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';

/** What each role may do, in plain words, shown next to its tick box. */
const ROLE_HINTS: Record<Role, string> = {
  admin: 'people, access log, medicines list',
  practitioner: 'verifies visits, sees names',
  visiting_practitioner: 'verifies visits, sees names',
  data_entry: 'enters visits from paper, no names',
  front_desk: 'registers patients, sees names, no visits',
  therapist: 'patient codes only for now',
  pharmacist: 'patient codes only for now',
};

/** Roles in the fixed order, so a person's roles always read the same way. */
const ordered = (roles: Role[]) => ROLES.filter((r) => roles.includes(r));
const lowerList = (roles: Role[]) => roleList(roles).toLowerCase();

/** One tick box per role. Someone may hold several. */
function RolePicker({ label, value, onChange }: { label: string; value: Role[]; onChange: (roles: Role[]) => void }) {
  return (
    <fieldset className="field roles">
      <legend>{label}</legend>
      {ROLES.map((r) => (
        <label key={r} className="check">
          <input type="checkbox" checked={value.includes(r)}
            onChange={(e) => onChange(ordered(e.target.checked ? [...value, r] : value.filter((x) => x !== r)))} />
          {' '}{ROLE_LABELS[r]} <span className="muted">({ROLE_HINTS[r]})</span>
        </label>
      ))}
    </fieldset>
  );
}

export function PeoplePage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'admin')) {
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
      <InviteForm orgId={orgId} onDone={async (m) => { await refresh(); setMessage(`Added ${m.displayName} as ${lowerList(m.roles)}. They can now sign in.`); }} />
      <section className="card" aria-label="In this practice">
        <h2>In this practice</h2>
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th /></tr></thead>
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
  const [roles, setRoles] = useState<Role[]>(['data_entry']);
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
    add.mutate({ email: email.trim(), displayName: name.trim(), roles });
  }
  return (
    <form className="card" onSubmit={submit} aria-label="Add a person">
      <h2>Add a person</h2>
      <div className="grid">
        <label className="field"><span>Email</span><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></label>
        <label className="field"><span>Name shown to colleagues</span><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Dr Kulkarni" /></label>
      </div>
      <RolePicker label="Roles (tick one or more)" value={roles} onChange={setRoles} />
      <p className="muted">In the live system they get an email with a temporary password. On this development computer they appear in the dummy-user sign-in list instead.</p>
      <button type="submit" className="primary" disabled={add.isPending || roles.length === 0}>Add person</button>
      {add.isError && <ErrorMessage error={add.error} />}
    </form>
  );
}

function MemberRow({ orgId, member: m, isMe, onDone }: { orgId: string; member: Member; isMe: boolean; onDone: (text: string) => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState(m.displayName ?? '');
  const [editingRoles, setEditingRoles] = useState(false);
  const [roles, setRoles] = useState<Role[]>(m.roles);
  const [error, setError] = useState<unknown>(null);
  const label = m.displayName ?? m.email ?? 'this person';

  async function run(work: () => Promise<unknown>, text: string) {
    setError(null);
    try {
      await work();
      setConfirming(false);
      setEditingName(false);
      setEditingRoles(false);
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
        {editingRoles ? (
          <>
            <RolePicker label={`Roles of ${label}`} value={roles} onChange={setRoles} />
            <span className="actions">
              <button type="button" disabled={roles.length === 0}
                onClick={() => run(() => patch({ roles }), `${label} is now ${lowerList(roles)}.`)}>Save roles</button>
              <button type="button" onClick={() => { setRoles(m.roles); setEditingRoles(false); }}>Cancel</button>
            </span>
          </>
        ) : (
          <>{roleList(m.roles)} <button type="button" onClick={() => { setRoles(m.roles); setEditingRoles(true); }} aria-label={`Change roles of ${label}`}>Change</button></>
        )}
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
