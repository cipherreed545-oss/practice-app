// Pharmacy stock per branch (migration 020): batches with expiry dates, receiving stock, adjusting it
// with a reason, reorder levels, and the lists of low stock and of batches expiring soon. Admins,
// pharmacists and practitioners see stock; admins and pharmacists change it. Every change is a new
// movement in an add-only ledger, so the history and the balance always agree. The database enforces
// all of this; the checks here give clearer messages.
import type { FastifyInstance } from 'fastify';
import {
  ADJUST_REASONS, STOCK_UNITS,
  type StockAdjust, type StockBatch, type StockMedicine, type StockMovement, type StockOverview, type StockReceive,
  type StockTransfer, type StockTransferred,
} from '@practice/shared';
import { HttpError, notFound } from '../errors.ts';
import { inPractice, requireAbility, type PracticeContext } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';

const SEE = 'Pharmacy stock is for admins, pharmacists and practitioners only.';
const CHANGE = 'Only admins and pharmacists can change pharmacy stock.';
const DEFAULT_SOON_DAYS = 90;

const date = { type: 'string', format: 'date' } as const;
const quantity = { type: 'integer', minimum: -1000000, maximum: 1000000 } as const;
const optionalText = (max: number) => ({ type: ['string', 'null'], maxLength: max }) as const;

export const batchSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'branchId', 'medicineId', 'medicine', 'batchNo', 'expiresOn', 'unit', 'onHand', 'expired', 'expiringSoon'],
  properties: {
    id: { type: 'string' }, branchId: { type: 'string' }, medicineId: { type: 'string' }, medicine: { type: 'string' },
    batchNo: { type: 'string' }, expiresOn: { type: 'string' }, unit: { type: 'string' }, onHand: { type: 'integer' },
    expired: { type: 'boolean' }, expiringSoon: { type: 'boolean' },
  },
} as const;
const medicineSchema = {
  type: 'object', additionalProperties: false,
  required: ['medicineId', 'name', 'active', 'unit', 'onHand', 'expiredOnHand', 'reorderLevel', 'low'],
  properties: {
    medicineId: { type: 'string' }, name: { type: 'string' }, active: { type: 'boolean' }, unit: { type: ['string', 'null'] },
    onHand: { type: 'integer' }, expiredOnHand: { type: 'integer' }, reorderLevel: { type: ['integer', 'null'] },
    low: { type: 'boolean' },
  },
} as const;
const movementSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'kind', 'quantity', 'reason', 'reference', 'note', 'otherBranchId', 'visitId', 'createdBy', 'createdAt'],
  properties: {
    id: { type: 'string' }, kind: { type: 'string' }, quantity: { type: 'integer' }, reason: { type: ['string', 'null'] },
    reference: { type: ['string', 'null'] }, note: { type: ['string', 'null'] }, otherBranchId: { type: ['string', 'null'] },
    visitId: { type: ['string', 'null'] }, createdBy: { type: ['string', 'null'] },
    createdAt: { type: 'string', format: 'date-time' },
    programmeSessionId: { type: ['string', 'null'] }, returnable: { type: 'integer' },
  },
} as const;
const branchQuery = {
  type: 'object', additionalProperties: false, required: ['branchId'],
  properties: { branchId: uuid, soonDays: { type: 'integer', minimum: 1, maximum: 730, default: DEFAULT_SOON_DAYS } },
} as const;
const batchParams = {
  type: 'object', required: ['orgId', 'batchId'], additionalProperties: false, properties: { orgId: uuid, batchId: uuid },
} as const;

// Batches with their stock (view batch_stock). $1 practice, $2 how many days count as "soon".
const BATCH_COLUMNS = `id, branch_id as "branchId", medicine_id as "medicineId", medicine, batch_no as "batchNo",
  to_char(expires_on, 'YYYY-MM-DD') as "expiresOn", unit, on_hand as "onHand", expired,
  (not expired and expires_on <= today_in_india() + $2::integer) as "expiringSoon"`;

async function requireBranch(ctx: PracticeContext, branchId: string): Promise<void> {
  const r = await ctx.tx.query('select 1 from branches where id = $1 and org_id = $2', [branchId, ctx.orgId]);
  if (r.rowCount !== 1) throw notFound();
}

async function loadBatch(ctx: PracticeContext, id: string, soonDays = DEFAULT_SOON_DAYS): Promise<StockBatch> {
  const r = await ctx.tx.query<StockBatch>(
    `select ${BATCH_COLUMNS} from batch_stock where org_id = $1 and id = $3`, [ctx.orgId, soonDays, id]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}

export async function stockOverview(ctx: PracticeContext, branchId: string, soonDays: number): Promise<StockOverview> {
  await requireBranch(ctx, branchId);
  const batches = await ctx.tx.query<StockBatch>(
    `select ${BATCH_COLUMNS} from batch_stock where org_id = $1 and branch_id = $3 and on_hand > 0
      order by expires_on, lower(medicine), batch_no`, [ctx.orgId, soonDays, branchId]);
  // Every medicine on the list (and retired ones that still have stock here), with this branch's totals.
  const medicines = await ctx.tx.query<StockMedicine>(
    `with s as (
       select medicine_id, sum(on_hand) filter (where not expired) as usable, sum(on_hand) filter (where expired) as old
         from batch_stock where org_id = $1 and branch_id = $2 group by medicine_id)
     select f.id as "medicineId", f.name, f.active,
            (select unit from stock_batches b where b.org_id = f.org_id and b.medicine_id = f.id limit 1) as unit,
            coalesce(s.usable, 0)::integer as "onHand", coalesce(s.old, 0)::integer as "expiredOnHand",
            l.reorder_level as "reorderLevel",
            coalesce(coalesce(s.usable, 0) <= l.reorder_level, false) as low
       from formulary f
       left join s on s.medicine_id = f.id
       left join stock_levels l on l.medicine_id = f.id and l.branch_id = $2
      where f.org_id = $1 and (f.active or coalesce(s.usable, 0) + coalesce(s.old, 0) > 0)
      order by f.active desc, lower(f.name)`, [ctx.orgId, branchId]);
  return { branchId, soonDays, medicines: medicines.rows, batches: batches.rows };
}

export async function stockRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string }; Querystring: { branchId: string; soonDays?: number } }>(
    '/api/practices/:orgId/stock',
    {
      schema: {
        params: practiceParams,
        querystring: branchQuery,
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['branchId', 'soonDays', 'medicines', 'batches'],
            properties: {
              branchId: { type: 'string' }, soonDays: { type: 'integer' },
              medicines: { type: 'array', items: medicineSchema }, batches: { type: 'array', items: batchSchema },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'stock', SEE);
        return stockOverview(ctx, request.query.branchId, request.query.soonDays ?? DEFAULT_SOON_DAYS);
      }),
  );

  app.post<{ Params: { orgId: string }; Body: StockReceive }>(
    '/api/practices/:orgId/stock/receive',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false,
          required: ['branchId', 'medicineId', 'batchNo', 'expiresOn', 'unit', 'quantity'],
          properties: {
            branchId: uuid, medicineId: uuid, batchNo: { type: 'string', minLength: 1, maxLength: 50, pattern: '\\S' },
            expiresOn: date, unit: { type: 'string', enum: [...STOCK_UNITS] },
            quantity: { type: 'integer', minimum: 1, maximum: 1000000 },
            reference: optionalText(100), note: optionalText(500),
          },
        },
        response: { 201: batchSchema },
      },
    },
    async (request, reply) => {
      const batch = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageStock', CHANGE);
        const b = request.body;
        await requireBranch(ctx, b.branchId);
        const r = await ctx.tx.query<{ id: string }>(
          'select receive_stock($1, $2, $3, $4, $5, $6, $7, $8, $9) as id',
          [ctx.orgId, b.branchId, b.medicineId, b.batchNo, b.expiresOn, b.unit, b.quantity, b.reference ?? null, b.note ?? null]);
        return loadBatch(ctx, r.rows[0]!.id);
      });
      return reply.code(201).send(batch);
    },
  );

  app.post<{ Params: { orgId: string; batchId: string }; Body: StockAdjust }>(
    '/api/practices/:orgId/stock/batches/:batchId/adjust',
    {
      schema: {
        params: batchParams,
        body: {
          type: 'object', additionalProperties: false, required: ['quantity', 'reason'],
          properties: { quantity, reason: { type: 'string', enum: [...ADJUST_REASONS] }, note: optionalText(500) },
        },
        response: { 200: batchSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageStock', CHANGE);
        const { quantity: qty, reason, note } = request.body;
        if (qty === 0) throw new HttpError(400, 'Write how many to add or take away (not 0).');
        if (reason === 'other' && !note?.trim()) throw new HttpError(400, 'Write a note saying why the stock changed.');
        const batch = await loadBatch(ctx, request.params.batchId);
        await ctx.tx.query(
          `insert into stock_movements(org_id, batch_id, kind, quantity, reason, note) values ($1, $2, 'adjusted', $3, $4, $5)`,
          [ctx.orgId, batch.id, qty, reason, note ?? null]);
        return loadBatch(ctx, batch.id);
      }),
  );

  app.post<{ Params: { orgId: string; batchId: string }; Body: StockTransfer }>(
    '/api/practices/:orgId/stock/batches/:batchId/transfer',
    {
      schema: {
        params: batchParams,
        body: {
          type: 'object', additionalProperties: false, required: ['toBranchId', 'quantity'],
          properties: { toBranchId: uuid, quantity: { type: 'integer', minimum: 1, maximum: 1000000 }, note: optionalText(500) },
        },
        response: {
          200: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: batchSchema, to: batchSchema } },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<StockTransferred> => {
        requireAbility(ctx, 'manageStock', CHANGE);
        const { toBranchId, quantity: qty, note } = request.body;
        const batch = await loadBatch(ctx, request.params.batchId);
        await requireBranch(ctx, toBranchId);
        const r = await ctx.tx.query<{ id: string }>('select transfer_stock($1, $2, $3, $4, $5) as id',
          [ctx.orgId, batch.id, toBranchId, qty, note ?? null]);
        return { from: await loadBatch(ctx, batch.id), to: await loadBatch(ctx, r.rows[0]!.id) };
      }),
  );

  app.get<{ Params: { orgId: string; batchId: string } }>(
    '/api/practices/:orgId/stock/batches/:batchId/movements',
    {
      schema: {
        params: batchParams,
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['batch', 'movements'],
            properties: { batch: batchSchema, movements: { type: 'array', items: movementSchema } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'stock', SEE);
        const batch = await loadBatch(ctx, request.params.batchId);
        const r = await ctx.tx.query<StockMovement>(
          `select m.id, m.kind, m.quantity, m.reason, m.reference, m.note,
                  (select o.branch_id from stock_movements o where o.transfer_id = m.transfer_id and o.id <> m.id) as "otherBranchId",
                  m.visit_id as "visitId", m.created_by as "createdBy", m.created_at as "createdAt",
                  m.programme_session_id as "programmeSessionId",
                  -- Oil used in a session that can still go back into this batch (migration 041).
                  case when m.kind = 'session_use' then greatest(0, (select -sum(x.quantity) from stock_movements x
                    where x.programme_session_id = m.programme_session_id and x.batch_id = m.batch_id
                      and x.kind in ('session_use', 'session_return')))::integer else 0 end as returnable
             from stock_movements m where m.org_id = $1 and m.batch_id = $2 order by m.created_at, m.kind desc, m.id`, [ctx.orgId, batch.id]);
        return { batch, movements: r.rows };
      }),
  );

  app.put<{ Params: { orgId: string }; Body: { branchId: string; medicineId: string; reorderLevel: number } }>(
    '/api/practices/:orgId/stock/reorder-levels',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['branchId', 'medicineId', 'reorderLevel'],
          properties: { branchId: uuid, medicineId: uuid, reorderLevel: { type: 'integer', minimum: 0, maximum: 1000000 } },
        },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['branchId', 'medicineId', 'reorderLevel'],
            properties: { branchId: { type: 'string' }, medicineId: { type: 'string' }, reorderLevel: { type: 'integer' } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageStock', CHANGE);
        const { branchId, medicineId, reorderLevel } = request.body;
        await requireBranch(ctx, branchId);
        const m = await ctx.tx.query('select 1 from formulary where id = $1 and org_id = $2', [medicineId, ctx.orgId]);
        if (m.rowCount !== 1) throw notFound();
        await ctx.tx.query(
          `insert into stock_levels(org_id, branch_id, medicine_id, reorder_level) values ($1, $2, $3, $4)
           on conflict (branch_id, medicine_id) do update set reorder_level = excluded.reorder_level`,
          [ctx.orgId, branchId, medicineId, reorderLevel]);
        return { branchId, medicineId, reorderLevel };
      }),
  );
}
