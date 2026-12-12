// A practice's medicine list (formulary). Everyone in the practice reads it (the visit form
// suggests its names); admins and practitioners manage it. Medicines are retired, never deleted,
// so old records keep making sense. The database enforces who may write (migration 001, 006).
import type { FastifyInstance } from 'fastify';
import type { Medicine, MedicineList, MedicinesAdded } from '@practice/shared';
import { HttpError } from '../errors.ts';
import { inPractice, requireAbility, type PracticeContext } from '../practice.ts';
import { practiceParams } from './schemas.ts';

const NOT_ALLOWED = 'Only admins and practitioners can change the medicine list.';
const MAX_NAME = 120;

const medicineSchema = {
  type: 'object', additionalProperties: false, required: ['id', 'name', 'active', 'createdAt'],
  properties: { id: { type: 'string' }, name: { type: 'string' }, active: { type: 'boolean' }, createdAt: { type: 'string', format: 'date-time' } },
} as const;
const nameSchema = { type: 'string', minLength: 1, maxLength: MAX_NAME } as const;

/** Tidy a medicine name: single spaces, no line breaks. Empty means "no name". */
export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

async function find(ctx: PracticeContext, name: string): Promise<Medicine | undefined> {
  const r = await ctx.tx.query<Medicine>(
    'select id, name, active, created_at as "createdAt" from formulary where org_id = $1 and name = $2', [ctx.orgId, name]);
  return r.rows[0];
}

export async function formularyRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string }; Querystring: { includeRetired?: boolean } }>(
    '/api/practices/:orgId/formulary',
    {
      schema: {
        params: practiceParams,
        querystring: { type: 'object', additionalProperties: false, properties: { includeRetired: { type: 'boolean', default: false } } },
        response: { 200: { type: 'object', additionalProperties: false, required: ['medicines'], properties: { medicines: { type: 'array', items: medicineSchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<MedicineList> => {
        const r = await ctx.tx.query<Medicine>(
          `select id, name, active, created_at as "createdAt" from formulary
            where org_id = $1 and (active or $2) order by active desc, lower(name)`,
          [ctx.orgId, request.query.includeRetired ?? false]);
        return { medicines: r.rows };
      }),
  );

  // Add one or many names (for example pasted from the dispensary price list, one per line).
  app.post<{ Params: { orgId: string }; Body: { names: string[] } }>(
    '/api/practices/:orgId/formulary',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['names'],
          properties: { names: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string', maxLength: 500 } } },
        },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['added', 'skipped'],
            properties: { added: { type: 'array', items: { type: 'string' } }, skipped: { type: 'array', items: { type: 'string' } } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<MedicinesAdded> => {
        requireAbility(ctx, 'manageMedicines', NOT_ALLOWED);
        const names = request.body.names.map(cleanName).filter(Boolean);
        if (names.length === 0) throw new HttpError(400, 'Write at least one medicine name.');
        const tooLong = names.find((n) => n.length > MAX_NAME);
        if (tooLong) throw new HttpError(400, `This name is longer than ${MAX_NAME} characters: ${tooLong.slice(0, 40)}…`);
        const added: string[] = [];
        const skipped: string[] = [];
        for (const name of names) {
          const r = await ctx.tx.query(
            'insert into formulary(org_id, name) values ($1, $2) on conflict (org_id, name) do nothing', [ctx.orgId, name]);
          (r.rowCount === 1 ? added : skipped).push(name);
        }
        return { added, skipped };
      }),
  );

  // Rename, retire or restore one medicine. The current name is in the body (names can contain anything).
  app.patch<{ Params: { orgId: string }; Body: { name: string; newName?: string; active?: boolean } }>(
    '/api/practices/:orgId/formulary',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['name'], minProperties: 2,
          properties: { name: nameSchema, newName: nameSchema, active: { type: 'boolean' } },
        },
        response: { 200: medicineSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageMedicines', NOT_ALLOWED);
        const current = await find(ctx, request.body.name);
        if (!current) throw new HttpError(404, 'This medicine is not on the list.');
        const newName = request.body.newName === undefined ? current.name : cleanName(request.body.newName);
        if (!newName) throw new HttpError(400, 'Write the medicine name.');
        if (newName !== current.name && (await find(ctx, newName))) {
          throw new HttpError(409, 'A medicine with that name is already on the list.');
        }
        await ctx.tx.query('update formulary set name = $3, active = $4 where org_id = $1 and name = $2',
          [ctx.orgId, current.name, newName, request.body.active ?? current.active]);
        return (await find(ctx, newName))!;
      }),
  );
}
