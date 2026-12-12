// Billing (clinic suite step 4, migration 050). Invoices are built from appointments the patient came
// to, medicines dispensed from verified prescriptions, packages and other price list items. Issued
// invoices are never changed: mistakes are put right with credit notes. Payments by cash, UPI or card
// are recorded by hand (there is no payment gateway). The database functions do every check and all
// the arithmetic; this file gives clean answers and shapes the replies.
//
// GST rates are placeholders until the practice's accountant confirms them; every invoice and the GST
// report say whether the rates they use are confirmed.
import type { FastifyInstance } from 'fastify';
import {
  allowed, inPractice, logAccess, requireAbility, requirePatient, type PracticeContext,
} from '../practice.ts';
import { HttpError, notFound } from '../errors.ts';
import { patientParams, practiceParams, uuid } from './schemas.ts';
import {
  BILLING_KINDS, PAYMENT_METHODS, rupeesText,
  type BillableList, type BillingItem, type BillingItemEdit, type BillingItemInput, type BillingItemList,
  type CreditNoteInput, type GstRate, type GstReport, type GstReportRow, type Invoice, type InvoiceList,
  type InvoiceSummary, type NewInvoice, type PaymentInput,
} from '@practice/shared';

const BILLERS_ONLY = 'Billing is for admins, practitioners, front desk and pharmacists only.';
const ADMINS_ONLY = 'Only admins can do this.';
const MAX_DAYS = 400;

const str = { type: 'string' } as const;
const strOrNull = { type: ['string', 'null'] } as const;
const int = { type: 'integer' } as const;
const intOrNull = { type: ['integer', 'null'] } as const;
const money = { type: 'number' } as const;
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;

const rateSchema = {
  type: 'object', additionalProperties: false,
  required: ['category', 'validFrom', 'rateBp', 'hsnSac', 'description', 'confirmed'],
  properties: { category: str, validFrom: str, rateBp: int, hsnSac: str, description: str, confirmed: { type: 'boolean' } },
} as const;
const itemSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'kind', 'name', 'medicineId', 'pricePaise', 'sessions', 'active'],
  properties: {
    id: str, kind: str, name: str, medicineId: strOrNull, pricePaise: money, sessions: intOrNull, active: { type: 'boolean' },
  },
} as const;
const summaryProps = {
  id: str, number: str, invoiceDate: str, branchId: str, patientId: str, patientCode: str, documentType: str,
  totalPaise: money, creditedPaise: money, paidPaise: money, refundedPaise: money, duePaise: money,
} as const;
const summarySchema = {
  type: 'object', additionalProperties: false, required: Object.keys(summaryProps), properties: summaryProps,
} as const;
const lineProps = {
  position: int, kind: str, description: str, quantity: int, unitPricePaise: money, discountPaise: money, gstRateBp: int,
  hsnSac: str, taxablePaise: money, cgstPaise: money, sgstPaise: money, totalPaise: money, sessions: intOrNull,
  appointmentId: strOrNull, visitId: strOrNull, prescriptionItem: intOrNull, creditNoteId: strOrNull,
} as const;
const creditProps = {
  id: str, number: str, noteDate: str, reason: str, totalPaise: money, taxablePaise: money, cgstPaise: money,
  sgstPaise: money, issuedBy: str, issuedAt: { type: 'string', format: 'date-time' },
} as const;
const paymentProps = {
  id: str, kind: str, method: str, amountPaise: money, reference: strOrNull, note: strOrNull, receivedBy: str,
  receivedAt: { type: 'string', format: 'date-time' },
} as const;
const invoiceProps = {
  ...summaryProps, financialYear: str, branchName: str, gstin: strOrNull, taxablePaise: money, cgstPaise: money,
  sgstPaise: money, note: strOrNull, issuedBy: str, issuedAt: { type: 'string', format: 'date-time' },
  patientName: strOrNull, gstConfirmed: { type: 'boolean' },
  lines: { type: 'array', items: { type: 'object', additionalProperties: false, required: Object.keys(lineProps), properties: lineProps } },
  creditNotes: { type: 'array', items: { type: 'object', additionalProperties: false, required: Object.keys(creditProps), properties: creditProps } },
  payments: { type: 'array', items: { type: 'object', additionalProperties: false, required: Object.keys(paymentProps), properties: paymentProps } },
} as const;
const invoiceSchema = {
  type: 'object', additionalProperties: false, required: Object.keys(invoiceProps), properties: invoiceProps,
} as const;

const invoiceParams = {
  type: 'object', required: ['orgId', 'invoiceId'], additionalProperties: false, properties: { orgId: uuid, invoiceId: uuid },
} as const;
const itemParams = {
  type: 'object', required: ['orgId', 'itemId'], additionalProperties: false, properties: { orgId: uuid, itemId: uuid },
} as const;
const nameText = { type: 'string', minLength: 1, maxLength: 120, pattern: '\\S' } as const;
const pricePaise = { type: 'integer', minimum: 0, maximum: 1000000000 } as const;
const sessions = { type: ['integer', 'null'], minimum: 1, maximum: 365 } as const;
const optionalText = { type: ['string', 'null'], maxLength: 500 } as const;

const ITEM_COLUMNS = `id, kind, name, medicine_id as "medicineId", price_paise::float8 as "pricePaise", sessions, active`;
const SUMMARY_COLUMNS = `
  i.id, i.number, to_char(i.invoice_date, 'YYYY-MM-DD') as "invoiceDate", i.branch_id as "branchId",
  i.patient_id as "patientId", p.code as "patientCode", i.document_type as "documentType",
  i.total_paise::float8 as "totalPaise", b.credited_paise::float8 as "creditedPaise", b.paid_paise::float8 as "paidPaise",
  b.refunded_paise::float8 as "refundedPaise",
  (i.total_paise - b.credited_paise - b.paid_paise + b.refunded_paise)::float8 as "duePaise"`;

async function rates(ctx: PracticeContext): Promise<GstRate[]> {
  const r = await ctx.tx.query<GstRate>(
    `select distinct on (category) category, to_char(valid_from, 'YYYY-MM-DD') as "validFrom", rate_bp as "rateBp",
            hsn_sac as "hsnSac", description, confirmed
       from gst_rates where valid_from <= today_in_india() order by category, valid_from desc`);
  return r.rows;
}

async function loadItem(ctx: PracticeContext, id: string): Promise<BillingItem> {
  const r = await ctx.tx.query<BillingItem>(`select ${ITEM_COLUMNS} from billing_items where id = $1 and org_id = $2`, [id, ctx.orgId]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}

async function requireBranch(ctx: PracticeContext, branchId: string): Promise<void> {
  const r = await ctx.tx.query('select 1 from branches where id = $1 and org_id = $2', [branchId, ctx.orgId]);
  if (r.rowCount !== 1) throw notFound();
}

/** One invoice with its lines, credit notes and payments. Logged as a view of the patient's billing. */
async function loadInvoice(ctx: PracticeContext, id: string): Promise<Invoice> {
  const h = await ctx.tx.query<Omit<Invoice, 'lines' | 'creditNotes' | 'payments' | 'patientName' | 'gstConfirmed'>>(
    `select ${SUMMARY_COLUMNS}, i.financial_year as "financialYear", br.name as "branchName", i.gstin,
            i.taxable_paise::float8 as "taxablePaise", i.cgst_paise::float8 as "cgstPaise", i.sgst_paise::float8 as "sgstPaise",
            i.note, i.issued_by as "issuedBy", i.issued_at as "issuedAt"
       from invoices i
       join invoice_balances b on b.invoice_id = i.id
       join patients p on p.id = i.patient_id
       join branches br on br.id = i.branch_id
      where i.id = $1 and i.org_id = $2`, [id, ctx.orgId]);
  const head = h.rows[0];
  if (!head) throw notFound();
  const lines = await ctx.tx.query<Invoice['lines'][number]>(
    `select l.position, l.kind, l.description, l.quantity, l.unit_price_paise::float8 as "unitPricePaise",
            l.discount_paise::float8 as "discountPaise", l.gst_rate_bp as "gstRateBp", l.hsn_sac as "hsnSac",
            l.taxable_paise::float8 as "taxablePaise", l.cgst_paise::float8 as "cgstPaise", l.sgst_paise::float8 as "sgstPaise",
            l.total_paise::float8 as "totalPaise", l.sessions, l.appointment_id as "appointmentId", l.visit_id as "visitId",
            l.prescription_item as "prescriptionItem", c.credit_note_id as "creditNoteId"
       from invoice_lines l left join credit_note_lines c on c.invoice_line_id = l.id
      where l.invoice_id = $1 order by l.position`, [id]);
  const credits = await ctx.tx.query<Invoice['creditNotes'][number]>(
    `select id, number, to_char(note_date, 'YYYY-MM-DD') as "noteDate", reason, total_paise::float8 as "totalPaise",
            taxable_paise::float8 as "taxablePaise", cgst_paise::float8 as "cgstPaise", sgst_paise::float8 as "sgstPaise",
            issued_by as "issuedBy", issued_at as "issuedAt"
       from credit_notes where invoice_id = $1 order by issued_at, number`, [id]);
  const payments = await ctx.tx.query<Invoice['payments'][number]>(
    `select id, kind, method, amount_paise::float8 as "amountPaise", reference, note, received_by as "receivedBy",
            received_at as "receivedAt"
       from payments where invoice_id = $1 order by received_at, id`, [id]);
  // GST is confirmed only if every rate used on the invoice's date is one the accountant confirmed.
  const confirmed = await ctx.tx.query<{ ok: boolean }>(
    `select coalesce(bool_and(r.confirmed), true) as ok
       from invoice_lines l join invoices i on i.id = l.invoice_id
       cross join lateral gst_rate_on(l.kind, i.invoice_date) r
      where l.invoice_id = $1`, [id]);
  let patientName: string | null = null;
  if (allowed(ctx, 'identity')) {
    const n = await ctx.tx.query<{ full_name: string }>(
      'select full_name from patient_identity where patient_id = $1 and org_id = $2', [head.patientId, ctx.orgId]);
    patientName = n.rows[0]?.full_name ?? null;
  }
  await logAccess(ctx, 'billing', { patientId: head.patientId, objectId: id, count: 1 });
  return {
    ...head, patientName, gstConfirmed: confirmed.rows[0]?.ok ?? true,
    lines: lines.rows, creditNotes: credits.rows, payments: payments.rows,
  };
}

function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v);
  // Quote everything; a leading = + - @ is prefixed so a spreadsheet never runs it as a formula.
  return `"${(/^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
}

export function gstReportCsv(report: GstReport): string {
  const head = ['Document', 'Number', 'Date', 'Branch', 'GSTIN', 'Type', 'Invoice number', 'HSN/SAC', 'GST rate %',
    'Taxable value', 'CGST', 'SGST', 'Total'];
  const rows = report.rows.map((r) => [
    r.document === 'invoice' ? 'Invoice' : 'Credit note', r.number, r.date, r.branch, r.gstin, r.documentType === 'tax_invoice'
      ? 'Tax invoice' : 'Bill of supply', r.invoiceNumber, r.hsnSac, (r.gstRateBp / 100).toFixed(2),
    rupeesText(r.taxablePaise), rupeesText(r.cgstPaise), rupeesText(r.sgstPaise), rupeesText(r.totalPaise)]);
  const note = report.gstConfirmed ? [] : [['GST rates in this report are placeholders not yet confirmed by an accountant']];
  return [...note, head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export async function billingRoutes(app: FastifyInstance) {
  // ---- price list ------------------------------------------------------------------------------------
  app.get<{ Params: { orgId: string }; Querystring: { includeRetired?: boolean } }>(
    '/api/practices/:orgId/billing-items',
    {
      schema: {
        params: practiceParams,
        querystring: { type: 'object', additionalProperties: false, properties: { includeRetired: { type: 'boolean', default: false } } },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['items', 'rates'],
            properties: { items: { type: 'array', items: itemSchema }, rates: { type: 'array', items: rateSchema } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<BillingItemList> => {
        requireAbility(ctx, 'bill', BILLERS_ONLY);
        const r = await ctx.tx.query<BillingItem>(
          `select ${ITEM_COLUMNS} from billing_items where org_id = $1 and (active or $2)
            order by array_position(array['consultation','therapy','medicine','package','other'], kind), lower(name)`,
          [ctx.orgId, request.query.includeRetired ?? false]);
        return { items: r.rows, rates: await rates(ctx) };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: BillingItemInput }>(
    '/api/practices/:orgId/billing-items',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['kind', 'pricePaise'],
          properties: {
            kind: { type: 'string', enum: [...BILLING_KINDS] }, name: { type: 'string', maxLength: 120 },
            medicineId: { type: ['string', 'null'], format: 'uuid' }, pricePaise, sessions,
          },
        },
        response: { 201: itemSchema },
      },
    },
    async (request, reply) => {
      const item = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageBilling', 'Only admins can change the price list.');
        const b = request.body;
        if (b.kind === 'medicine') {
          if (!b.medicineId) throw new HttpError(400, 'Choose the medicine from the practice\'s medicine list.');
          const m = await ctx.tx.query('select 1 from formulary where id = $1 and org_id = $2', [b.medicineId, ctx.orgId]);
          if (m.rowCount !== 1) throw new HttpError(400, 'Choose the medicine from the practice\'s medicine list.');
        } else {
          if (b.medicineId) throw new HttpError(400, 'Only a medicine names a medicine from the list.');
          if (!b.name?.trim()) throw new HttpError(400, 'Give the item a name.');
        }
        if (b.kind !== 'package' && b.sessions != null) throw new HttpError(400, 'Only a package has a number of sessions.');
        const r = await ctx.tx.query<{ id: string }>(
          `insert into billing_items(org_id, kind, name, medicine_id, price_paise, sessions)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [ctx.orgId, b.kind, b.name?.trim() ?? '', b.medicineId ?? null, b.pricePaise, b.sessions ?? null]);
        return loadItem(ctx, r.rows[0]!.id);
      });
      return reply.code(201).send(item);
    },
  );

  app.patch<{ Params: { orgId: string; itemId: string }; Body: BillingItemEdit }>(
    '/api/practices/:orgId/billing-items/:itemId',
    {
      schema: {
        params: itemParams,
        body: {
          type: 'object', additionalProperties: false, minProperties: 1,
          properties: { name: nameText, pricePaise, sessions, active: { type: 'boolean' } },
        },
        response: { 200: itemSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageBilling', 'Only admins can change the price list.');
        const cur = await loadItem(ctx, request.params.itemId);
        const b = request.body;
        if (cur.kind !== 'package' && b.sessions != null) throw new HttpError(400, 'Only a package has a number of sessions.');
        await ctx.tx.query(
          'update billing_items set name = $3, price_paise = $4, sessions = $5, active = $6 where id = $1 and org_id = $2',
          [cur.id, ctx.orgId, b.name ?? cur.name, b.pricePaise ?? cur.pricePaise,
           b.sessions === undefined ? cur.sessions : b.sessions, b.active ?? cur.active]);
        return loadItem(ctx, cur.id);
      }),
  );

  // ---- what a patient can be billed for ---------------------------------------------------------------
  app.get<{ Params: { orgId: string; patientId: string }; Querystring: { branchId: string } }>(
    '/api/practices/:orgId/patients/:patientId/billable',
    {
      schema: {
        params: patientParams,
        querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: { branchId: uuid } },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['patientId', 'patientCode', 'branchId', 'billable'],
            properties: {
              patientId: str, patientCode: str, branchId: str,
              billable: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false,
                  required: ['source', 'appointmentId', 'day', 'appointmentKind', 'visitId', 'prescriptionItem', 'medicineId',
                             'medicine', 'quantity', 'itemId'],
                  properties: {
                    source: str, appointmentId: strOrNull, day: str, appointmentKind: strOrNull, visitId: strOrNull,
                    prescriptionItem: intOrNull, medicineId: strOrNull, medicine: strOrNull, quantity: int, itemId: strOrNull,
                  },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<BillableList> => {
        requireAbility(ctx, 'bill', BILLERS_ONLY);
        const { patientId } = request.params;
        await requirePatient(ctx, patientId);
        await requireBranch(ctx, request.query.branchId);
        const code = await ctx.tx.query<{ code: string }>('select code from patients where id = $1', [patientId]);
        const r = await ctx.tx.query<BillableList['billable'][number]>(
          `select source, appointment_id as "appointmentId", to_char(day, 'YYYY-MM-DD') as day,
                  appointment_kind as "appointmentKind", visit_id as "visitId", prescription_item as "prescriptionItem",
                  medicine_id as "medicineId", medicine, quantity, item_id as "itemId"
             from billable_items($1, $2, $3)`, [ctx.orgId, patientId, request.query.branchId]);
        await logAccess(ctx, 'billing', { patientId, count: r.rows.length });
        return { patientId, patientCode: code.rows[0]!.code, branchId: request.query.branchId, billable: r.rows };
      }),
  );

  // ---- invoices ---------------------------------------------------------------------------------------
  app.get<{ Params: { orgId: string }; Querystring: { from?: string; to?: string; branchId?: string; patientId?: string } }>(
    '/api/practices/:orgId/invoices',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object', additionalProperties: false,
          properties: { from: date, to: date, branchId: uuid, patientId: uuid },
        },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['from', 'to', 'invoices'],
            properties: { from: str, to: str, invoices: { type: 'array', items: summarySchema } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<InvoiceList> => {
        requireAbility(ctx, 'bill', BILLERS_ONLY);
        const q = request.query;
        const d = await ctx.tx.query<{ from: string; to: string; days: number }>(
          `select to_char(f, 'YYYY-MM-DD') as "from", to_char(t, 'YYYY-MM-DD') as "to", t - f as days
             from (select coalesce($1::date, today_in_india() - 30) f, coalesce($2::date, today_in_india()) t) x`,
          [q.from ?? null, q.to ?? null]);
        const { from, to, days } = d.rows[0]!;
        if (days < 0 || days > MAX_DAYS) throw new HttpError(400, `Choose a period of up to ${MAX_DAYS} days.`);
        if (q.patientId) await requirePatient(ctx, q.patientId);
        const r = await ctx.tx.query<InvoiceSummary>(
          `select ${SUMMARY_COLUMNS}
             from invoices i join invoice_balances b on b.invoice_id = i.id join patients p on p.id = i.patient_id
            where i.org_id = $1 and i.invoice_date between $2 and $3
              and ($4::uuid is null or i.branch_id = $4) and ($5::uuid is null or i.patient_id = $5)
            order by i.issued_at desc limit 500`,
          [ctx.orgId, from, to, q.branchId ?? null, q.patientId ?? null]);
        await logAccess(ctx, 'billing', { patientId: q.patientId, count: r.rows.length });
        return { from, to, invoices: r.rows };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: NewInvoice }>(
    '/api/practices/:orgId/invoices',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['branchId', 'patientId', 'lines'],
          properties: {
            branchId: uuid, patientId: uuid, note: optionalText,
            lines: {
              type: 'array', minItems: 1, maxItems: 100,
              items: {
                type: 'object', additionalProperties: false, required: ['itemId'],
                properties: {
                  itemId: uuid, quantity: { type: 'integer', minimum: 1, maximum: 10000 },
                  discountPaise: { type: 'integer', minimum: 0, maximum: 10000000000 },
                  appointmentId: { type: ['string', 'null'], format: 'uuid' }, visitId: { type: ['string', 'null'], format: 'uuid' },
                  prescriptionItem: { type: ['integer', 'null'], minimum: 0, maximum: 999 },
                },
              },
            },
          },
        },
        response: { 201: invoiceSchema },
      },
    },
    async (request, reply) => {
      const invoice = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'bill', BILLERS_ONLY);
        const b = request.body;
        await requirePatient(ctx, b.patientId);
        await requireBranch(ctx, b.branchId);
        const lines = b.lines.map((l) => ({
          item: l.itemId, quantity: l.quantity ?? 1, discount: l.discountPaise ?? 0,
          appointment: l.appointmentId ?? null, visit: l.visitId ?? null, prescription_item: l.prescriptionItem ?? null,
        }));
        const r = await ctx.tx.query<{ id: string }>('select issue_invoice($1, $2, $3, $4::jsonb, $5) as id',
          [ctx.orgId, b.branchId, b.patientId, JSON.stringify(lines), b.note?.trim() || null]);
        return loadInvoice(ctx, r.rows[0]!.id);
      });
      return reply.code(201).send(invoice);
    },
  );

  app.get<{ Params: { orgId: string; invoiceId: string } }>(
    '/api/practices/:orgId/invoices/:invoiceId',
    { schema: { params: invoiceParams, response: { 200: invoiceSchema } } },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'bill', BILLERS_ONLY);
        return loadInvoice(ctx, request.params.invoiceId);
      }),
  );

  app.post<{ Params: { orgId: string; invoiceId: string }; Body: PaymentInput }>(
    '/api/practices/:orgId/invoices/:invoiceId/payments',
    {
      schema: {
        params: invoiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['method', 'amountPaise'],
          properties: {
            method: { type: 'string', enum: [...PAYMENT_METHODS] }, amountPaise: { type: 'integer', minimum: 1, maximum: 100000000000 },
            reference: { type: ['string', 'null'], maxLength: 60 }, note: optionalText,
          },
        },
        response: { 200: invoiceSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'bill', BILLERS_ONLY);
        const b = request.body;
        await loadInvoiceExists(ctx, request.params.invoiceId);
        await ctx.tx.query('select record_payment($1, $2, $3, $4, $5, $6)',
          [ctx.orgId, request.params.invoiceId, b.method, b.amountPaise, b.reference ?? null, b.note ?? null]);
        return loadInvoice(ctx, request.params.invoiceId);
      }),
  );

  app.post<{ Params: { orgId: string; invoiceId: string }; Body: PaymentInput }>(
    '/api/practices/:orgId/invoices/:invoiceId/refunds',
    {
      schema: {
        params: invoiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['method', 'amountPaise', 'note'],
          properties: {
            method: { type: 'string', enum: [...PAYMENT_METHODS] }, amountPaise: { type: 'integer', minimum: 1, maximum: 100000000000 },
            reference: { type: ['string', 'null'], maxLength: 60 }, note: { type: 'string', maxLength: 500 },
          },
        },
        response: { 200: invoiceSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageBilling', 'Only admins can record refunds.');
        const b = request.body;
        await loadInvoiceExists(ctx, request.params.invoiceId);
        await ctx.tx.query('select record_refund($1, $2, $3, $4, $5, $6)',
          [ctx.orgId, request.params.invoiceId, b.method, b.amountPaise, b.note, b.reference ?? null]);
        return loadInvoice(ctx, request.params.invoiceId);
      }),
  );

  app.post<{ Params: { orgId: string; invoiceId: string }; Body: CreditNoteInput }>(
    '/api/practices/:orgId/invoices/:invoiceId/credit-notes',
    {
      schema: {
        params: invoiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['reason'],
          properties: {
            positions: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 99 } },
            reason: { type: 'string', maxLength: 500 },
          },
        },
        response: { 200: invoiceSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageBilling', 'Only admins can issue credit notes.');
        await loadInvoiceExists(ctx, request.params.invoiceId);
        await ctx.tx.query('select issue_credit_note($1, $2, $3, $4)',
          [ctx.orgId, request.params.invoiceId, request.body.positions ?? null, request.body.reason]);
        return loadInvoice(ctx, request.params.invoiceId);
      }),
  );

  // ---- GST report -------------------------------------------------------------------------------------
  app.get<{ Params: { orgId: string }; Querystring: { from: string; to: string; branchId?: string; format?: 'json' | 'csv' } }>(
    '/api/practices/:orgId/gst-report',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object', additionalProperties: false, required: ['from', 'to'],
          properties: { from: date, to: date, branchId: uuid, format: { type: 'string', enum: ['json', 'csv'], default: 'json' } },
        },
      },
    },
    async (request, reply) => {
      const report = await inPractice(request, request.params.orgId, async (ctx): Promise<GstReport> => {
        requireAbility(ctx, 'manageBilling', 'Only admins can see the GST report.');
        const q = request.query;
        if (q.branchId) await requireBranch(ctx, q.branchId);
        const r = await ctx.tx.query<GstReportRow>(
          `select document, number, to_char(doc_date, 'YYYY-MM-DD') as date, branch, gstin, document_type as "documentType",
                  invoice_number as "invoiceNumber", hsn_sac as "hsnSac", gst_rate_bp as "gstRateBp",
                  taxable_paise::float8 as "taxablePaise", cgst_paise::float8 as "cgstPaise", sgst_paise::float8 as "sgstPaise",
                  total_paise::float8 as "totalPaise"
             from gst_report($1, $2::date, $3::date, $4)`, [ctx.orgId, q.from, q.to, q.branchId ?? null]);
        const c = await ctx.tx.query<{ ok: boolean }>(
          `select coalesce(bool_and(confirmed), true) as ok from gst_rates where valid_from <= $1::date`, [q.to]);
        await logAccess(ctx, 'billing', { count: r.rows.length });
        return { from: q.from, to: q.to, gstConfirmed: c.rows[0]?.ok ?? true, rows: r.rows };
      });
      if (request.query.format === 'csv') {
        return reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header('content-disposition', `attachment; filename="gst-report-${report.from}-to-${report.to}.csv"`)
          .send(gstReportCsv(report));
      }
      return report;
    },
  );
}

async function loadInvoiceExists(ctx: PracticeContext, id: string): Promise<void> {
  const r = await ctx.tx.query('select 1 from invoices where id = $1 and org_id = $2', [id, ctx.orgId]);
  if (r.rowCount !== 1) throw notFound();
}
