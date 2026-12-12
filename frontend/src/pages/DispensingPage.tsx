// Dispensing: the verified prescriptions of a branch's recent visits, and for one visit, giving each
// medicine from the branch's usable stock (the batch that expires first goes first; expired stock is
// never given). Admins, pharmacists and practitioners dispense. Pharmacists see the prescription rows
// and the patient code only, never the rest of the visit or the patient's name.
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  STOCK_UNIT_LABELS, can,
  type DispensedMovement, type DispensingList, type PrescriptionRow, type StockUnit, type VisitDispensing,
} from '@practice/shared';
import { api } from '../api.ts';
import { CURRENT_VERSION, configFor } from '../formConfig.ts';
import { ErrorMessage, NotFound, formatDate, formatDateTime, useCurrentPractice } from '../ui.tsx';
import { useBranches } from './BranchesPage.tsx';
import { useNames } from '../session.ts';

function qty(n: number, unit: StockUnit | null): string {
  const word = unit ? STOCK_UNIT_LABELS[unit] : '';
  return `${n} ${n === 1 && word.endsWith('s') ? word.slice(0, -1) : word}`.trim();
}

/** English labels of the prescription row's coded columns (frequency, timing, taken with, form). */
function optionLabels(): Record<string, Record<string, string>> {
  const items = configFor(CURRENT_VERSION)?.sections.find((s) => s.id === 'prescription')?.fields.find((f) => f.id === 'items');
  const out: Record<string, Record<string, string>> = {};
  for (const c of items?.cols ?? []) {
    if (c.options) out[c.id] = Object.fromEntries(c.options.map((o) => [o.code, o.label_en]));
  }
  return out;
}
const LABELS = optionLabels();
const label = (col: string, code: string | null) => (code ? LABELS[col]?.[code] ?? code : null);

/** How the row was prescribed, in words: "1 tab, Twice daily, After food, with Warm water, for 10 days". */
export function howTaken(r: PrescriptionRow): string {
  return [r.dose, label('frequency', r.frequency), label('timing', r.timing),
    r.anupana ? `with ${label('anupana', r.anupana)}` : null, r.days ? `for ${r.days} days` : null]
    .filter(Boolean).join(', ');
}

export function DispensingPage() {
  const { practice, loading } = useCurrentPractice();
  const { visitId } = useParams();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'dispense')) {
    return <main className="narrow"><h1>Dispensing</h1><p>Dispensing is for admins, pharmacists and practitioners only.</p></main>;
  }
  return visitId ? <DispenseVisit orgId={practice.id} visitId={visitId} /> : <DispensingList orgId={practice.id} />;
}

function BranchChoice({ orgId, value, onChange }: { orgId: string; value: string | undefined; onChange: (id: string) => void }) {
  const branches = useBranches(orgId);
  const open = branches.data?.filter((b) => b.status === 'active') ?? [];
  if (open.length < 2) return null;
  return (
    <label className="field">
      <span>Branch</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {open.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
}

function DispensingList({ orgId }: { orgId: string }) {
  const branches = useBranches(orgId);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const branchId = chosen ?? branches.data?.find((b) => b.status === 'active')?.id;
  const list = useQuery({
    queryKey: ['dispensing', orgId, branchId],
    queryFn: () => api<DispensingList>(`/api/practices/${orgId}/dispensing?branchId=${branchId}`),
    enabled: !!branchId,
  });
  if (branches.isPending) return <p>Loading…</p>;
  if (branches.isError) return <ErrorMessage error={branches.error} />;
  return (
    <main>
      <h1>Dispensing</h1>
      <BranchChoice orgId={orgId} value={branchId} onChange={setChosen} />
      {list.isPending && <p>Loading…</p>}
      {list.isError && <ErrorMessage error={list.error} />}
      {list.data && (
        <>
          <p className="muted">Verified prescriptions from visits at this branch, {formatDate(list.data.from)} to {formatDate(list.data.to)}.</p>
          {list.data.prescriptions.length === 0 ? <p>No verified prescriptions in that time.</p> : (
            <table aria-label="Prescriptions to dispense">
              <thead><tr><th>Visit</th><th>Patient</th><th>Medicines</th><th>Given</th><th></th></tr></thead>
              <tbody>
                {list.data.prescriptions.map((p) => {
                  const given = p.rows.filter((r) => r.dispensed > 0).length;
                  return (
                    <tr key={p.visitId}>
                      <td>{formatDate(p.visitDate)}</td>
                      <td>{p.patientCode}</td>
                      <td>{p.rows.map((r) => r.medicine).join(', ')}</td>
                      <td>{given === 0 ? 'Not yet' : `${given} of ${p.rows.length}`}</td>
                      <td>
                        <Link to={`/practices/${orgId}/dispensing/${p.visitId}`} aria-label={`Dispense for ${p.patientCode}, visit of ${formatDate(p.visitDate)}`}>
                          Dispense
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </main>
  );
}

function DispenseVisit({ orgId, visitId }: { orgId: string; visitId: string }) {
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [message, setMessage] = useState<string | null>(null);
  const names = useNames(orgId);
  const queryClient = useQueryClient();
  const key = ['dispensing', orgId, 'visit', visitId, chosen ?? null];
  const r = useQuery({
    queryKey: key,
    queryFn: () => api<VisitDispensing>(`/api/practices/${orgId}/visits/${visitId}/dispensing${chosen ? `?branchId=${chosen}` : ''}`),
  });
  const done = async (result: VisitDispensing, text: string) => {
    setMessage(text);
    queryClient.setQueryData(key, result);
    await queryClient.invalidateQueries({ queryKey: ['stock', orgId] });
    await queryClient.invalidateQueries({ queryKey: ['dispensing', orgId], exact: false, refetchType: 'none' });
  };
  if (r.isPending) return <p>Loading…</p>;
  if (r.isError) return <ErrorMessage error={r.error} />;
  const { prescription: p, movements, branchId } = r.data;
  return (
    <main>
      <p><Link to={`/practices/${orgId}/dispensing`}>← Dispensing</Link></p>
      <h1>Dispense for patient {p.patientCode}</h1>
      <p className="muted">Visit of {formatDate(p.visitDate)} · verified prescription</p>
      <BranchChoice orgId={orgId} value={branchId} onChange={(id) => { setChosen(id); setMessage(null); }} />
      {message && <p className="card" role="status">{message}</p>}
      <table aria-label="Prescription">
        <thead><tr><th>Medicine</th><th>How to take</th><th>Given so far</th><th>Usable stock here</th><th>Give</th></tr></thead>
        <tbody>
          {p.rows.map((row) => (
            <tr key={row.item}>
              <td>{row.medicine}{row.form && <span className="muted"> ({label('form', row.form)})</span>}</td>
              <td>{howTaken(row)}</td>
              <td>{qty(row.dispensed, row.unit)}</td>
              <td>{row.medicineId ? qty(row.usable, row.unit) : 'Not in the medicine list'}</td>
              <td>
                {row.medicineId && row.usable > 0
                  ? <GiveForm orgId={orgId} visitId={visitId} branchId={branchId} row={row} onDone={done} />
                  : <span className="muted">{row.medicineId ? 'None in stock' : 'Cannot be dispensed from stock'}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="card" aria-label="Dispensed">
        <h2>Dispensed</h2>
        {movements.length === 0 ? <p className="muted">Nothing has been given for this visit yet.</p> : (
          <table>
            <thead><tr><th>When</th><th>Medicine</th><th>Batch</th><th>Amount</th><th>By</th><th></th></tr></thead>
            <tbody>
              {movements.map((m) => <MovementRow key={m.id} orgId={orgId} m={m} by={names(m.createdBy)} onDone={done} />)}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}

function GiveForm({ orgId, visitId, branchId, row, onDone }: {
  orgId: string; visitId: string; branchId: string; row: PrescriptionRow;
  onDone: (r: VisitDispensing, text: string) => Promise<void>;
}) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const n = Number(amount);
      const result = await api<VisitDispensing>(`/api/practices/${orgId}/visits/${visitId}/dispense`, {
        method: 'POST', body: { item: row.item, branchId, quantity: n, note: null },
      });
      setAmount('');
      await onDone(result, `Gave ${qty(n, row.unit)} of ${row.medicine}. The batches used are listed under Dispensed.`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} aria-label={`Give ${row.medicine}`}>
      <input aria-label={`How many of ${row.medicine}`} required type="number" min={1} max={row.usable} step={1}
        value={amount} onChange={(e) => setAmount(e.target.value)} />
      {' '}<button type="submit" className="primary" disabled={busy || !amount}>Give</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

function MovementRow({ orgId, m, by, onDone }: {
  orgId: string; m: DispensedMovement; by: string; onDone: (r: VisitDispensing, text: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const what = `${m.medicine}, batch ${m.batchNo}`;
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const result = await api<VisitDispensing>(`/api/practices/${orgId}/dispensing/movements/${m.id}/return`, {
        method: 'POST', body: { quantity: Number(amount), note },
      });
      setOpen(false);
      await onDone(result, `Took back ${qty(Number(amount), m.unit)} of ${what} into stock.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <tr>
      <td>{formatDateTime(m.createdAt)}</td>
      <td>{m.medicine}</td>
      <td>{m.batchNo} (expires {formatDate(m.expiresOn)})</td>
      <td>{m.kind === 'dispensed' ? `Gave ${qty(m.quantity, m.unit)}` : `Took back ${qty(m.quantity, m.unit)}`}{m.note && `. ${m.note}`}</td>
      <td>{by}</td>
      <td>
        {m.returnable > 0 && (
          <button type="button" aria-label={`Take back ${what}`} onClick={() => setOpen(!open)}>Take back</button>
        )}
        {open && (
          <form onSubmit={submit} aria-label={`Take back ${what}`}>
            <label className="field"><span>How many</span>
              <input required type="number" min={1} max={m.returnable} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <label className="field"><span>Why</span>
              <input required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <button type="submit" disabled={!amount || !note.trim()}>Take back into stock</button>
            {error !== null && <ErrorMessage error={error} />}
          </form>
        )}
      </td>
    </tr>
  );
}
