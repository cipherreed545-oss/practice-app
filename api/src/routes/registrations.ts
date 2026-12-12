// Practitioner registrations (migration 014). A practitioner verifies visits only while their
// registration with their council has been checked by the platform owner and has not expired.
// Admins see and enter everyone's in their practice; a practitioner sees and enters their own.
// Nobody in a practice can mark one checked: the platform owner does that with the database task
// (scripts/aws_db_task.py check-registration). Changing the details needs a new check.
import type { FastifyInstance } from 'fastify';
import { can, type Registration, type RegistrationInput, type RegistrationList } from '@practice/shared';
import { HttpError } from '../errors.ts';
import { inPractice, type PracticeContext } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';

const COLUMNS = `user_id as "userId", council, registration_number as "registrationNumber", valid_until::text as "validUntil",
  case when valid_until < today_in_india() then 'expired' when checked_at is null then 'not_checked' else 'checked' end as status,
  checked_at as "checkedAt", updated_at as "updatedAt"`;

const registrationSchema = {
  type: 'object', additionalProperties: false,
  required: ['userId', 'council', 'registrationNumber', 'validUntil', 'status', 'checkedAt', 'updatedAt'],
  properties: {
    userId: { type: 'string' }, council: { type: 'string' }, registrationNumber: { type: 'string' },
    validUntil: { type: 'string' }, status: { type: 'string', enum: ['checked', 'not_checked', 'expired'] },
    checkedAt: { type: ['string', 'null'], format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;

const NOT_ALLOWED = 'Only admins, or practitioners for themselves, can enter a registration.';

async function load(ctx: PracticeContext, userId: string): Promise<Registration | undefined> {
  const r = await ctx.tx.query<Registration>(
    `select ${COLUMNS} from practitioner_registrations where org_id = $1 and user_id = $2`, [ctx.orgId, userId]);
  return r.rows[0];
}

export async function registrationRoutes(app: FastifyInstance) {
  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/registrations',
    {
      schema: {
        params: practiceParams,
        response: { 200: { type: 'object', additionalProperties: false, required: ['registrations'], properties: { registrations: { type: 'array', items: registrationSchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<RegistrationList> => {
        // Row-level security returns everyone's to admins and only their own to anyone else.
        const r = await ctx.tx.query<Registration>(
          `select ${COLUMNS} from practitioner_registrations where org_id = $1 order by updated_at`, [ctx.orgId]);
        return { registrations: r.rows };
      }),
  );

  app.put<{ Params: { orgId: string; userId: string }; Body: RegistrationInput }>(
    '/api/practices/:orgId/registrations/:userId',
    {
      schema: {
        params: { type: 'object', required: ['orgId', 'userId'], additionalProperties: false, properties: { orgId: uuid, userId: uuid } },
        body: {
          type: 'object', additionalProperties: false, required: ['council', 'registrationNumber', 'validUntil'],
          properties: {
            council: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' },
            registrationNumber: { type: 'string', minLength: 1, maxLength: 50, pattern: '\\S' },
            validUntil: { type: 'string', format: 'date' },
          },
        },
        response: { 200: registrationSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        const self = request.params.userId === request.userId;
        if (!can(ctx.roles, 'admin') && !(self && can(ctx.roles, 'verify'))) throw new HttpError(403, NOT_ALLOWED);
        const staff = await ctx.tx.query('select 1 from practice_staff where org_id = $1 and user_id = $2', [ctx.orgId, request.params.userId]);
        if (staff.rowCount !== 1) throw new HttpError(404, 'Not found.');
        const { council, registrationNumber, validUntil } = request.body;
        await ctx.tx.query(
          `insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until)
           values ($1, $2, $3, $4, $5)
           on conflict (org_id, user_id) do update
             set council = excluded.council, registration_number = excluded.registration_number, valid_until = excluded.valid_until`,
          [ctx.orgId, request.params.userId, council, registrationNumber, validUntil]);
        return (await load(ctx, request.params.userId))!;
      }),
  );
}
