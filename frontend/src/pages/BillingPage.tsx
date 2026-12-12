// Billing: the invoices of a branch, a new invoice for a patient (from appointments they came to,
// medicine dispensed to them, and the price list), and one invoice with its payments. Payments are
// recorded by hand (cash, UPI or card); nothing here takes money. Issued invoices never change: an
// admin puts a mistake right with a credit note. Admins, practitioners, front desk and pharmacists bill.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BILLING_KIND_LABELS, DOCUMENT_TYPE_LABELS, PAYMENT_METHODS, PAYMENT_METHOD_LABELS, can, formatRupees, lineAmounts, parseRupees,
  type Billable, type BillableList, type BillingItem, type Invoice, type InvoiceList, type PaymentMethod,
} from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, formatDate, formatDateTime, useCurrentPractice } from '../ui.tsx';
import { useBranches } from './BranchesPage.tsx';
import { GstWarning, rateText, usePriceList } from './PriceListPage.tsx';
import { patientByCode } from '../schedule.ts';
import { useNames } from '../session.ts';

const APPOINTMENT_KIND_LABELS: Record<string, string> = {
  in_clinic: 'Consultation', video: 'Video consultation', new_patient: 'New patient consultation', therapy: 'Therapy',
};

function NotForYou() {
  return <main className="narrow"><h1>Billing</h1><p>Billing is for admins, practitioners, front desk and pharmacists only.</p></main>;
}

export function BillingPage() {
  const { practice, loading } = useCurrentPractice();
  const { invoiceId } = useParams();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'bill')) return <NotForYou />;
  const admin = can(practice.roles, 'manageBilling');
  return invoiceId ? <InvoiceView orgId={practice.id} invoiceId={invoiceId} admin={admin} /> : <Invoices orgId={practice.id} admin={admin} />;
}

export function NewInvoicePage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'bill')) return <NotForYou />;
  return <NewInvoice orgId={practice.id} />;
}

function BranchChoice({ orgId, value, onChange, all }: { orgId: string; value: string; onChange: (id: string) => void; all?: boolean }) {
  const branches = useBranches(orgId);
  const open = branches.data?.filter((b) => b.status === 'active') ?? [];
  if (open.length < 2 && !all) return null;
  if ((branches.data?.length ?? 0) < 2) return null;
  return (
    <label className="field">
      <span>Branch</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {all && <option value="">All branches</option>}
        {(all ? branches.data ?? [] : open).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
}

// ---- the list -----------------------------------------------------------------------------------------

function Invoices({ orgId, admin }: { orgId: string; admin: boolean }) {
  const [branchId, setBranchId] = useState('');
  const list = useQuery({
    queryKey: ['invoices', orgId, branchId],
    queryFn: () => api<InvoiceList>(`/api/practices/${orgId}/invoices${branchId ? `?branchId=${branchId}` : ''}`),
  });
  return (
    <main>
      <h1>Billing</h1>
      <p className="actions">
        <Link to={`/practices/${orgId}/billing/new`}>New invoice</Link>
        <Link to={`/practices/${orgId}/price-list`}>Price list</Link>
        {admin && <Link to={`/practices/${orgId}/gst-report`}>GST report</Link>}
      </p>
      <BranchChoice orgId={orgId} value={branchId} onChange={setBranchId} all />
      {list.isPending && <p>Loading…</p>}
      {list.isError && <ErrorMessage error={list.error} />}
      {list.data && (
        <section aria-label="Invoices">
          <p className="muted">Invoices from {formatDate(list.data.from)} to {formatDate(list.data.to)}, newest first.</p>
          {list.data.invoices.length === 0 ? <p>No invoices in that time.</p> : (
            <table aria-label="Invoices">
              <thead><tr><th>Number</th><th>Date</th><th>Patient</th><th>Total</th><th>Paid</th><th>Due</th></tr></thead>
              <tbody>
                {list.data.invoices.map((i) => (
                  <tr key={i.id}>
                    <td><Link to={`/practices/${orgId}/billing/invoices/${i.id}`}>{i.number}</Link></td>
                    <td>{formatDate(i.invoiceDate)}</td>
                    <td>{i.patientCode}</td>
                    <td>{formatRupees(i.totalPaise - i.creditedPaise)}</td>
                    <td>{formatRupees(i.paidPaise - i.refundedPaise)}</td>
                    <td>{dueText(i.duePaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </main>
  );
}

function dueText(due: number): string {
  if (due === 0) return 'Paid';
  return due > 0 ? formatRupees(due) : `${formatRupees(-due)} to refund`;
}

// ---- a new invoice ------------------------------------------------------------------------------------

interface Draft {
  key: string;
  item: BillingItem;
  quantity: number;
  maxQuantity: number;
  discount: string;
  label: string;
  appointmentId?: string;
  visitId?: string;
  prescriptionItem?: number;
}

function billableKey(b: Billable): string {
  return b.source === 'appointment' ? `a:${b.appointmentId}` : `d:${b.visitId}:${b.prescriptionItem}`;
}

function NewInvoice({ orgId }: { orgId: string }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const branches = useBranches(orgId);
  const prices = usePriceList(orgId);
  const [code, setCode] = useState(params.get('patient') ?? '');
  const [patient, setPatient] = useState<{ id: string; code: string } | null>(null);
  const [chosen, setChosen] = useState('');
  const [lines, setLines] = useState<Draft[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const open = branches.data?.filter((b) => b.status === 'active') ?? [];
  const branchId = chosen || open[0]?.id || '';
  const branch = open.find((b) => b.id === branchId);
  const billable = useQuery({
    queryKey: ['billable', orgId, patient?.id, branchId],
    queryFn: () => api<BillableList>(`/api/practices/${orgId}/patients/${patient!.id}/billable?branchId=${branchId}`),
    enabled: !!patient && !!branchId,
  });

  async function find(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      setPatient(await patientByCode(orgId, code));
      setLines([]);
    } catch (err) {
      setError(err);
    }
  }

  if (branches.isPending || prices.isPending) return <p>Loading…</p>;
  if (branches.isError) return <ErrorMessage error={branches.error} />;
  if (prices.isError) return <ErrorMessage error={prices.error} />;
  const items = prices.data.items;
  const rateOf = (kind: string) => (branch?.gstin ? prices.data.rates.find((r) => r.category === kind)?.rateBp ?? 0 : 0);
  const add = (d: Draft) => setLines((ls) => (ls.some((l) => l.key === d.key) ? ls : [...ls, d]));
  const change = (key: string, patch: Partial<Draft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const preview = lines.map((l) => {
    const discount = l.discount.trim() ? parseRupees(l.discount) : 0;
    let amounts = null;
    try {
      amounts = discount === null ? null : lineAmounts(l.quantity, l.item.pricePaise, discount, rateOf(l.item.kind));
    } catch { /* discount more than the price; the server says so too */ }
    return { line: l, discount, amounts };
  });
  const valid = preview.length > 0 && preview.every((p) => p.amounts !== null && p.line.quantity >= 1);
  const sum = (f: 'taxable' | 'cgst' | 'sgst' | 'total') => preview.reduce((s, p) => s + (p.amounts?.[f] ?? 0), 0);

  async function issue() {
    setError(null);
    setBusy(true);
    try {
      const inv = await api<Invoice>(`/api/practices/${orgId}/invoices`, {
        method: 'POST',
        body: {
          branchId, patientId: patient!.id, note: note.trim() || null,
          lines: preview.map(({ line: l, discount }) => ({
            itemId: l.item.id, quantity: l.quantity, discountPaise: discount ?? 0,
            ...(l.appointmentId ? { appointmentId: l.appointmentId } : {}),
            ...(l.visitId ? { visitId: l.visitId, prescriptionItem: l.prescriptionItem } : {}),
          })),
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['invoices', orgId] });
      await queryClient.invalidateQueries({ queryKey: ['billable', orgId] });
      navigate(`/practices/${orgId}/billing/invoices/${inv.id}`, { state: { issued: true } });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <p><Link to={`/practices/${orgId}/billing`}>← Billing</Link></p>
      <h1>New invoice</h1>
      <GstWarning rates={prices.data.rates} />
      <form className="card actions" onSubmit={find} aria-label="Find the patient">
        <label className="field"><span>Patient code</span>
          <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="For example P001" autoComplete="off" />
        </label>
        <button type="submit" disabled={!code.trim()}>Find</button>
        <BranchChoice orgId={orgId} value={branchId} onChange={(id) => { setChosen(id); setLines([]); }} />
      </form>
      {branch && !branch.gstin && <p className="muted">{branch.name} has no GSTIN, so this will be a bill of supply with no GST.</p>}
      {patient && (
        <>
          <section className="card" aria-label="To bill">
            <h2>To bill for {patient.code}</h2>
            {billable.isPending && <p>Loading…</p>}
            {billable.isError && <ErrorMessage error={billable.error} />}
            {billable.data && (billable.data.billable.length === 0
              ? <p className="muted">No unbilled appointments or dispensed medicine at this branch.</p>
              : (
                <ul className="medicines">
                  {billable.data.billable.map((b) => (
                    <BillableRow key={billableKey(b)} b={b} items={items} added={lines.some((l) => l.key === billableKey(b))} onAdd={add} />
                  ))}
                </ul>
              ))}
            <OtherItem items={items} onAdd={add} />
          </section>
          {lines.length > 0 && (
            <section className="card" aria-label="Invoice preview">
              <h2>Invoice preview</h2>
              <table>
                <thead><tr><th>Item</th><th>Quantity</th><th>Price each</th><th>Discount (₹)</th><th>GST</th><th>Amount</th><th></th></tr></thead>
                <tbody>
                  {preview.map(({ line: l, amounts }) => (
                    <tr key={l.key}>
                      <td>{l.label}</td>
                      <td>
                        <input aria-label={`Quantity of ${l.label}`} type="number" min={1} max={l.maxQuantity} step={1} value={l.quantity}
                          disabled={l.maxQuantity === 1} onChange={(e) => change(l.key, { quantity: Number(e.target.value) })} />
                      </td>
                      <td>{formatRupees(l.item.pricePaise)}</td>
                      <td><input aria-label={`Discount on ${l.label} in rupees`} inputMode="decimal" value={l.discount} onChange={(e) => change(l.key, { discount: e.target.value })} /></td>
                      <td>{rateText(rateOf(l.item.kind))}</td>
                      <td>{amounts ? formatRupees(amounts.total) : 'Check the discount'}</td>
                      <td><button type="button" aria-label={`Remove ${l.label}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>Remove</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                Taxable value {formatRupees(sum('taxable'))} · CGST {formatRupees(sum('cgst'))} · SGST {formatRupees(sum('sgst'))}
                {' · '}<strong>Total {formatRupees(sum('total'))}</strong>
              </p>
              <label className="field"><span>Note on the invoice (optional)</span>
                <input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <p className="muted">Once issued, an invoice cannot be changed. Check it first.</p>
              <button type="button" className="primary" disabled={!valid || busy} onClick={issue}>Issue invoice</button>
            </section>
          )}
        </>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </main>
  );
}

function BillableRow({ b, items, added, onAdd }: { b: Billable; items: BillingItem[]; added: boolean; onAdd: (d: Draft) => void }) {
  const kind = b.appointmentKind === 'therapy' ? 'therapy' : 'consultation';
  const choices = b.source === 'appointment' ? items.filter((i) => i.kind === kind) : items.filter((i) => i.id === b.itemId);
  const [itemId, setItemId] = useState(choices[0]?.id ?? '');
  const item = choices.find((i) => i.id === itemId);
  const what = b.source === 'appointment'
    ? `${APPOINTMENT_KIND_LABELS[b.appointmentKind ?? ''] ?? 'Appointment'} on ${formatDate(b.day)}`
    : `${b.medicine}: ${b.quantity} dispensed on ${formatDate(b.day)}, not yet billed`;
  return (
    <li>
      {what}{' '}
      {choices.length === 0 ? (
        <span className="muted">
          {b.source === 'appointment' ? `No ${BILLING_KIND_LABELS[kind].toLowerCase()} on the price list yet.` : 'Not on the price list yet.'} An admin adds it on the Price list page.
        </span>
      ) : (
        <>
          {choices.length > 1 && (
            <select aria-label={`Price list item for ${what}`} value={itemId} onChange={(e) => setItemId(e.target.value)}>
              {choices.map((i) => <option key={i.id} value={i.id}>{i.name} ({formatRupees(i.pricePaise)})</option>)}
            </select>
          )}{' '}
          <button type="button" disabled={added || !item} aria-label={`Add ${what}`} onClick={() => onAdd(b.source === 'appointment'
            ? { key: billableKey(b), item: item!, quantity: 1, maxQuantity: 1, discount: '', label: `${item!.name}, ${formatDate(b.day)}`, appointmentId: b.appointmentId! }
            : { key: billableKey(b), item: item!, quantity: b.quantity, maxQuantity: b.quantity, discount: '', label: item!.name,
                visitId: b.visitId!, prescriptionItem: b.prescriptionItem! })}>
            {added ? 'Added' : 'Add'}
          </button>
        </>
      )}
    </li>
  );
}

/** Packages and other items, or a consultation or therapy not tied to an appointment. */
function OtherItem({ items, onAdd }: { items: BillingItem[]; onAdd: (d: Draft) => void }) {
  const choices = items.filter((i) => i.kind !== 'medicine');
  const [itemId, setItemId] = useState('');
  const [count, setCount] = useState(0);
  const item = choices.find((i) => i.id === itemId);
  if (choices.length === 0) return null;
  return (
    <div className="actions">
      <label className="field"><span>Add from the price list</span>
        <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
          <option value="">Choose an item</option>
          {choices.map((i) => (
            <option key={i.id} value={i.id}>
              {BILLING_KIND_LABELS[i.kind]}: {i.name}{i.sessions ? `, ${i.sessions} sessions` : ''} ({formatRupees(i.pricePaise)})
            </option>
          ))}
        </select>
      </label>
      <button type="button" disabled={!item} onClick={() => {
        setCount(count + 1);
        onAdd({ key: `i:${item!.id}:${count}`, item: item!, quantity: 1, maxQuantity: 10000, discount: '', label: item!.name });
      }}>Add item</button>
    </div>
  );
}

// ---- one invoice --------------------------------------------------------------------------------------

function InvoiceView({ orgId, invoiceId, admin }: { orgId: string; invoiceId: string; admin: boolean }) {
  const queryClient = useQueryClient();
  const names = useNames(orgId);
  const [message, setMessage] = useState<string | null>(null);
  const key = ['invoice', orgId, invoiceId];
  const r = useQuery({ queryKey: key, queryFn: () => api<Invoice>(`/api/practices/${orgId}/invoices/${invoiceId}`) });
  const done = async (inv: Invoice, text: string) => {
    queryClient.setQueryData(key, inv);
    setMessage(text);
    await queryClient.invalidateQueries({ queryKey: ['invoices', orgId] });
  };
  if (r.isPending) return <p>Loading…</p>;
  if (r.isError) return <ErrorMessage error={r.error} />;
  const inv = r.data;
  const credited = new Map(inv.creditNotes.map((c) => [c.id, c.number]));
  const open = inv.lines.filter((l) => !l.creditNoteId);
  return (
    <main className="invoice">
      <p className="no-print"><Link to={`/practices/${orgId}/billing`}>← Billing</Link></p>
      <h1>{DOCUMENT_TYPE_LABELS[inv.documentType]} {inv.number}</h1>
      <GstWarning rates={inv.gstConfirmed} />
      {message && <p className="card no-print" role="status">{message}</p>}
      <p>
        {formatDate(inv.invoiceDate)} · {inv.branchName}{inv.gstin && <> · GSTIN {inv.gstin}</>}<br />
        Patient {inv.patientCode}{inv.patientName && <> · {inv.patientName}</>}
      </p>
      <table aria-label="Invoice lines">
        <thead><tr><th>Item</th><th>HSN or SAC</th><th>Quantity</th><th>Price each</th><th>Discount</th><th>Taxable value</th><th>GST</th><th>CGST</th><th>SGST</th><th>Amount</th></tr></thead>
        <tbody>
          {inv.lines.map((l) => (
            <tr key={l.position}>
              <td>
                {l.description}{l.sessions ? `, ${l.sessions} sessions` : ''}
                {l.creditNoteId && <span className="muted"> (cancelled by credit note {credited.get(l.creditNoteId)})</span>}
              </td>
              <td>{l.hsnSac}</td>
              <td>{l.quantity}</td>
              <td>{formatRupees(l.unitPricePaise)}</td>
              <td>{l.discountPaise ? formatRupees(l.discountPaise) : ''}</td>
              <td>{formatRupees(l.taxablePaise)}</td>
              <td>{rateText(l.gstRateBp)}</td>
              <td>{formatRupees(l.cgstPaise)}</td>
              <td>{formatRupees(l.sgstPaise)}</td>
              <td>{formatRupees(l.totalPaise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th colSpan={5}>Total</th><th>{formatRupees(inv.taxablePaise)}</th><th></th><th>{formatRupees(inv.cgstPaise)}</th><th>{formatRupees(inv.sgstPaise)}</th><th>{formatRupees(inv.totalPaise)}</th></tr>
        </tfoot>
      </table>
      {inv.note && <p>{inv.note}</p>}
      <p className="muted">Issued by {names(inv.issuedBy)} on {formatDateTime(inv.issuedAt)}.</p>
      <p className="no-print"><button type="button" onClick={() => window.print()}>Print</button></p>

      <section className="card" aria-label="Payments">
        <h2>Payments</h2>
        <p>
          Total {formatRupees(inv.totalPaise)}
          {inv.creditedPaise > 0 && <> · credited {formatRupees(inv.creditedPaise)}</>}
          {' '}· paid {formatRupees(inv.paidPaise)}
          {inv.refundedPaise > 0 && <> · refunded {formatRupees(inv.refundedPaise)}</>}
          {' '}· <strong>{inv.duePaise === 0 ? 'Nothing due' : inv.duePaise > 0 ? `Due ${formatRupees(inv.duePaise)}` : `${formatRupees(-inv.duePaise)} to refund`}</strong>
        </p>
        {inv.payments.length > 0 && (
          <table>
            <thead><tr><th>When</th><th>What</th><th>How</th><th>Amount</th><th>Reference or note</th><th>By</th></tr></thead>
            <tbody>
              {inv.payments.map((p) => (
                <tr key={p.id}>
                  <td>{formatDateTime(p.receivedAt)}</td>
                  <td>{p.kind === 'payment' ? 'Payment' : 'Refund'}</td>
                  <td>{PAYMENT_METHOD_LABELS[p.method as PaymentMethod]}</td>
                  <td>{formatRupees(p.amountPaise)}</td>
                  <td>{[p.reference, p.note].filter(Boolean).join('. ')}</td>
                  <td>{names(p.receivedBy)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {inv.duePaise > 0 && <MoneyForm orgId={orgId} inv={inv} kind="payment" onDone={done} />}
        {admin && inv.duePaise < 0 && <MoneyForm orgId={orgId} inv={inv} kind="refund" onDone={done} />}
      </section>

      {(inv.creditNotes.length > 0 || (admin && open.length > 0)) && (
        <section className="card" aria-label="Credit notes">
          <h2>Credit notes</h2>
          {inv.creditNotes.map((c) => (
            <p key={c.id}>{c.number} · {formatDate(c.noteDate)} · {formatRupees(c.totalPaise)} · {c.reason} · by {names(c.issuedBy)}</p>
          ))}
          {admin && open.length > 0 && <CreditNoteForm orgId={orgId} inv={inv} onDone={done} />}
        </section>
      )}
    </main>
  );
}

function MoneyForm({ orgId, inv, kind, onDone }: { orgId: string; inv: Invoice; kind: 'payment' | 'refund'; onDone: (i: Invoice, text: string) => Promise<void> }) {
  const outstanding = Math.abs(inv.duePaise);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const paise = parseRupees(amount);
  const refund = kind === 'refund';
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result = await api<Invoice>(`/api/practices/${orgId}/invoices/${inv.id}/${refund ? 'refunds' : 'payments'}`, {
        method: 'POST', body: { method, amountPaise: paise, reference: reference.trim() || null, note: note.trim() || (refund ? '' : null) },
      });
      setAmount(''); setReference(''); setNote('');
      await onDone(result, `${refund ? 'Recorded a refund' : 'Recorded a payment'} of ${formatRupees(paise!)} by ${PAYMENT_METHOD_LABELS[method]}.`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} aria-label={refund ? 'Record a refund' : 'Record a payment'} className="no-print">
      <h3>{refund ? 'Record a refund' : 'Record a payment'}</h3>
      <div className="actions">
        <label className="field"><span>Amount in rupees</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={formatRupees(outstanding).slice(1)} />
        </label>
        <label className="field"><span>How</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
          </select>
        </label>
        <label className="field"><span>Reference (optional)</span>
          <input maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UPI or card slip reference" />
        </label>
        {refund && (
          <label className="field"><span>Why</span>
            <input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        )}
      </div>
      <p className="muted">Record money already received{refund ? ' or paid back' : ''}. Never enter a full card number.</p>
      <button type="submit" className="primary" disabled={busy || paise === null || paise <= 0 || paise > outstanding || (refund && !note.trim())}>
        {refund ? 'Record refund' : 'Record payment'}
      </button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}

function CreditNoteForm({ orgId, inv, onDone }: { orgId: string; inv: Invoice; onDone: (i: Invoice, text: string) => Promise<void> }) {
  const [positions, setPositions] = useState<number[]>([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const open = inv.lines.filter((l) => !l.creditNoteId);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const result = await api<Invoice>(`/api/practices/${orgId}/invoices/${inv.id}/credit-notes`, {
        method: 'POST', body: { positions, reason: reason.trim() },
      });
      setPositions([]); setReason('');
      await onDone(result, `Issued credit note ${result.creditNotes.at(-1)?.number ?? ''}.`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form onSubmit={submit} aria-label="Issue a credit note" className="no-print">
      <h3>Issue a credit note</h3>
      <p className="muted">A credit note cancels whole lines. Use it for a mistake or for something returned; then record any refund.</p>
      {open.map((l) => (
        <label key={l.position} className="check">
          <input type="checkbox" checked={positions.includes(l.position)}
            onChange={(e) => setPositions(e.target.checked ? [...positions, l.position] : positions.filter((p) => p !== l.position))} />
          {' '}{l.description} ({formatRupees(l.totalPaise)})
        </label>
      ))}
      <label className="field"><span>Why</span>
        <input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <button type="submit" disabled={positions.length === 0 || !reason.trim()}>Issue credit note</button>
      {error !== null && <ErrorMessage error={error} />}
    </form>
  );
}
