// The branches of a practice: the places it works from. Everyone in the practice sees them (each
// visit records its branch); admins add, rename, close and reopen them. The main branch is made
// with the practice and cannot be closed. Nothing is deleted. The database enforces all of this
// (migration 013); the checks here give clearer messages.
import type { FastifyInstance } from 'fastify';
import type { Branch, BranchEdit, BranchList } from '@practice/shared';
import { notFound } from '../errors.ts';
import { inPractice, requireAbility, type PracticeContext } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';

const ADMINS_ONLY = 'Only admins can change the branches of a practice.';

const COLUMNS = 'id, name, is_main as "isMain", status, created_at as "createdAt", invoice_prefix as "invoicePrefix", gstin';
export const branchSchema = {
  type: 'object', additionalProperties: false, required: ['id', 'name', 'isMain', 'status', 'createdAt', 'invoicePrefix', 'gstin'],
  properties: {
    id: { type: 'string' }, name: { type: 'string' }, isMain: { type: 'boolean' },
    status: { type: 'string', enum: ['active', 'closed'] }, createdAt: { type: 'string', format: 'date-time' },
    invoicePrefix: { type: ['string', 'null'] }, gstin: { type: ['string', 'null'] },
  },
} as const;
const nameSchema = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' } as const;
const branchParams = {
  type: 'object', required: ['orgId', 'branchId'], additionalProperties: false, properties: { orgId: uuid, branchId: uuid },
} as const;

async function load(ctx: PracticeContext, id: string): Promise<Branch> {
  const r = await ctx.tx.query<Branch>(`select ${COLUMNS} from branches where id = $1 and org_id = $2`, [id, ctx.orgId]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}

export async function branchRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/branches',
    {
      schema: {
        params: practiceParams,
        response: { 200: { type: 'object', additionalProperties: false, required: ['branches'], properties: { branches: { type: 'array', items: branchSchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<BranchList> => {
        const r = await ctx.tx.query<Branch>(
          `select ${COLUMNS} from branches where org_id = $1 order by is_main desc, status, lower(name)`, [ctx.orgId]);
        return { branches: r.rows };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: { name: string } }>(
    '/api/practices/:orgId/branches',
    {
      schema: {
        params: practiceParams,
        body: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: nameSchema } },
        response: { 201: branchSchema },
      },
    },
    async (request, reply) => {
      const branch = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'admin', ADMINS_ONLY);
        const r = await ctx.tx.query<{ id: string }>(
          'insert into branches(org_id, name) values ($1, $2) returning id', [ctx.orgId, request.body.name]);
        return load(ctx, r.rows[0]!.id);
      });
      return reply.code(201).send(branch);
    },
  );

  app.patch<{ Params: { orgId: string; branchId: string }; Body: BranchEdit }>(
    '/api/practices/:orgId/branches/:branchId',
    {
      schema: {
        params: branchParams,
        body: {
          type: 'object', additionalProperties: false, minProperties: 1,
          properties: {
            name: nameSchema, status: { type: 'string', enum: ['active', 'closed'] },
            invoicePrefix: { type: 'string', pattern: '^\\s*[A-Za-z0-9]{1,3}\\s*$' },
            gstin: { type: ['string', 'null'], maxLength: 20 },
          },
        },
        response: { 200: branchSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'admin', ADMINS_ONLY);
        const current = await load(ctx, request.params.branchId);
        const b = request.body;
        await ctx.tx.query(
          'update branches set name = $3, status = $4, invoice_prefix = $5, gstin = $6 where id = $1 and org_id = $2',
          [current.id, ctx.orgId, b.name ?? current.name, b.status ?? current.status,
           b.invoicePrefix ?? current.invoicePrefix, b.gstin === undefined ? current.gstin : b.gstin]);
        return load(ctx, current.id);
      }),
  );
}
