// Pharmacy stock at one branch: what is on the shelf, batch by batch with expiry dates, what is low
// and what expires soon. Admins and pharmacists receive stock, adjust it with a reason and set reorder
// levels; practitioners can look. Nothing is ever changed or deleted: every change is a new line in
// the batch's history.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ADJUST_REASONS, ADJUST_REASON_LABELS, STOCK_UNITS, STOCK_UNIT_LABELS, can,
  type AdjustReason, type Branch, type StockBatch, type StockMedicine, type StockMovement, type StockOverview,
  type StockTransferred, type StockUnit,
} from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, formatDate, formatDateTime, useCurrentPractice } from '../ui.tsx';
import { useBranches } from './BranchesPage.tsx';
import { useNames } from '../session.ts';

export function useStock(orgId: string, branchId: string | undefined) {
  return useQuery({
    queryKey: ['stock', orgId, branchId],
    queryFn: () => api<StockOverview>(`/api/practices/${orgId}/stock?branchId=${branchId}`),
    enabled: !!branchId,
  });
}

const qty = (n: number, unit: StockUnit | null) => `${n} ${unit ? STOCK_UNIT_LABELS[unit] : ''}`.trim();

export function PharmacyPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'stock')) {
    return <main className="narrow"><h1>Pharmacy</h1><p>Pharmacy stock is for admins, pharmacists and practitioners only.</p></main>;
  }
  return <Pharmacy orgId={practice.id} canManage={can(practice.roles, 'manageStock')} />;
}

function Pharmacy({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const branches = useBranches(orgId);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const open = branches.data?.filter((b) => b.status === 'active') ?? [];
  const branchId = chosen ?? open[0]?.id;
  const stock = useStock(orgId, branchId);
  const [message, setMessage] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const done = async (text: string) => {
    setMessage(text);
    await queryClient.invalidateQueries({ queryKey: ['stock', orgId] });
  };

  if (branches.isPending) return <p>Loading…</p>;
  if (branches.isError) return <ErrorMessage error={branches.error} />;
  return (
    <main>
      <h1>Pharmacy</h1>
      {open.length > 1 && (
        <label className="field">
          <span>Branch</span>
          <select value={branchId} onChange={(e) => { setChosen(e.target.value); setMessage(null); }}>
            {open.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {message && <p className="card" role="status">{message}</p>}
      {stock.isPending && <p>Loading…</p>}
      {stock.isError && <ErrorMessage error={stock.error} />}
      {stock.data && (
        <>
          <Alerts stock={stock.data} />
          {canManage && <ReceiveForm orgId={orgId} stock={stock.data} onDone={done} />}
          <MedicineTable orgId={orgId} stock={stock.data} canManage={canManage} onDone={done} />
          <BatchTable orgId={orgId} stock={stock.data} canManage={canManage} branches={branches.data} onDone={done} />
        </>
      )}
    </main>
  );
}

function Alerts({ stock }: { stock: StockOverview }) {
  const low = stock.medicines.filter((m) => m.low);
  const soon = stock.batches.filter((b) => b.expiringSoon);
  const expired = stock.batches.filter((b) => b.expired);
  return (
    <>
      <section className="card" aria-label="Low stock">
        <h2>Low stock ({low.length})</h2>
        {low.length === 0 ? <p className="muted">Nothing is at or below its reorder level.</p> : (
          <ul>{low.map((m) => <li key={m.medicineId}>{m.name}: {qty(m.onHand, m.unit)} left (reorder at {m.reorderLevel})</li>)}</ul>
        )}
      </section>
      <section className="card" aria-label="Expiring soon">
        <h2>Expiring within {stock.soonDays} days ({soon.length})</h2>
        {soon.length === 0 ? <p className="muted">No batch expires in that time.</p> : (
          <ul>{soon.map((b) => <li key={b.id}>{b.medicine}, batch {b.batchNo}: {qty(b.onHand, b.unit)}, expires {formatDate(b.expiresOn)}</li>)}</ul>
        )}
      </section>
      {expired.length > 0 && (
        <section className="card" aria-label="Expired stock">
          <h2>Expired, to write off ({expired.length})</h2>
          <p className="muted">Expired stock cannot be dispensed. Write it off with the reason "Expired, written off".</p>
          <ul>{expired.map((b) => <li key={b.id}>{b.medicine}, batch {b.batchNo}: {qty(b.onHand, b.unit)}, expired {formatDate(b.expiresOn)}</li>)}</ul>
        </section>
      )}
    </>
  );
}

function ReceiveForm({ orgId, stock, onDone }: { orgId: string; stock: StockOverview; onDone: (text: string) => Promise<void> }) {
  const medicines = stock.medicines.filter((m) => m.active);
  const empty = { medicineId: '', batchNo: '', expiresOn: '', unit: '' as StockUnit | '', quantity: '', reference: '' };
  const [f, setF] = useState(empty);
  const [error, setError] = useState<unknown>(null);
  const medicine = medicines.find((m) => m.medicineId === f.medicineId);
  const unit = medicine?.unit ?? f.unit;
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const b = await api<StockBatch>(`/api/practices/${orgId}/stock/receive`, {
        method: 'POST',
        body: { branchId: stock.branchId, medicineId: f.medicineId, batchNo: f.batchNo.trim(), expiresOn: f.expiresOn,
          unit, quantity: Number(f.quantity), reference: f.reference.trim() || null },
      });
      setF(empty);
      await onDone(`Received ${qty(Number(f.quantity), b.unit)} of ${b.medicine}, batch ${b.batchNo}. Now ${qty(b.onHand, b.unit)} in this batch.`);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="card" onSubmit={submit} aria-label="Receive stock">
      <h2>Receive stock</h2>
      {medicines.length === 0 ? <p className="muted">Add medicines to the practice's list first (Medicines page).</p> : (
        <>
          <label className="field">
            <span>Medicine</span>
            <select required value={f.medicineId} onChange={set('medicineId')}>
              <option value="">Choose…</option>
              {medicines.map((m) => <option key={m.medicineId} value={m.medicineId}>{m.name}</option>)}
            </select>
          </label>
          <label className="field"><span>Batch number</span>
            <input required maxLength={50} value={f.batchNo} onChange={set('batchNo')} placeholder="As printed on the pack, or NA" />
          </label>
          <label className="field"><span>Expiry date</span>
            <input required type="date" value={f.expiresOn} onChange={set('expiresOn')} />
          </label>
          <label className="field"><span>Counted in</span>
            <select required value={unit} disabled={!!medicine?.unit} onChange={set('unit')}>
              <option value="">Choose…</option>
              {STOCK_UNITS.map((u) => <option key={u} value={u}>{STOCK_UNIT_LABELS[u]}</option>)}
            </select>
          </label>
          <label className="field"><span>Quantity received</span>
            <input required type="number" min={1} step={1} value={f.quantity} onChange={set('quantity')} />
          </label>
          <label className="field"><span>Supplier invoice number (optional)</span>
            <input maxLength={100} value={f.reference} onChange={set('reference')} />
          </label>
          <button type="submit" className="primary" disabled={!f.medicineId || !unit}>Receive</button>
        </>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

function MedicineTable({ orgId, stock, canManage, onDone }: {
  orgId: string; stock: StockOverview; canManage: boolean; onDone: (text: string) => Promise<void>;
}) {
  return (
    <section className="card" aria-label="Stock by medicine">
      <h2>Stock by medicine</h2>
      <table>
        <thead><tr><th>Medicine</th><th>Usable</th><th>Expired</th><th>Reorder level</th></tr></thead>
        <tbody>
          {stock.medicines.map((m) => (
            <tr key={m.medicineId}>
              <td>{m.name}{!m.active && <span className="muted"> (retired)</span>}{m.low && <strong> Low</strong>}</td>
              <td>{qty(m.onHand, m.unit)}</td>
              <td>{m.expiredOnHand > 0 ? qty(m.expiredOnHand, m.unit) : ''}</td>
              <td>{canManage ? <ReorderLevel orgId={orgId} branchId={stock.branchId} medicine={m} onDone={onDone} /> : m.reorderLevel ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function ReorderLevel({ orgId, branchId, medicine: m, onDone }: {
  orgId: string; branchId: string; medicine: StockMedicine; onDone: (text: string) => Promise<void>;
}) {
  const [value, setValue] = useState(m.reorderLevel?.toString() ?? '');
  const [error, setError] = useState<unknown>(null);
  const changed = value !== (m.reorderLevel?.toString() ?? '') && value !== '';
  async function save() {
    setError(null);
    try {
      await api(`/api/practices/${orgId}/stock/reorder-levels`, {
        method: 'PUT', body: { branchId, medicineId: m.medicineId, reorderLevel: Number(value) },
      });
      await onDone(`Reorder level for ${m.name} set to ${value}.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <span className="actions">
      <input aria-label={`Reorder level for ${m.name}`} type="number" min={0} step={1} value={value} onChange={(e) => setValue(e.target.value)} />
      {changed && <button type="button" onClick={save}>Save</button>}
      {error !== null && <ErrorMessage error={error} />}
    </span>
  );
}

function BatchTable({ orgId, stock, canManage, branches, onDone }: {
  orgId: string; stock: StockOverview; canManage: boolean; branches: Branch[]; onDone: (text: string) => Promise<void>;
}) {
  return (
    <section className="card" aria-label="Batches">
      <h2>Batches ({stock.batches.length})</h2>
      {stock.batches.length === 0 ? <p className="muted">No stock at this branch yet.</p> : (
        <ul className="medicines">
          {stock.batches.map((b) => <BatchRow key={b.id} orgId={orgId} batch={b} canManage={canManage} branches={branches} onDone={onDone} />)}
        </ul>
      )}
    </section>
  );
}

function BatchRow({ orgId, batch: b, canManage, branches, onDone }: {
  orgId: string; batch: StockBatch; canManage: boolean; branches: Branch[]; onDone: (text: string) => Promise<void>;
}) {
  const [open, setOpen] = useState<'adjust' | 'send' | 'history' | null>(null);
  const label = `${b.medicine}, batch ${b.batchNo}`;
  const others = branches.filter((x) => x.status === 'active' && x.id !== b.branchId);
  return (
    <li>
      {label}: {qty(b.onHand, b.unit)}, expires {formatDate(b.expiresOn)}
      {b.expired && <strong> Expired</strong>}{b.expiringSoon && <strong> Expires soon</strong>}{' '}
      {canManage && <button type="button" aria-label={`Adjust ${label}`} onClick={() => setOpen(open === 'adjust' ? null : 'adjust')}>Adjust</button>}{' '}
      {canManage && !b.expired && others.length > 0 && (
        <button type="button" aria-label={`Send ${label} to another branch`} onClick={() => setOpen(open === 'send' ? null : 'send')}>Send to another branch</button>
      )}{' '}
      <button type="button" aria-label={`History of ${label}`} onClick={() => setOpen(open === 'history' ? null : 'history')}>History</button>
      {open === 'adjust' && <AdjustForm orgId={orgId} batch={b} onDone={async (t) => { setOpen(null); await onDone(t); }} />}
      {open === 'send' && <SendForm orgId={orgId} batch={b} branches={others} onDone={async (t) => { setOpen(null); await onDone(t); }} />}
      {open === 'history' && <History orgId={orgId} batch={b} branches={branches} canManage={canManage} onDone={onDone} />}
    </li>
  );
}

function AdjustForm({ orgId, batch: b, onDone }: { orgId: string; batch: StockBatch; onDone: (text: string) => Promise<void> }) {
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<AdjustReason | ''>(b.expired ? 'expired' : '');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const quantity = (direction === 'out' ? -1 : 1) * Number(amount);
    try {
      const after = await api<StockBatch>(`/api/practices/${orgId}/stock/batches/${b.id}/adjust`, {
        method: 'POST', body: { quantity, reason, note: note.trim() || null },
      });
      await onDone(`${direction === 'out' ? 'Took away' : 'Added'} ${qty(Number(amount), b.unit)} (${ADJUST_REASON_LABELS[reason as AdjustReason]}). ` +
        `Batch ${b.batchNo} now has ${qty(after.onHand, b.unit)}.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="card" onSubmit={submit} aria-label={`Adjust ${b.medicine}, batch ${b.batchNo}`}>
      <label className="field"><span>Change</span>
        <select value={direction} onChange={(e) => setDirection(e.target.value as 'out' | 'in')}>
          <option value="out">Take away</option>
          <option value="in">Add</option>
        </select>
      </label>
      <label className="field"><span>How many</span>
        <input required type="number" min={1} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className="field"><span>Reason</span>
        <select required value={reason} onChange={(e) => setReason(e.target.value as AdjustReason)}>
          <option value="">Choose…</option>
          {ADJUST_REASONS.map((r) => <option key={r} value={r}>{ADJUST_REASON_LABELS[r]}</option>)}
        </select>
      </label>
      <label className="field"><span>Note{reason === 'other' ? '' : ' (optional)'}</span>
        <input maxLength={500} required={reason === 'other'} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="submit" className="primary" disabled={!amount || !reason}>Save change</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

function SendForm({ orgId, batch: b, branches, onDone }: {
  orgId: string; batch: StockBatch; branches: Branch[]; onDone: (text: string) => Promise<void>;
}) {
  const [to, setTo] = useState(branches.length === 1 ? branches[0]!.id : '');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<StockTransferred>(`/api/practices/${orgId}/stock/batches/${b.id}/transfer`, {
        method: 'POST', body: { toBranchId: to, quantity: Number(amount), note: note.trim() || null },
      });
      const name = branches.find((x) => x.id === to)?.name ?? 'the other branch';
      await onDone(`Sent ${qty(Number(amount), b.unit)} of ${b.medicine}, batch ${b.batchNo}, to ${name}. ` +
        `${qty(r.from.onHand, b.unit)} left here; ${qty(r.to.onHand, b.unit)} there.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="card" onSubmit={submit} aria-label={`Send ${b.medicine}, batch ${b.batchNo} to another branch`}>
      <label className="field"><span>To branch</span>
        <select required value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Choose…</option>
          {branches.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </label>
      <label className="field"><span>How many</span>
        <input required type="number" min={1} max={b.onHand} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className="field"><span>Note (optional)</span>
        <input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="submit" className="primary" disabled={!to || !amount}>Send</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

const KIND_LABELS: Record<string, string> = {
  received: 'Received', adjusted: 'Adjusted', transfer_out: 'Sent to', transfer_in: 'Came from',
  dispensed: 'Dispensed', returned: 'Taken back from a patient',
  session_use: 'Used in a therapy session', session_return: 'Taken back from a therapy session',
};

function History({ orgId, batch: b, branches, canManage, onDone }: {
  orgId: string; batch: StockBatch; branches: Branch[]; canManage: boolean; onDone: (text: string) => Promise<void>;
}) {
  const names = useNames(orgId);
  const r = useQuery({
    queryKey: ['stock', orgId, 'movements', b.id],
    queryFn: () => api<{ movements: StockMovement[] }>(`/api/practices/${orgId}/stock/batches/${b.id}/movements`),
  });
  if (r.isPending) return <p>Loading…</p>;
  if (r.isError) return <ErrorMessage error={r.error} />;
  return (
    <table aria-label={`History of ${b.medicine}, batch ${b.batchNo}`}>
      <thead><tr><th>When</th><th>What</th><th>Change</th><th>By</th></tr></thead>
      <tbody>
        {r.data.movements.map((m) => (
          <tr key={m.id}>
            <td>{formatDateTime(m.createdAt)}</td>
            <td>
              {KIND_LABELS[m.kind] ?? m.kind}
              {m.otherBranchId && ` ${branches.find((x) => x.id === m.otherBranchId)?.name ?? 'another branch'}`}
              {m.visitId && <> (<Link to={`/practices/${orgId}/dispensing/${m.visitId}`}>see the prescription</Link>)</>}
              {m.reason && `: ${ADJUST_REASON_LABELS[m.reason]}`}
              {m.reference && `, invoice ${m.reference}`}
              {m.note && `. ${m.note}`}
              {canManage && m.kind === 'session_use' && m.programmeSessionId && (m.returnable ?? 0) > 0 && (
                <OilReturn orgId={orgId} batch={b} sessionId={m.programmeSessionId} returnable={m.returnable ?? 0} onDone={onDone} />
              )}
            </td>
            <td>{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</td>
            <td>{names(m.createdBy)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Oil a therapy session took and did not use goes back into the same batch (migration 041). */
function OilReturn({ orgId, batch: b, sessionId, returnable, onDone }: {
  orgId: string; batch: StockBatch; sessionId: string; returnable: number; onDone: (text: string) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<unknown>(null);
  if (!open) return <> <button type="button" onClick={() => setOpen(true)}>Take back unused oil</button></>;
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/api/practices/${orgId}/programme-sessions/${sessionId}/oil-return`, {
        method: 'POST', body: { batchId: b.id, quantity: Number(amount) },
      });
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['stock', orgId, 'movements', b.id] });
      await onDone(`Took back ${qty(Number(amount), b.unit)} of ${b.medicine} into batch ${b.batchNo}.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="actions" aria-label={`Take back oil into batch ${b.batchNo}`} onSubmit={save}>
      <label className="field">
        <span>How much (up to {returnable})</span>
        <input type="number" required min={1} max={returnable} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <button type="submit" disabled={!amount}>Take back</button>
      <button type="button" onClick={() => setOpen(false)}>Cancel</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}
