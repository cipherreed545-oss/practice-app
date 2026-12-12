// Therapy rooms of each branch (clinic suite step 2). Everyone in the practice sees them on the
// calendar; admins add, rename, close and reopen them here. A room stays at its branch and is never
// deleted: a closed room keeps its old appointments.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { can, type Room } from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, useCurrentPractice } from '../ui.tsx';
import { useBranches } from './BranchesPage.tsx';
import { useRooms } from '../schedule.ts';

export function RoomsPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'admin')) {
    return <main className="narrow"><h1>Therapy rooms</h1><p>Only admins can change the therapy rooms.</p></main>;
  }
  return <Rooms orgId={practice.id} />;
}

function Rooms({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const branches = useBranches(orgId);
  const rooms = useRooms(orgId);
  const [name, setName] = useState('');
  const [branchId, setBranchId] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const done = async (text: string) => {
    setMessage(text);
    await queryClient.invalidateQueries({ queryKey: ['rooms', orgId] });
  };

  if (branches.isPending || rooms.isPending) return <p>Loading…</p>;
  if (branches.isError) return <ErrorMessage error={branches.error} />;
  if (rooms.isError) return <ErrorMessage error={rooms.error} />;
  const open = branches.data.filter((b) => b.status === 'active');
  const chosen = branchId || open[0]?.id || '';

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<Room>(`/api/practices/${orgId}/rooms`, { method: 'POST', body: { branchId: chosen, name: name.trim() } });
      setName('');
      await done(`Added ${r.name}.`);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <main>
      <h1>Therapy rooms</h1>
      <p className="muted">Therapy appointments are booked in a room, and a room cannot be booked twice at the same time.</p>
      {message && <p className="card" role="status">{message}</p>}
      <form className="card" onSubmit={add} aria-label="Add a room">
        <div className="actions">
          {open.length > 1 && (
            <label className="field">
              <span>Branch</span>
              <select value={chosen} onChange={(e) => setBranchId(e.target.value)}>
                {open.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          )}
          <label className="field">
            <span>New room name</span>
            <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Therapy room 1" />
          </label>
        </div>
        <button type="submit" className="primary" disabled={!name.trim() || !chosen}>Add room</button>
        {error !== null && <ErrorMessage error={error} />}
      </form>
      {branches.data.map((b) => {
        const list = rooms.data.filter((r) => r.branchId === b.id);
        if (list.length === 0 && b.status === 'closed') return null;
        return (
          <section key={b.id} className="card" aria-label={`Rooms at ${b.name}`}>
            <h2>{b.name}</h2>
            {list.length === 0 ? <p className="muted">No rooms yet.</p> : (
              <ul className="medicines">{list.map((r) => <RoomRow key={r.id} orgId={orgId} room={r} onDone={done} />)}</ul>
            )}
          </section>
        );
      })}
    </main>
  );
}

function RoomRow({ orgId, room: r, onDone }: { orgId: string; room: Room; onDone: (text: string) => Promise<void> }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(r.name);
  const [error, setError] = useState<unknown>(null);
  async function change(body: object, text: string) {
    setError(null);
    try {
      await api<Room>(`/api/practices/${orgId}/rooms/${r.id}`, { method: 'PATCH', body });
      setRenaming(false);
      await onDone(text);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <li>
      {renaming ? (
        <span className="actions">
          <input aria-label={`New name for ${r.name}`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="button" disabled={!name.trim()} onClick={() => change({ name: name.trim() }, `Renamed to ${name.trim()}.`)}>Save name</button>
          <button type="button" onClick={() => { setName(r.name); setRenaming(false); }}>Cancel</button>
        </span>
      ) : (
        <>
          {r.name}{r.status === 'closed' && <span className="muted"> (closed)</span>}{' '}
          <button type="button" aria-label={`Rename ${r.name}`} onClick={() => setRenaming(true)}>Rename</button>{' '}
          {r.status === 'active'
            ? <button type="button" aria-label={`Close ${r.name}`} onClick={() => change({ status: 'closed' }, `Closed ${r.name}. Its old appointments keep it.`)}>Close</button>
            : <button type="button" aria-label={`Reopen ${r.name}`} onClick={() => change({ status: 'active' }, `Reopened ${r.name}.`)}>Reopen</button>}
        </>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </li>
  );
}
