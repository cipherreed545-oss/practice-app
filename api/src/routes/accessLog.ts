// The access log (migration 007): admins of a practice see who viewed which records, newest first.
// Viewing the log is itself logged.
import type { FastifyInstance } from 'fastify';
import type { AccessLog, AccessLogEntry } from '@practice/shared';
import { inPractice, logAccess, requireAbility } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';

export async function accessLogRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string }; Querystring: { userId?: string; patientId?: string; before?: number; limit?: number } }>(
    '/api/practices/:orgId/access-log',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object', additionalProperties: false,
          properties: { userId: uuid, patientId: uuid, before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 } },
        },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['entries', 'nextBefore'],
            properties: {
              nextBefore: { type: ['integer', 'null'] },
              entries: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false,
                  required: ['id', 'at', 'userId', 'kind', 'patientId', 'patientCode', 'objectId', 'resultCount'],
                  properties: {
                    id: { type: 'integer' }, at: { type: 'string', format: 'date-time' }, userId: { type: 'string' }, kind: { type: 'string' },
                    patientId: { type: ['string', 'null'] }, patientCode: { type: ['string', 'null'] }, objectId: { type: ['string', 'null'] },
                    resultCount: { type: ['integer', 'null'] },
                  },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<AccessLog> => {
        requireAbility(ctx, 'admin', 'Only admins can see the access log.');
        const limit = request.query.limit ?? 100;
        const r = await ctx.tx.query<AccessLogEntry>(
          `select a.id::int, a.at, a.user_id as "userId", a.kind, a.patient_id as "patientId", p.code as "patientCode",
                  a.object_id as "objectId", a.result_count as "resultCount"
             from access_log a left join patients p on p.id = a.patient_id and p.org_id = a.org_id
            where a.org_id = $1 and ($2::uuid is null or a.user_id = $2) and ($3::uuid is null or a.patient_id = $3)
              and ($4::bigint is null or a.id < $4)
            order by a.id desc
            limit $5`,
          [ctx.orgId, request.query.userId ?? null, request.query.patientId ?? null, request.query.before ?? null, limit + 1],
        );
        await logAccess(ctx, 'access_log', { patientId: request.query.patientId, count: Math.min(r.rows.length, limit) });
        const entries = r.rows.slice(0, limit);
        return { entries, nextBefore: r.rows.length > limit ? entries[entries.length - 1]!.id : null };
      }),
  );
}
