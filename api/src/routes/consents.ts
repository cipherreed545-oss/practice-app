// Consent by purpose. Records are only ever added: a withdrawal is a new record. The database sets
// who recorded it and when, and only practitioners and admins may record it (a legal act).
import type { FastifyInstance } from 'fastify';
import { CURRENT_NOTICES, type ConsentGivenBy, type ConsentHistory, type ConsentPurpose, type ConsentRecord, type ConsentStatus } from '@practice/shared';
import { HttpError } from '../errors.ts';
import { inPractice, logAccess, requirePatient, requireRole } from '../practice.ts';
import { CURRENT_CONSENTS_SQL } from './patients.ts';
import { consentBody, consentRecord, patientParams } from './schemas.ts';

const RECORD_COLUMNS = `purpose, status, given_by as "givenBy", notice_version as "noticeVersion",
                        recorded_by as "recordedBy", recorded_at as "recordedAt"`;

type Params = { orgId: string; patientId: string };
type Body = { purpose: ConsentPurpose; status: ConsentStatus; givenBy: ConsentGivenBy; noticeVersion: string };

export async function consentRoutes(app: FastifyInstance) {
  app.get<{ Params: Params }>(
    '/api/practices/:orgId/patients/:patientId/consents',
    {
      schema: {
        params: patientParams,
        response: {
          200: {
            type: 'object',
            required: ['current', 'history'],
            additionalProperties: false,
            properties: { current: { type: 'array', items: consentRecord }, history: { type: 'array', items: consentRecord } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<ConsentHistory> => {
        await requirePatient(ctx, request.params.patientId);
        const args = [ctx.orgId, request.params.patientId];
        const current = await ctx.tx.query<ConsentRecord>(CURRENT_CONSENTS_SQL, args);
        const history = await ctx.tx.query<ConsentRecord>(
          `select ${RECORD_COLUMNS} from patient_consents where org_id = $1 and patient_id = $2 order by seq desc`,
          args,
        );
        await logAccess(ctx, 'consents', { patientId: request.params.patientId });
        return { current: current.rows, history: history.rows };
      }),
  );

  app.post<{ Params: Params; Body: Body }>(
    '/api/practices/:orgId/patients/:patientId/consents',
    { schema: { params: patientParams, body: consentBody, response: { 201: consentRecord } } },
    async (request, reply) => {
      const record = await inPractice(request, request.params.orgId, async (ctx) => {
        requireRole(ctx, ['admin', 'practitioner'], 'Only practitioners and admins can record consent.');
        await requirePatient(ctx, request.params.patientId);
        const { purpose, status, givenBy, noticeVersion } = request.body;
        // Only a notice version from config/consent_notices.json that is still offered.
        if (!CURRENT_NOTICES.some((n) => n.version === noticeVersion)) {
          throw new HttpError(400, `Choose a current consent notice (${CURRENT_NOTICES.map((n) => n.version).join(', ')}).`);
        }
        const r = await ctx.tx.query<ConsentRecord>(
          `insert into patient_consents(org_id, patient_id, purpose, status, given_by, notice_version)
           values ($1, $2, $3, $4, $5, $6) returning ${RECORD_COLUMNS}`,
          [ctx.orgId, request.params.patientId, purpose, status, givenBy, noticeVersion],
        );
        return r.rows[0]!;
      });
      return reply.code(201).send(record);
    },
  );
}
