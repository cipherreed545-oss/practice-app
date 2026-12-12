// The price list (what a practice charges for consultations, therapies, medicines, packages and other
// items, prices including GST) and the GST report. Everyone who bills reads the price list; only admins
// change it and see the GST report. GST rates are placeholders until the accountant confirms them.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BILLING_KINDS, BILLING_KIND_LABELS, DOCUMENT_TYPE_LABELS, GST_NOT_CONFIRMED, can, formatRupees, parseRupees, rupeesText,
  type BillingItem, type BillingItemList, type BillingKind, type GstRate, type GstReport, type MedicineList,
} from '@practice/shared';
import { api, apiBlob } from '../api.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';
import { useBranches } from './BranchesPage.tsx';

export function usePriceList(orgId: string, includeRetired = false) {
  return useQuery({
    queryKey: ['billing-items', orgId, includeRetired],
    queryFn: () => api<BillingItemList>(`/api/practices/${orgId}/billing-items${includeRetired ? '?includeRetired=true' : ''}`),
  });
}

/** "5%" or "Exempt (0%)". */
export function rateText(rateBp: number): string {
  return rateBp === 0 ? 'Exempt (0%)' : `${(rateBp / 100).toFixed(rateBp % 100 === 0 ? 0 : 2)}%`;
}

/** The warning shown wherever GST appears while any rate is a placeholder. */
export function GstWarning({ rates }: { rates: GstRate[] | boolean }) {
  const unconfirmed = typeof rates === 'boolean' ? !rates : rates.some((r) => !r.confirmed);
  if (!unconfirmed) return null;
  return <p className="card notice" role="note">{GST_NOT_CONFIRMED}</p>;
}

export function PriceListPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'bill')) {
    return <main className="narrow"><h1>Price list</h1><p>Billing is for admins, practitioners, front desk and pharmacists only.</p></main>;
  }
  return <PriceList orgId={practice.id} admin={can(practice.roles, 'manageBilling')} />;
}

function PriceList({ orgId, admin }: { orgId: string; admin: boolean }) {
  const [showRetired, setShowRetired] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const list = usePriceList(orgId, showRetired);
  const queryClient = useQueryClient();
  const done = async (text: string) => {
    setMessage(text);
    await queryClient.invalidateQueries({ queryKey: ['billing-items', orgId] });
  };
  if (list.isPending) return <p>Loading…</p>;
  if (list.isError) return <ErrorMessage error={list.error} />;
  const { items, rates } = list.data;
  return (
    <main>
      <p><Link to={`/practices/${orgId}/billing`}>← Billing</Link></p>
      <h1>Price list</h1>
      <p className="muted">Prices include GST. A price change applies to new invoices only; issued invoices never change.</p>
      <GstWarning rates={rates} />
      {message && <p className="card" role="status">{message}</p>}
      {admin && <AddItem orgId={orgId} onDone={done} />}
      <section className="card" aria-label="Items">
        <h2>Items</h2>
        <label><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired items</label>
        {items.length === 0 ? <p>Nothing on the price list yet.{admin ? ' Add the first item above.' : ' An admin adds items.'}</p> : (
          <table>
            <thead><tr><th>Type</th><th>Name</th><th>Price</th><th>Sessions</th><th>GST</th>{admin && <th></th>}</tr></thead>
            <tbody>
              {items.map((i) => <ItemRow key={i.id} orgId={orgId} item={i} rates={rates} admin={admin} onDone={done} />)}
            </tbody>
          </table>
        )}
      </section>
      <section className="card" aria-label="GST rates">
        <h2>GST rates</h2>
        <table>
          <thead><tr><th>Type</th><th>Rate</th><th>HSN or SAC code</th><th>Since</th><th>Confirmed by accountant</th></tr></thead>
          <tbody>
            {rates.map((r) => (
              <tr key={r.category}>
                <td>{BILLING_KIND_LABELS[r.category as BillingKind] ?? r.category}</td>
                <td>{rateText(r.rateBp)}</td>
                <td>{r.hsnSac}</td>
                <td>{formatDate(r.validFrom)}</td>
                <td>{r.confirmed ? 'Yes' : 'No, placeholder'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">A branch without a GSTIN charges no GST. The rates are changed in the database once the accountant confirms them.</p>
      </section>
    </main>
  );
}

function ItemRow({ orgId, item: i, rates, admin, onDone }: {
  orgId: string; item: BillingItem; rates: GstRate[]; admin: boolean; onDone: (text: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(rupeesText(i.pricePaise));
  const [error, setError] = useState<unknown>(null);
  const rate = rates.find((r) => r.category === i.kind);
  async function change(body: object, text: string) {
    setError(null);
    try {
      await api<BillingItem>(`/api/practices/${orgId}/billing-items/${i.id}`, { method: 'PATCH', body });
      setEditing(false);
      await onDone(text);
    } catch (err) {
      setError(err);
    }
  }
  const paise = parseRupees(price);
  return (
    <tr>
      <td>{BILLING_KIND_LABELS[i.kind]}</td>
      <td>{i.name}{!i.active && <span className="muted"> (retired)</span>}</td>
      <td>
        {editing ? (
          <span className="actions">
            <input aria-label={`New price for ${i.name} in rupees`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            <button type="button" disabled={paise === null} onClick={() => change({ pricePaise: paise }, `${i.name} now costs ${formatRupees(paise!)}.`)}>Save price</button>
            <button type="button" onClick={() => { setPrice(rupeesText(i.pricePaise)); setEditing(false); }}>Cancel</button>
          </span>
        ) : formatRupees(i.pricePaise)}
      </td>
      <td>{i.sessions ?? ''}</td>
      <td>{rate ? rateText(rate.rateBp) : ''}</td>
      {admin && (
        <td>
          {!editing && <button type="button" aria-label={`Change price of ${i.name}`} onClick={() => setEditing(true)}>Change price</button>}{' '}
          {i.active
            ? <button type="button" aria-label={`Retire ${i.name}`} onClick={() => change({ active: false }, `Retired ${i.name}. Old invoices keep it.`)}>Retire</button>
            : <button type="button" aria-label={`Bring back ${i.name}`} onClick={() => change({ active: true }, `${i.name} is back on the price list.`)}>Bring back</button>}
          {error !== null && <ErrorMessage error={error} />}
        </td>
      )}
    </tr>
  );
}

function AddItem({ orgId, onDone }: { orgId: string; onDone: (text: string) => Promise<void> }) {
  const [kind, setKind] = useState<BillingKind>('consultation');
  const [name, setName] = useState('');
  const [medicineId, setMedicineId] = useState('');
  const [price, setPrice] = useState('');
  const [sessions, setSessions] = useState('');
  const [error, setError] = useState<unknown>(null);
  const medicines = useQuery({
    queryKey: ['formulary', orgId],
    queryFn: () => api<MedicineList>(`/api/practices/${orgId}/formulary`),
    enabled: kind === 'medicine',
  });
  const paise = parseRupees(price);
  const ready = paise !== null && (kind === 'medicine' ? !!medicineId : !!name.trim()) && (kind !== 'package' || Number(sessions) >= 1);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const item = await api<BillingItem>(`/api/practices/${orgId}/billing-items`, {
        method: 'POST',
        body: kind === 'medicine'
          ? { kind, medicineId, pricePaise: paise }
          : { kind, name: name.trim(), pricePaise: paise, ...(kind === 'package' ? { sessions: Number(sessions) } : {}) },
      });
      setName(''); setMedicineId(''); setPrice(''); setSessions('');
      await onDone(`Added ${item.name} at ${formatRupees(item.pricePaise)}.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="card" onSubmit={submit} aria-label="Add to the price list">
      <h2>Add to the price list</h2>
      <label className="field"><span>Type</span>
        <select value={kind} onChange={(e) => setKind(e.target.value as BillingKind)}>
          {BILLING_KINDS.map((k) => <option key={k} value={k}>{BILLING_KIND_LABELS[k]}</option>)}
        </select>
      </label>
      {kind === 'medicine' ? (
        <label className="field"><span>Medicine</span>
          <select value={medicineId} onChange={(e) => setMedicineId(e.target.value)}>
            <option value="">Choose from the medicine list</option>
            {medicines.data?.medicines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
      ) : (
        <label className="field"><span>Name</span>
          <input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example First consultation" />
        </label>
      )}
      <label className="field"><span>Price in rupees, including GST</span>
        <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="For example 500" />
      </label>
      {kind === 'package' && (
        <label className="field"><span>Number of sessions</span>
          <input type="number" min={1} max={365} step={1} value={sessions} onChange={(e) => setSessions(e.target.value)} />
        </label>
      )}
      <button type="submit" className="primary" disabled={!ready}>Add</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

// ---- GST report ---------------------------------------------------------------------------------------

/** Today and the first of this month, in India. */
function thisMonth(): { from: string; to: string } {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return { from: `${today.slice(0, 8)}01`, to: today };
}

export function GstReportPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'manageBilling')) {
    return <main className="narrow"><h1>GST report</h1><p>Only admins can see the GST report.</p></main>;
  }
  return <GstReportView orgId={practice.id} />;
}

function GstReportView({ orgId }: { orgId: string }) {
  const [range, setRange] = useState(thisMonth);
  const [branchId, setBranchId] = useState('');
  const [error, setError] = useState<unknown>(null);
  const branches = useBranches(orgId);
  const query = new URLSearchParams({ from: range.from, to: range.to, ...(branchId ? { branchId } : {}) });
  const report = useQuery({
    queryKey: ['gst-report', orgId, query.toString()],
    queryFn: () => api<GstReport>(`/api/practices/${orgId}/gst-report?${query}`),
    enabled: !!range.from && !!range.to,
  });
  async function download() {
    setError(null);
    try {
      const blob = await apiBlob(`/api/practices/${orgId}/gst-report?${query}&format=csv`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gst-report-${range.from}-to-${range.to}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err);
    }
  }
  const totals = (report.data?.rows ?? []).reduce(
    (t, r) => ({ taxable: t.taxable + r.taxablePaise, cgst: t.cgst + r.cgstPaise, sgst: t.sgst + r.sgstPaise, total: t.total + r.totalPaise }),
    { taxable: 0, cgst: 0, sgst: 0, total: 0 });
  return (
    <main>
      <p><Link to={`/practices/${orgId}/billing`}>← Billing</Link></p>
      <h1>GST report</h1>
      <div className="actions">
        <label className="field"><span>From</span>
          <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        </label>
        <label className="field"><span>To</span>
          <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </label>
        {(branches.data?.length ?? 0) > 1 && (
          <label className="field"><span>Branch</span>
            <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches</option>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        <button type="button" onClick={download} disabled={!report.data}>Download for the accountant (CSV)</button>
      </div>
      {error !== null && <ErrorMessage error={error} />}
      {report.isPending && <p>Loading…</p>}
      {report.isError && <ErrorMessage error={report.error} />}
      {report.data && (
        <>
          <GstWarning rates={report.data.gstConfirmed} />
          {report.data.rows.length === 0 ? <p>No invoices or credit notes in that period.</p> : (
            <table aria-label="GST report">
              <thead><tr><th>Document</th><th>Date</th><th>Branch</th><th>Type</th><th>HSN or SAC</th><th>Rate</th><th>Taxable value</th><th>CGST</th><th>SGST</th><th>Total</th></tr></thead>
              <tbody>
                {report.data.rows.map((r, n) => (
                  <tr key={n}>
                    <td>{r.document === 'invoice' ? r.number : `${r.number} (credit note for ${r.invoiceNumber})`}</td>
                    <td>{formatDate(r.date)}</td>
                    <td>{r.branch}</td>
                    <td>{DOCUMENT_TYPE_LABELS[r.documentType]}</td>
                    <td>{r.hsnSac}</td>
                    <td>{rateText(r.gstRateBp)}</td>
                    <td>{formatRupees(r.taxablePaise)}</td>
                    <td>{formatRupees(r.cgstPaise)}</td>
                    <td>{formatRupees(r.sgstPaise)}</td>
                    <td>{formatRupees(r.totalPaise)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><th colSpan={6}>Total</th><th>{formatRupees(totals.taxable)}</th><th>{formatRupees(totals.cgst)}</th><th>{formatRupees(totals.sgst)}</th><th>{formatRupees(totals.total)}</th></tr>
              </tfoot>
            </table>
          )}
        </>
      )}
    </main>
  );
}
