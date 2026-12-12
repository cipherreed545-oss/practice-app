// Patients are known only by a practice's own code (for example their file number).
// Names, phone numbers and addresses live in patient_identity and are never returned here.
import type { FastifyInstance } from 'fastify';
import type { ConsentRecord, PatientDetail, PatientList, PatientSummary } from '@practice/shared';
import { HttpError, notFound } from '../errors.ts';
import { allowed, inPractice, logAccess, requireAbility, type PracticeContext } from '../practice.ts';
import { consentRecord, patientParams, patientSummary, practiceParams } from './schemas.ts';

// A code is letters and digits (with - _ /) and must contain at least one digit, so that a name
// typed into the code box by mistake is refused.
const PATIENT_CODE = /^(?=.*[0-9])[A-Z0-9][A-Z0-9/_-]{0,31}$/;
const CODE_HELP = "Use the patient's file code: letters and numbers, with at least one number, for example P001. Never use a name.";

const SUMMARY_SQL = `
  select p.id, p.code, p.created_at as "createdAt",
         count(v.id)::int as "visitCount", max(v.visit_date) as "lastVisitDate",
         exists (select 1 from patient_identity i where i.patient_id = p.id and i.org_id = p.org_id) as "hasIdentity"
    from patients p
    left join visits v on v.patient_id = p.id and v.org_id = p.org_id`;

export const CURRENT_CONSENTS_SQL = `
  select purpose, status, given_by as "givenBy", notice_version as "noticeVersion",
         recorded_by as "recordedBy", recorded_at as "recordedAt"
    from patient_consent_current
   where org_id = $1 and patient_id = $2
   order by purpose`;

/**
 * Data entry cannot read identity rows (the database hides them), so for them "has identity" would
 * always look false. Show it only to people who can see identity details.
 */
function forRole<T extends { hasIdentity: boolean | null }>(ctx: PracticeContext, rows: T[]): T[] {
  return allowed(ctx, 'identity') ? rows : rows.map((r) => ({ ...r, hasIdentity: null }));
}

export function normaliseCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export async function patientRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string }; Querystring: { code?: string; after?: string; limit?: number } }>(
    '/api/practices/:orgId/patients',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            code: { type: 'string', maxLength: 32 },
            after: { type: 'string', maxLength: 32 },
            limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['patients', 'nextAfter'],
            additionalProperties: false,
            properties: { patients: { type: 'array', items: patientSummary }, nextAfter: { type: ['string', 'null'] } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<PatientList> => {
        const { tx, orgId } = ctx;
        const { code, after } = request.query;
        const limit = request.query.limit ?? 50;
        const r = await tx.query<PatientSummary>(
          `${SUMMARY_SQL}
            where p.org_id = $1
              and ($2::text is null or starts_with(p.code, $2))
              and ($3::text is null or p.code > $3)
            group by p.id
            order by p.code
            limit $4`,
          [orgId, code ? normaliseCode(code) : null, after ?? null, limit + 1],
        );
        const more = r.rows.length > limit;
        const patients = forRole(ctx, r.rows.slice(0, limit));
        return { patients, nextAfter: more ? patients[patients.length - 1]!.code : null };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: { code: string } }>(
    '/api/practices/:orgId/patients',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object',
          required: ['code'],
          additionalProperties: false,
          properties: { code: { type: 'string', minLength: 1, maxLength: 40 } },
        },
        response: { 201: patientSummary },
      },
    },
    async (request, reply) => {
      const code = normaliseCode(request.body.code);
      if (!PATIENT_CODE.test(code)) throw new HttpError(400, CODE_HELP);
      const patient = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'addPatients', 'Your role cannot add patients.');
        const { tx, orgId } = ctx;
        try {
          const r = await tx.query<PatientSummary>(
            `insert into patients(org_id, code) values ($1, $2)
             returning id, code, created_at as "createdAt", 0 as "visitCount", null::date as "lastVisitDate", false as "hasIdentity"`,
            [orgId, code],
          );
          return r.rows[0]!;
        } catch (err) {
          if ((err as { code?: string }).code === '23505') {
            throw new HttpError(409, 'A patient with this code already exists in this practice.');
          }
          throw err;
        }
      });
      return reply.code(201).send(patient);
    },
  );

  app.get<{ Params: { orgId: string; patientId: string } }>(
    '/api/practices/:orgId/patients/:patientId',
    {
      schema: {
        params: patientParams,
        response: {
          200: {
            ...patientSummary,
            required: [...patientSummary.required, 'consents'],
            properties: { ...patientSummary.properties, consents: { type: 'array', items: consentRecord } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<PatientDetail> => {
        const { tx, orgId } = ctx;
        const r = await tx.query<PatientSummary>(`${SUMMARY_SQL} where p.org_id = $1 and p.id = $2 group by p.id`, [
          orgId,
          request.params.patientId,
        ]);
        const patient = forRole(ctx, r.rows)[0];
        if (!patient) throw notFound();
        await logAccess(ctx, 'patient', { patientId: patient.id });
        const consents = await tx.query<ConsentRecord>(CURRENT_CONSENTS_SQL, [orgId, patient.id]);
        return { ...patient, consents: consents.rows };
      }),
  );
}
