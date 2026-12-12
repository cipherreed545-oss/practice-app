// The practice's medicine list. Everyone can see it; admins and practitioners change it.
// Medicines are retired, never deleted, so old records keep making sense.
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { can, type Medicine, type MedicineList, type MedicinesAdded } from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, useCurrentPractice } from '../ui.tsx';

export function useMedicines(orgId: string | undefined, includeRetired = false) {
  return useQuery({
    queryKey: ['formulary', orgId, includeRetired],
    queryFn: () => api<MedicineList>(`/api/practices/${orgId}/formulary${includeRetired ? '?includeRetired=true' : ''}`),
    enabled: !!orgId,
    select: (r) => r.medicines,
  });
}

export function MedicinesPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  return <Medicines orgId={practice.id} canManage={can(practice.roles, 'manageMedicines')} />;
}

function Medicines({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const queryClient = useQueryClient();
  const list = useMedicines(orgId, true);
  const [paste, setPaste] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['formulary', orgId] });

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<MedicinesAdded>(`/api/practices/${orgId}/formulary`, { method: 'POST', body: { names: paste.split('\n') } });
      setPaste('');
      setMessage(`Added ${r.added.length} ${r.added.length === 1 ? 'medicine' : 'medicines'}.` +
        (r.skipped.length ? ` Already on the list: ${r.skipped.join(', ')}.` : ''));
      await refresh();
    } catch (err) {
      setError(err);
    }
  }

  if (list.isPending) return <p>Loading…</p>;
  if (list.isError) return <ErrorMessage error={list.error} />;
  const active = list.data.filter((m) => m.active);
  const retired = list.data.filter((m) => !m.active);

  return (
    <main>
      <h1>Medicines</h1>
      <p className="muted">The visit form suggests these names. Names not on the list can still be typed, for old records.</p>
      {message && <p className="card" role="status">{message}</p>}
      {canManage && (
        <form className="card" onSubmit={add} aria-label="Add medicines">
          <label className="field wide">
            <span>Add medicines, one per line (you can paste a whole list)</span>
            <textarea rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'For example\nTriphala churna\nArogyavardhini vati'} />
          </label>
          <button type="submit" className="primary" disabled={!paste.trim()}>Add to the list</button>
          {error !== null && <ErrorMessage error={error} />}
        </form>
      )}
      <section className="card" aria-label="On the list">
        <h2>On the list ({active.length})</h2>
        {active.length === 0 ? <p>No medicines yet.</p> : (
          <ul className="medicines">{active.map((m) => <MedicineRow key={m.name} orgId={orgId} medicine={m} canManage={canManage} onDone={refresh} />)}</ul>
        )}
      </section>
      {retired.length > 0 && (
        <section className="card" aria-label="Retired">
          <h2>Retired ({retired.length})</h2>
          <p className="muted">Not suggested any more. Old records that use them are unchanged.</p>
          <ul className="medicines">{retired.map((m) => <MedicineRow key={m.name} orgId={orgId} medicine={m} canManage={canManage} onDone={refresh} />)}</ul>
        </section>
      )}
    </main>
  );
}

function MedicineRow({ orgId, medicine: m, canManage, onDone }: { orgId: string; medicine: Medicine; canManage: boolean; onDone: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(m.name);
  const [error, setError] = useState<unknown>(null);
  async function patch(body: object) {
    setError(null);
    try {
      await api<Medicine>(`/api/practices/${orgId}/formulary`, { method: 'PATCH', body: { name: m.name, ...body } });
      setEditing(false);
      await onDone();
    } catch (e) {
      setError(e);
    }
  }
  return (
    <li>
      {editing ? (
        <span className="actions">
          <input aria-label={`New name for ${m.name}`} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          <button type="button" onClick={() => patch({ newName: name })}>Save name</button>
          <button type="button" onClick={() => setEditing(false)}>Cancel</button>
        </span>
      ) : (
        <span className="actions">
          <span>{m.name}</span>
          {canManage && <button type="button" onClick={() => setEditing(true)} aria-label={`Rename ${m.name}`}>Rename</button>}
          {canManage && (m.active
            ? <button type="button" onClick={() => patch({ active: false })} aria-label={`Retire ${m.name}`}>Retire</button>
            : <button type="button" onClick={() => patch({ active: true })} aria-label={`Restore ${m.name}`}>Restore</button>)}
        </span>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </li>
  );
}
