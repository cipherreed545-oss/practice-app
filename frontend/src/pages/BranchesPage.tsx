// The places a practice works from. Everyone sees them (each visit records its branch); admins add,
// rename, close and reopen them. The main branch comes with the practice and stays open. Nothing is
// deleted: a closed branch keeps its old visits.
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { can, type Branch, type BranchList } from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, useCurrentPractice } from '../ui.tsx';

export function useBranches(orgId: string | undefined) {
  return useQuery({
    queryKey: ['branches', orgId],
    queryFn: () => api<BranchList>(`/api/practices/${orgId}/branches`),
    enabled: !!orgId,
    staleTime: 5 * 60_000,
    select: (r) => r.branches,
  });
}

export function BranchesPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'admin')) {
    return <main className="narrow"><h1>Branches</h1><p>Only admins can change the branches of a practice.</p></main>;
  }
  return <Branches orgId={practice.id} />;
}

function Branches({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const list = useBranches(orgId);
  const [name, setName] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['branches', orgId] });

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const b = await api<Branch>(`/api/practices/${orgId}/branches`, { method: 'POST', body: { name: name.trim() } });
      setName('');
      setMessage(`Added ${b.name}.`);
      await refresh();
    } catch (err) {
      setError(err);
    }
  }

  if (list.isPending) return <p>Loading…</p>;
  if (list.isError) return <ErrorMessage error={list.error} />;
  const open = list.data.filter((b) => b.status === 'active');
  const closed = list.data.filter((b) => b.status === 'closed');
  const done = async (text: string) => { setMessage(text); await refresh(); };

  return (
    <main>
      <h1>Branches</h1>
      <p className="muted">Each visit records the branch where it took place. Patients belong to the whole practice, so a patient seen at two branches keeps one record.</p>
      {message && <p className="card" role="status">{message}</p>}
      <form className="card" onSubmit={add} aria-label="Add a branch">
        <label className="field">
          <span>New branch name</span>
          <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Kothrud" />
        </label>
        <button type="submit" className="primary" disabled={!name.trim()}>Add branch</button>
        {error !== null && <ErrorMessage error={error} />}
      </form>
      <section className="card" aria-label="Open branches">
        <h2>Open ({open.length})</h2>
        <ul className="medicines">{open.map((b) => <BranchRow key={b.id} orgId={orgId} branch={b} onDone={done} />)}</ul>
      </section>
      {closed.length > 0 && (
        <section className="card" aria-label="Closed branches">
          <h2>Closed ({closed.length})</h2>
          <p className="muted">New visits cannot be recorded here. Old visits keep this branch.</p>
          <ul className="medicines">{closed.map((b) => <BranchRow key={b.id} orgId={orgId} branch={b} onDone={done} />)}</ul>
        </section>
      )}
    </main>
  );
}

function BranchRow({ orgId, branch: b, onDone }: { orgId: string; branch: Branch; onDone: (text: string) => Promise<void> }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(b.name);
  const [error, setError] = useState<unknown>(null);
  async function change(body: object, text: string) {
    setError(null);
    try {
      await api<Branch>(`/api/practices/${orgId}/branches/${b.id}`, { method: 'PATCH', body });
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
          <input aria-label={`New name for ${b.name}`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="button" disabled={!name.trim()} onClick={() => change({ name: name.trim() }, `Renamed to ${name.trim()}.`)}>Save name</button>
          <button type="button" onClick={() => { setName(b.name); setRenaming(false); }}>Cancel</button>
        </span>
      ) : (
        <>
          {b.name}{b.isMain && <span className="muted"> (main branch)</span>}{' '}
          <button type="button" aria-label={`Rename ${b.name}`} onClick={() => setRenaming(true)}>Rename</button>{' '}
          {!b.isMain && (b.status === 'active'
            ? <button type="button" aria-label={`Close ${b.name}`} onClick={() => change({ status: 'closed' }, `Closed ${b.name}. Its old visits keep it.`)}>Close</button>
            : <button type="button" aria-label={`Reopen ${b.name}`} onClick={() => change({ status: 'active' }, `Reopened ${b.name}.`)}>Reopen</button>)}
        </>
      )}
      <InvoiceDetails branch={b} onSave={change} />
      {error !== null && <ErrorMessage error={error} />}
    </li>
  );
}

/**
 * What a branch's invoices show: the letters that start its invoice numbers (given automatically, and
 * fixed once it has issued one) and its GSTIN. A branch without a GSTIN issues bills of supply with no GST.
 */
function InvoiceDetails({ branch: b, onSave }: { branch: Branch; onSave: (body: object, text: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [prefix, setPrefix] = useState(b.invoicePrefix ?? '');
  const [gstin, setGstin] = useState(b.gstin ?? '');
  const summary = `Invoice numbers start ${b.invoicePrefix ?? '(given with the first invoice)'} · ${b.gstin ? `GSTIN ${b.gstin}` : 'No GSTIN, so no GST is charged'}`;
  if (!editing) {
    return (
      <div className="muted">
        {summary}{' '}
        <button type="button" aria-label={`Change invoice details of ${b.name}`} onClick={() => setEditing(true)}>Change invoice details</button>
      </div>
    );
  }
  const cleanPrefix = prefix.trim().toUpperCase();
  const cleanGstin = gstin.trim().toUpperCase();
  return (
    <div className="actions">
      <label className="field"><span>Invoice number letters (1 to 3)</span>
        <input aria-label={`Invoice number letters for ${b.name}`} maxLength={3} value={prefix} onChange={(e) => setPrefix(e.target.value)} />
      </label>
      <label className="field"><span>GSTIN (leave empty if not registered)</span>
        <input aria-label={`GSTIN of ${b.name}`} maxLength={15} value={gstin} onChange={(e) => setGstin(e.target.value)} />
      </label>
      <button type="button" disabled={!/^[A-Z0-9]{1,3}$/.test(cleanPrefix) && !(cleanPrefix === '' && b.invoicePrefix === null)} onClick={async () => {
        await onSave({ ...(cleanPrefix ? { invoicePrefix: cleanPrefix } : {}), gstin: cleanGstin || null }, `Saved the invoice details of ${b.name}.`);
        setEditing(false);
      }}>Save invoice details</button>
      <button type="button" onClick={() => { setPrefix(b.invoicePrefix ?? ''); setGstin(b.gstin ?? ''); setEditing(false); }}>Cancel</button>
    </div>
  );
}
