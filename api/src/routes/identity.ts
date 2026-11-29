// Patients' names, phone numbers and addresses (patient_identity). Practitioners and admins only:
// the database refuses everyone else (migration 001), and these routes say so plainly. Nothing else
// in the API ever returns these fields (CLAUDE.md rule 7). Views will be logged in Phase 6.
import type { FastifyInstance } from 'fastify';
import type { IdentitySearchResult, PatientIdentity } from '@practice/shared';
import { HttpError } from '../errors.ts';
import { inPractice, logAccess, requirePatient, requireRole } from '../practice.ts';
import { patientParams, practiceParams } from './schemas.ts';

export const IDENTITY_ROLES = ['admin', 'practitioner'] as const;
const ONLY = 'Names, phone numbers and addresses are shown to practitioners and admins only.';

const identitySchema = {
  type: 'object', additionalProperties: false, required: ['fullName', 'phone', 'address', 'updatedAt'],
  properties: {
    fullName: { type: ['string', 'null'] }, phone: { type: ['string', 'null'] }, address: { type: ['string', 'null'] },
    updatedAt: { type: ['string', 'null'], format: 'date-time' },
  },
} as const;
const COLUMNS = 'full_name as "fullName", phone, address, updated_at as "updatedAt"';
const EMPTY: PatientIdentity = { fullName: null, phone: null, address: null, updatedAt: null };

const tidy = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim() || null;

/** Escape the wildcard characters of a LIKE pattern, so a search for "50%" means exactly that. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function identityRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string; patientId: string } }>(
    '/api/practices/:orgId/patients/:patientId/identity',
    { schema: { params: patientParams, response: { 200: identitySchema } } },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<PatientIdentity> => {
        await requirePatient(ctx, request.params.patientId);
        requireRole(ctx, IDENTITY_ROLES, ONLY);
        const r = await ctx.tx.query<PatientIdentity>(
          `select ${COLUMNS} from patient_identity where patient_id = $1 and org_id = $2`, [request.params.patientId, ctx.orgId]);
        await logAccess(ctx, 'identity', { patientId: request.params.patientId });
        return r.rows[0] ?? EMPTY;
      }),
  );

  app.put<{ Params: { orgId: string; patientId: string }; Body: { fullName: string; phone?: string | null; address?: string | null } }>(
    '/api/practices/:orgId/patients/:patientId/identity',
    {
      schema: {
        params: patientParams,
        body: {
          type: 'object', additionalProperties: false, required: ['fullName'],
          properties: {
            fullName: { type: 'string', minLength: 1, maxLength: 200 },
            phone: { type: ['string', 'null'], maxLength: 30, pattern: '^[0-9+()\\- ]*$' },
            address: { type: ['string', 'null'], maxLength: 500 },
          },
        },
        response: { 200: identitySchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        await requirePatient(ctx, request.params.patientId);
        requireRole(ctx, IDENTITY_ROLES, ONLY);
        const fullName = tidy(request.body.fullName);
        if (!fullName) throw new HttpError(400, 'Write the patient’s name.');
        const r = await ctx.tx.query<PatientIdentity>(
          `insert into patient_identity(patient_id, org_id, full_name, phone, address) values ($1, $2, $3, $4, $5)
           on conflict (patient_id) do update set full_name = excluded.full_name, phone = excluded.phone, address = excluded.address
           returning ${COLUMNS}`,
          [request.params.patientId, ctx.orgId, fullName, tidy(request.body.phone), tidy(request.body.address)],
        );
        return r.rows[0]!;
      }),
  );

  // Find patients by name (any part of it, ignoring capitals). Practitioners and admins only.
  app.get<{ Params: { orgId: string }; Querystring: { name: string } }>(
    '/api/practices/:orgId/identity-search',
    {
      schema: {
        params: practiceParams,
        querystring: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', minLength: 2, maxLength: 100 } } },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['results'],
            properties: {
              results: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false, required: ['patientId', 'code', 'fullName'],
                  properties: { patientId: { type: 'string' }, code: { type: 'string' }, fullName: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireRole(ctx, IDENTITY_ROLES, ONLY);
        const term = tidy(request.query.name);
        if (!term || term.length < 2) throw new HttpError(400, 'Type at least two letters of the name.');
        const r = await ctx.tx.query<IdentitySearchResult>(
          `select p.id as "patientId", p.code, i.full_name as "fullName"
             from patient_identity i join patients p on p.id = i.patient_id and p.org_id = i.org_id
            where i.org_id = $1 and i.full_name ilike $2 escape '\\'
            order by i.full_name, p.code
            limit 50`,
          [ctx.orgId, `%${likeEscape(term)}%`],
        );
        await logAccess(ctx, 'identity_search', { count: r.rows.length });   // never the search words
        return { results: r.rows };
      }),
  );
}
