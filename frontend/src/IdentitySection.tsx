// Name, phone and address on the patient page: practitioners, admins and front desk only. Other roles never
// requests them (and the API would refuse); they see a short note instead.
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PatientIdentity } from '@practice/shared';
import { api } from './api.ts';
import { ErrorMessage, formatDate } from './ui.tsx';

export function IdentitySection({ orgId, patientId, canSee }: { orgId: string; patientId: string; canSee: boolean }) {
  if (!canSee) {
    return (
      <section className="card" aria-label="Identity details">
        <h2>Identity details</h2>
        <p className="muted">Names, phone numbers and addresses are shown to practitioners, admins and front desk only.</p>
      </section>
    );
  }
  return <Identity orgId={orgId} patientId={patientId} />;
}

function Identity({ orgId, patientId }: { orgId: string; patientId: string }) {
  const queryClient = useQueryClient();
  const url = `/api/practices/${orgId}/patients/${patientId}/identity`;
  const q = useQuery({ queryKey: ['identity', orgId, patientId], queryFn: () => api<PatientIdentity>(url) });
  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<unknown>(null);

  function startEditing(d: PatientIdentity) {
    setFullName(d.fullName ?? '');
    setPhone(d.phone ?? '');
    setAddress(d.address ?? '');
    setError(null);
    setEditing(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api<PatientIdentity>(url, { method: 'PUT', body: { fullName, phone: phone.trim() || null, address: address.trim() || null } });
      setEditing(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['identity', orgId, patientId] }),
        queryClient.invalidateQueries({ queryKey: ['patient', orgId, patientId] }),
        queryClient.invalidateQueries({ queryKey: ['patients', orgId] }),
      ]);
    } catch (err) {
      setError(err);
    }
  }

  if (q.isPending) return <section className="card" aria-label="Identity details"><h2>Identity details</h2><p>Loading…</p></section>;
  if (q.isError) return <section className="card" aria-label="Identity details"><h2>Identity details</h2><ErrorMessage error={q.error} /></section>;
  const d = q.data;

  return (
    <section className="card" aria-label="Identity details">
      <h2>Identity details</h2>
      <p className="muted">Practitioners and admins only. Never write these anywhere else (not in notes or transcribed text).</p>
      {editing ? (
        <form onSubmit={save} aria-label="Edit identity details">
          <div className="grid">
            <label className="field"><span>Full name *</span><input required maxLength={200} value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="off" /></label>
            <label className="field"><span>Phone</span><input type="tel" maxLength={30} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" /></label>
            <label className="field wide"><span>Address</span><textarea rows={2} maxLength={500} value={address} onChange={(e) => setAddress(e.target.value)} /></label>
          </div>
          <div className="actions">
            <button type="submit" className="primary">Save identity details</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
          {error !== null && <ErrorMessage error={error} />}
        </form>
      ) : d.fullName === null ? (
        <>
          <p>No identity details yet.</p>
          <button type="button" onClick={() => startEditing(d)}>Add identity details</button>
        </>
      ) : (
        <>
          <dl className="identity">
            <dt>Name</dt><dd>{d.fullName}</dd>
            <dt>Phone</dt><dd>{d.phone ?? '—'}</dd>
            <dt>Address</dt><dd>{d.address ?? '—'}</dd>
          </dl>
          <p className="muted">Last changed {formatDate(d.updatedAt)}</p>
          <button type="button" onClick={() => startEditing(d)}>Edit identity details</button>
        </>
      )}
    </section>
  );
}
