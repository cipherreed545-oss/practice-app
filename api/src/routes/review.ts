// Phase 3: the review queue, verifying, sending a draft back with a note, and staff names.
// The database enforces the rules (migration 004); these routes check roles first so people get
// clear answers, and send back the `version` read so nobody verifies content they have not seen.
import type { FastifyInstance } from 'fastify';
import type { QueueEntry, ReviewQueue, StaffList, VerifyVisit, Visit } from '@practice/shared';
import { recordCheck } from '../ai/fieldCheck.ts';
import { HttpError } from '../errors.ts';
import { inPractice, logAccess, requireAbility, type PracticeContext, requireCheckedRegistration } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';
import { LATEST_REVIEWS_SQL, loadVisit, sentBackFrom, sentBackSchema, visitResponse, type LatestReview } from './visits.ts';

const visitParams = {
  type: 'object', required: ['orgId', 'visitId'], additionalProperties: false, properties: { orgId: uuid, visitId: uuid },
} as const;
const versionOnly = {
  type: 'object', required: ['version'], additionalProperties: false,
  properties: { version: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

const checkedFields = { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 300 } } as const;
const verifyBody = {
  type: 'object', required: ['version'], additionalProperties: false,
  properties: { version: versionOnly.properties.version, checkedFields },
} as const;

const STALE = 'This visit was changed by someone else. Reload it to see the latest version.';

async function currentVisit(ctx: PracticeContext, visitId: string, version: string): Promise<Visit> {
  const visit = await loadVisit(ctx, visitId);
  if (visit.version !== version) throw new HttpError(409, STALE);
  return visit;
}

export async function reviewRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string }; Querystring: { offset?: number; limit?: number } }>(
    '/api/practices/:orgId/review-queue',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object', additionalProperties: false,
          properties: { offset: { type: 'integer', minimum: 0, default: 0 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } },
        },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['waiting', 'visits', 'nextOffset'],
            properties: {
              waiting: { type: 'integer' },
              nextOffset: { type: ['integer', 'null'] },
              visits: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false,
                  required: ['id', 'patientId', 'patientCode', 'visitDate', 'visitType', 'entryMode', 'enteredBy', 'createdAt', 'sentBack'],
                  properties: {
                    id: { type: 'string' }, patientId: { type: 'string' }, patientCode: { type: 'string' },
                    visitDate: { type: 'string' }, visitType: { type: 'string' }, entryMode: { type: 'string' },
                    enteredBy: { type: ['string', 'null'] }, createdAt: { type: 'string', format: 'date-time' }, sentBack: sentBackSchema,
                  },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<ReviewQueue> => {
        requireAbility(ctx, 'reviewQueue', 'The review queue is for practitioners and admins.');
        const offset = request.query.offset ?? 0;
        const limit = request.query.limit ?? 100;
        const total = await ctx.tx.query<{ n: number }>("select count(*)::int as n from visits where org_id = $1 and status = 'draft'", [ctx.orgId]);
        const r = await ctx.tx.query<Omit<QueueEntry, 'sentBack'>>(
          `select v.id, v.patient_id as "patientId", p.code as "patientCode", v.visit_date as "visitDate",
                  v.visit_type as "visitType", v.entry_mode as "entryMode", v.entered_by as "enteredBy", v.created_at as "createdAt"
             from visits v join patients p on p.id = v.patient_id and p.org_id = v.org_id
            where v.org_id = $1 and v.status = 'draft'
            order by p.code, v.visit_date, v.created_at, v.id
            limit $2 offset $3`,
          [ctx.orgId, limit + 1, offset],
        );
        const more = r.rows.length > limit;
        const rows = r.rows.slice(0, limit);
        const latest = await ctx.tx.query<LatestReview>(LATEST_REVIEWS_SQL, [ctx.orgId, rows.map((v) => v.id)]);
        const byVisit = new Map(latest.rows.map((x) => [x.visitId, x]));
        await logAccess(ctx, 'review_queue', { count: rows.length });
        return {
          waiting: total.rows[0]!.n,
          visits: rows.map((v) => ({ ...v, sentBack: sentBackFrom(byVisit.get(v.id), 'draft') })),
          nextOffset: more ? offset + limit : null,
        };
      }),
  );

  app.post<{ Params: { orgId: string; visitId: string }; Body: VerifyVisit }>(
    '/api/practices/:orgId/visits/:visitId/verify',
    { schema: { params: visitParams, body: verifyBody, response: { 200: visitResponse } } },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        const visit = await currentVisit(ctx, request.params.visitId, request.body.version);
        requireAbility(ctx, 'verify', 'Only a practitioner can verify a visit.');
        await requireCheckedRegistration(ctx);
        if (visit.status === 'verified') throw new HttpError(409, 'This visit is already verified.');
        await recordCheck(ctx, visit.id, request.body.checkedFields);
        const r = await ctx.tx.query(
          "update visits set status = 'verified' where id = $1 and org_id = $2 and status = 'draft' and updated_at = $3::timestamptz",
          [visit.id, ctx.orgId, visit.version],
        );
        if (r.rowCount !== 1) throw new HttpError(409, STALE);
        return loadVisit(ctx, visit.id);
      }),
  );

  app.post<{ Params: { orgId: string; visitId: string }; Body: { version: string; note: string } }>(
    '/api/practices/:orgId/visits/:visitId/send-back',
    {
      schema: {
        params: visitParams,
        body: {
          type: 'object', required: ['version', 'note'], additionalProperties: false,
          properties: { version: versionOnly.properties.version, note: { type: 'string', minLength: 1, maxLength: 1000 } },
        },
        response: { 200: visitResponse },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        const visit = await currentVisit(ctx, request.params.visitId, request.body.version);
        requireAbility(ctx, 'verify', 'Only a practitioner can send a visit back.');
        if (visit.status !== 'draft') throw new HttpError(409, 'Only a draft visit can be sent back.');
        const note = request.body.note.trim();
        if (!note) throw new HttpError(400, 'Write a note saying what needs checking.');
        await ctx.tx.query(
          "insert into visit_reviews(org_id, visit_id, action, note) values ($1, $2, 'sent_back', $3)",
          [ctx.orgId, visit.id, note],
        );
        return loadVisit(ctx, visit.id);
      }),
  );

  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/staff',
    {
      schema: {
        params: practiceParams,
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['staff'],
            properties: {
              staff: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false, required: ['userId', 'displayName'],
                  properties: { userId: { type: 'string' }, displayName: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<StaffList> => {
        const r = await ctx.tx.query<{ userId: string; displayName: string }>(
          'select user_id as "userId", display_name as "displayName" from practice_staff where org_id = $1 order by display_name',
          [ctx.orgId],
        );
        return { staff: r.rows };
      }),
  );
}
