// Dispensing from verified prescriptions (migration 022). Admins, pharmacists and practitioners see
// the prescription rows of verified visits (with the patient code, never the rest of the visit or
// identity details) and give the medicines from a branch's usable stock, the batch that expires
// first first. Each batch used is a 'dispensed' movement against the visit and the row; a mistake is
// put right by returning stock to the same batch. Every read of prescriptions is in the access log.
import type { FastifyInstance } from 'fastify';
import type {
  DispenseRequest, DispenseReturn, DispensedMovement, DispensingList, PrescriptionRow, PrescriptionToDispense, VisitDispensing,
} from '@practice/shared';
import { HttpError, notFound } from '../errors.ts';
import { inPractice, logAccess, requireAbility, type PracticeContext } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';

const ONLY = 'Dispensing is for admins, pharmacists and practitioners only.';
const DEFAULT_DAYS = 14;

const text = { type: ['string', 'null'] } as const;
const rowSchema = {
  type: 'object', additionalProperties: false,
  required: ['item', 'medicine', 'form', 'dose', 'frequency', 'timing', 'anupana', 'days', 'medicineId', 'unit', 'dispensed', 'usable'],
  properties: {
    item: { type: 'integer' }, medicine: { type: 'string' }, form: text, dose: text, frequency: text, timing: text,
    anupana: text, days: { type: ['number', 'null'] }, medicineId: text, unit: text,
    dispensed: { type: 'integer' }, usable: { type: 'integer' },
  },
} as const;
const prescriptionSchema = {
  type: 'object', additionalProperties: false,
  required: ['visitId', 'visitDate', 'branchId', 'patientId', 'patientCode', 'rows'],
  properties: {
    visitId: { type: 'string' }, visitDate: { type: 'string' }, branchId: { type: 'string' }, patientId: { type: 'string' },
    patientCode: { type: 'string' }, rows: { type: 'array', items: rowSchema },
  },
} as const;
const movementSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'kind', 'item', 'medicine', 'batchId', 'batchNo', 'expiresOn', 'unit', 'branchId', 'quantity', 'returnable',
             'note', 'createdBy', 'createdAt'],
  properties: {
    id: { type: 'string' }, kind: { type: 'string' }, item: { type: 'integer' }, medicine: { type: 'string' },
    batchId: { type: 'string' }, batchNo: { type: 'string' }, expiresOn: { type: 'string' }, unit: { type: 'string' },
    branchId: { type: 'string' }, quantity: { type: 'integer' }, returnable: { type: 'integer' }, note: text,
    createdBy: text, createdAt: { type: 'string', format: 'date-time' },
  },
} as const;
const visitDispensingSchema = {
  type: 'object', additionalProperties: false, required: ['branchId', 'prescription', 'movements'],
  properties: { branchId: { type: 'string' }, prescription: prescriptionSchema, movements: { type: 'array', items: movementSchema } },
} as const;
const visitParams = {
  type: 'object', required: ['orgId', 'visitId'], additionalProperties: false, properties: { orgId: uuid, visitId: uuid },
} as const;
const optionalNote = { type: ['string', 'null'], maxLength: 500 } as const;

interface Line extends Omit<PrescriptionRow, 'usable'> {
  visitId: string; visitDate: string; branchId: string; patientId: string; patientCode: string;
}

async function requireOpenBranch(ctx: PracticeContext, branchId: string): Promise<void> {
  const r = await ctx.tx.query('select 1 from branches where id = $1 and org_id = $2', [branchId, ctx.orgId]);
  if (r.rowCount !== 1) throw notFound();
}

/** Prescription rows from prescriptions_to_dispense(), grouped by visit, with usable stock at `branchId`. */
async function prescriptions(
  ctx: PracticeContext, branchId: string, filter: { visitId?: string; visitBranch?: string; from?: string; to?: string },
): Promise<PrescriptionToDispense[]> {
  const r = await ctx.tx.query<Line & { usable: number }>(
    `select p.visit_id as "visitId", to_char(p.visit_date, 'YYYY-MM-DD') as "visitDate", p.branch_id as "branchId",
            p.patient_id as "patientId", p.patient_code as "patientCode", p.item, p.medicine, p.form, p.dose,
            p.frequency, p.timing, p.anupana, p.days::float8 as days, p.medicine_id as "medicineId",
            (select b.unit from stock_batches b where b.org_id = $1 and b.medicine_id = p.medicine_id limit 1) as unit,
            p.dispensed,
            coalesce((select sum(s.on_hand) from batch_stock s
                       where s.org_id = $1 and s.branch_id = $2 and s.medicine_id = p.medicine_id and not s.expired), 0)::integer as usable
       from prescriptions_to_dispense($1, $3, $4, $5, $6) p`,
    [ctx.orgId, branchId, filter.visitId ?? null, filter.visitBranch ?? null, filter.from ?? null, filter.to ?? null]);
  const byVisit = new Map<string, PrescriptionToDispense>();
  for (const l of r.rows) {
    let v = byVisit.get(l.visitId);
    if (!v) {
      v = { visitId: l.visitId, visitDate: l.visitDate, branchId: l.branchId, patientId: l.patientId, patientCode: l.patientCode, rows: [] };
      byVisit.set(l.visitId, v);
    }
    v.rows.push({
      item: l.item, medicine: l.medicine, form: l.form, dose: l.dose, frequency: l.frequency, timing: l.timing,
      anupana: l.anupana, days: l.days, medicineId: l.medicineId, unit: l.unit, dispensed: l.dispensed, usable: l.usable,
    });
  }
  return [...byVisit.values()];
}

async function visitDispensing(ctx: PracticeContext, visitId: string, branchId?: string): Promise<VisitDispensing> {
  // Which branch the visit was at comes from the prescription list itself: pharmacists cannot read visits.
  const [first] = await prescriptions(ctx, branchId ?? '00000000-0000-0000-0000-000000000000', { visitId });
  if (!first) throw notFound();
  const branch = branchId ?? first.branchId;
  const [prescription] = branchId ? [first] : await prescriptions(ctx, branch, { visitId });
  const movements = await ctx.tx.query<DispensedMovement>(
    `select m.id, m.kind, m.prescription_item as item, f.name as medicine, b.id as "batchId", b.batch_no as "batchNo",
            to_char(b.expires_on, 'YYYY-MM-DD') as "expiresOn", b.unit, m.branch_id as "branchId", abs(m.quantity) as quantity,
            case when m.kind = 'dispensed' then greatest(0, least(-m.quantity,
              -(select coalesce(sum(x.quantity), 0) from stock_movements x
                 where x.visit_id = m.visit_id and x.prescription_item = m.prescription_item and x.batch_id = m.batch_id
                   and x.kind in ('dispensed', 'returned'))))::integer else 0 end as returnable,
            m.note, m.created_by as "createdBy", m.created_at as "createdAt"
       from stock_movements m
       join stock_batches b on b.id = m.batch_id
       join formulary f on f.id = b.medicine_id
      where m.org_id = $1 and m.visit_id = $2 and m.kind in ('dispensed', 'returned')
      order by m.created_at, b.expires_on, m.id`, [ctx.orgId, visitId]);
  return { branchId: branch, prescription: prescription!, movements: movements.rows };
}

export async function dispensingRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string }; Querystring: { branchId: string; days?: number } }>(
    '/api/practices/:orgId/dispensing',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object', additionalProperties: false, required: ['branchId'],
          properties: { branchId: uuid, days: { type: 'integer', minimum: 1, maximum: 365, default: DEFAULT_DAYS } },
        },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['branchId', 'from', 'to', 'prescriptions'],
            properties: {
              branchId: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
              prescriptions: { type: 'array', items: prescriptionSchema },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<DispensingList> => {
        requireAbility(ctx, 'dispense', ONLY);
        const { branchId } = request.query;
        await requireOpenBranch(ctx, branchId);
        const d = await ctx.tx.query<{ from: string; to: string }>(
          `select to_char(today_in_india() - $1::integer, 'YYYY-MM-DD') as "from", to_char(today_in_india(), 'YYYY-MM-DD') as "to"`,
          [request.query.days ?? DEFAULT_DAYS]);
        const { from, to } = d.rows[0]!;
        const list = await prescriptions(ctx, branchId, { visitBranch: branchId, from, to });
        await logAccess(ctx, 'prescriptions', { count: list.length });
        return { branchId, from, to, prescriptions: list };
      }),
  );

  app.get<{ Params: { orgId: string; visitId: string }; Querystring: { branchId?: string } }>(
    '/api/practices/:orgId/visits/:visitId/dispensing',
    {
      schema: {
        params: visitParams,
        querystring: { type: 'object', additionalProperties: false, properties: { branchId: uuid } },
        response: { 200: visitDispensingSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'dispense', ONLY);
        if (request.query.branchId) await requireOpenBranch(ctx, request.query.branchId);
        const result = await visitDispensing(ctx, request.params.visitId, request.query.branchId);
        await logAccess(ctx, 'prescriptions', {
          patientId: result.prescription.patientId, objectId: result.prescription.visitId, count: result.prescription.rows.length,
        });
        return result;
      }),
  );

  app.post<{ Params: { orgId: string; visitId: string }; Body: DispenseRequest }>(
    '/api/practices/:orgId/visits/:visitId/dispense',
    {
      schema: {
        params: visitParams,
        body: {
          type: 'object', additionalProperties: false, required: ['item', 'branchId', 'quantity'],
          properties: {
            item: { type: 'integer', minimum: 0, maximum: 999 }, branchId: uuid,
            quantity: { type: 'integer', minimum: 1, maximum: 1000000 }, note: optionalNote,
          },
        },
        response: { 200: visitDispensingSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'dispense', ONLY);
        const { item, branchId, quantity, note } = request.body;
        await requireOpenBranch(ctx, branchId);
        const exists = await prescriptions(ctx, branchId, { visitId: request.params.visitId });
        if (!exists[0]) throw notFound();
        await ctx.tx.query('select * from dispense($1, $2, $3, $4, $5, $6)',
          [ctx.orgId, request.params.visitId, item, branchId, quantity, note?.trim() || null]);
        return visitDispensing(ctx, request.params.visitId, branchId);
      }),
  );

  app.post<{ Params: { orgId: string; movementId: string }; Body: DispenseReturn }>(
    '/api/practices/:orgId/dispensing/movements/:movementId/return',
    {
      schema: {
        params: {
          type: 'object', required: ['orgId', 'movementId'], additionalProperties: false, properties: { orgId: uuid, movementId: uuid },
        },
        body: {
          type: 'object', additionalProperties: false, required: ['quantity'],
          properties: { quantity: { type: 'integer', minimum: 1, maximum: 1000000 }, note: optionalNote },
        },
        response: { 200: visitDispensingSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'dispense', ONLY);
        const m = await ctx.tx.query<{ visitId: string; item: number; batchId: string; branchId: string }>(
          `select visit_id as "visitId", prescription_item as item, batch_id as "batchId", branch_id as "branchId"
             from stock_movements where id = $1 and org_id = $2 and kind = 'dispensed'`,
          [request.params.movementId, ctx.orgId]);
        const d = m.rows[0];
        if (!d) throw notFound();
        const note = request.body.note?.trim();
        if (!note) throw new HttpError(400, 'Write a note saying why the medicine came back.');
        await ctx.tx.query(
          `insert into stock_movements(org_id, batch_id, kind, quantity, visit_id, prescription_item, note)
           values ($1, $2, 'returned', $3, $4, $5, $6)`,
          [ctx.orgId, d.batchId, request.body.quantity, d.visitId, d.item, note]);
        return visitDispensing(ctx, d.visitId, d.branchId);
      }),
  );
}
