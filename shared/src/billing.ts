// Billing (clinic suite step 4, migration 050). Money is in paise (100 paise = 1 rupee), always whole
// numbers. Prices on the price list include GST. GST rates are placeholders until the practice's
// chartered accountant confirms them (gst_rates.confirmed); the app says so wherever it shows GST.

export const BILLING_KINDS = ['consultation', 'therapy', 'medicine', 'package', 'other'] as const;
export type BillingKind = (typeof BILLING_KINDS)[number];

export const BILLING_KIND_LABELS: Record<BillingKind, string> = {
  consultation: 'Consultation',
  therapy: 'Therapy',
  medicine: 'Medicine',
  package: 'Package',
  other: 'Other',
};

export const PAYMENT_METHODS = ['cash', 'upi', 'card'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = { cash: 'Cash', upi: 'UPI', card: 'Card' };

export type DocumentType = 'tax_invoice' | 'bill_of_supply';
export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = { tax_invoice: 'Tax invoice', bill_of_supply: 'Bill of supply' };

export const GST_NOT_CONFIRMED =
  'GST rates are placeholders that the practice\'s accountant has not confirmed yet. Do not use these figures for GST returns.';

export interface LineAmounts {
  taxable: number;
  cgst: number;
  sgst: number;
  total: number;
}

/**
 * The amounts of a line whose price includes GST at `rateBp` basis points (500 = 5%). Exactly the
 * database's line_amounts() (migration 050): taxable value rounded half up to the paisa, the odd
 * paisa of GST to CGST. Checked against docs/billing/gst-worked-examples.json.
 */
export function lineAmounts(quantity: number, unitPrice: number, discount: number, rateBp: number): LineAmounts {
  const total = quantity * unitPrice - discount;
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('A discount cannot be more than the line\'s price');
  const d = BigInt(10000 + rateBp);
  // BigInt, so large amounts never lose a paisa to floating point (same whole-number division as SQL).
  const taxable = rateBp === 0 ? total : Number((2n * BigInt(total) * 10000n + d) / (2n * d));
  const tax = total - taxable;
  const sgst = Math.floor(tax / 2);
  return { taxable, cgst: tax - sgst, sgst, total };
}

/** "₹1,234.50" in the Indian way of grouping digits (lakh, crore). */
export function formatRupees(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100).toString();
  const p = (abs % 100).toString().padStart(2, '0');
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${sign}₹${rest ? `${rest},${last3}` : last3}.${p}`;
}

/** "1234.50" for a money box or a CSV file (no symbol, no grouping). */
export function rupeesText(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${(abs % 100).toString().padStart(2, '0')}`;
}

/** Read "1,234.5" or "1234.50" as paise; null when it is not an amount with at most two decimals. */
export function parseRupees(text: string): number | null {
  const t = text.replace(/[₹,\s]/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export interface GstRate {
  category: BillingKind;
  validFrom: string;
  rateBp: number;
  hsnSac: string;
  description: string;
  confirmed: boolean;
}

export interface BillingItem {
  id: string;
  kind: BillingKind;
  name: string;
  medicineId: string | null;
  pricePaise: number;
  sessions: number | null;
  active: boolean;
}

export interface BillingItemList {
  items: BillingItem[];
  rates: GstRate[];
}

export interface BillingItemInput {
  kind: BillingKind;
  name?: string;
  medicineId?: string | null;
  pricePaise: number;
  sessions?: number | null;
}

export interface BillingItemEdit {
  name?: string;
  pricePaise?: number;
  sessions?: number | null;
  active?: boolean;
}

/** Something a patient can be billed for at a branch and has not been billed for yet. */
export interface Billable {
  source: 'appointment' | 'dispensed';
  appointmentId: string | null;
  day: string;
  appointmentKind: string | null;
  visitId: string | null;
  prescriptionItem: number | null;
  medicineId: string | null;
  medicine: string | null;
  quantity: number;
  /** For medicine: its price list item, if it has one. */
  itemId: string | null;
}

export interface BillableList {
  patientId: string;
  patientCode: string;
  branchId: string;
  billable: Billable[];
}

export interface InvoiceLineInput {
  itemId: string;
  quantity?: number;
  discountPaise?: number;
  appointmentId?: string | null;
  visitId?: string | null;
  prescriptionItem?: number | null;
}

export interface NewInvoice {
  branchId: string;
  patientId: string;
  lines: InvoiceLineInput[];
  note?: string | null;
}

export interface InvoiceLine {
  position: number;
  kind: BillingKind;
  description: string;
  quantity: number;
  unitPricePaise: number;
  discountPaise: number;
  gstRateBp: number;
  hsnSac: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  totalPaise: number;
  sessions: number | null;
  appointmentId: string | null;
  visitId: string | null;
  prescriptionItem: number | null;
  /** The credit note that cancelled this line, if any. */
  creditNoteId: string | null;
}

export interface CreditNote {
  id: string;
  number: string;
  noteDate: string;
  reason: string;
  totalPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  issuedBy: string;
  issuedAt: string;
}

export interface Payment {
  id: string;
  kind: 'payment' | 'refund';
  method: PaymentMethod;
  amountPaise: number;
  reference: string | null;
  note: string | null;
  receivedBy: string;
  receivedAt: string;
}

export interface InvoiceSummary {
  id: string;
  number: string;
  invoiceDate: string;
  branchId: string;
  patientId: string;
  patientCode: string;
  documentType: DocumentType;
  totalPaise: number;
  creditedPaise: number;
  paidPaise: number;
  refundedPaise: number;
  /** What is still to be paid (negative when money is owed back to the patient). */
  duePaise: number;
}

export interface InvoiceList {
  from: string;
  to: string;
  invoices: InvoiceSummary[];
}

export interface Invoice extends InvoiceSummary {
  financialYear: string;
  branchName: string;
  gstin: string | null;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  note: string | null;
  issuedBy: string;
  issuedAt: string;
  /** The patient's name, only for people who may see identity details (admins, practitioners, front desk). */
  patientName: string | null;
  /** False while any GST rate on it is a placeholder the accountant has not confirmed. */
  gstConfirmed: boolean;
  lines: InvoiceLine[];
  creditNotes: CreditNote[];
  payments: Payment[];
}

export interface PaymentInput {
  method: PaymentMethod;
  amountPaise: number;
  reference?: string | null;
  note?: string | null;
}

export interface CreditNoteInput {
  /** Line positions to cancel; leave out for every line not yet credited. */
  positions?: number[];
  reason: string;
}

export interface GstReportRow {
  document: 'invoice' | 'credit_note';
  number: string;
  date: string;
  branch: string;
  gstin: string | null;
  documentType: DocumentType;
  invoiceNumber: string;
  hsnSac: string;
  gstRateBp: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  totalPaise: number;
}

export interface GstReport {
  from: string;
  to: string;
  gstConfirmed: boolean;
  rows: GstReportRow[];
}
