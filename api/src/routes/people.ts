// Managing the people of a practice: admins only. The database functions from migrations 006 and 012 do the
// work and enforce the rules (admin of this practice, at least one admin, audit log); these routes
// check the role first for clear answers, and create the sign-in account when someone is invited.
import type { FastifyInstance } from 'fastify';
import { ROLES, type Member, type MemberList, type NewMember, type Role } from '@practice/shared';
import { HttpError } from '../errors.ts';
import type { IdentityProvider } from '../idp.ts';
import { inPractice, logAccess, requireAbility, type PracticeContext } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';

const ADMINS_ONLY = 'Only admins can manage the people of a practice.';
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const memberSchema = {
  type: 'object', additionalProperties: false,
  required: ['userId', 'displayName', 'email', 'roles', 'status', 'updatedAt'],
  properties: {
    userId: { type: 'string' }, displayName: { type: ['string', 'null'] }, email: { type: ['string', 'null'] },
    roles: { type: 'array', items: { type: 'string' } }, status: { type: 'string' }, updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;
const memberParams = {
  type: 'object', required: ['orgId', 'userId'], additionalProperties: false, properties: { orgId: uuid, userId: uuid },
} as const;
const displayName = { type: 'string', minLength: 1, maxLength: 100 } as const;
// One or more roles, each once. A person may do whatever any of their roles allows.
const rolesSchema = { type: 'array', minItems: 1, maxItems: ROLES.length, uniqueItems: true, items: { type: 'string', enum: [...ROLES] } } as const;

/** Roles in the fixed order of ROLES, so the same set is always stored and shown the same way. */
const ordered = (roles: Role[]) => ROLES.filter((r) => roles.includes(r));

async function listMembers(ctx: PracticeContext): Promise<Member[]> {
  const r = await ctx.tx.query<Member>(
    `select user_id as "userId", display_name as "displayName", email, roles, status, updated_at as "updatedAt"
       from list_members($1)`,
    [ctx.orgId],
  );
  return r.rows;
}

async function member(ctx: PracticeContext, userId: string): Promise<Member> {
  const found = (await listMembers(ctx)).find((m) => m.userId === userId);
  if (!found) throw new HttpError(404, 'This person is not in the practice.');
  return found;
}

export async function peopleRoutes(app: FastifyInstance, opts: { idp: IdentityProvider }) {
  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/members',
    {
      schema: {
        params: practiceParams,
        response: { 200: { type: 'object', additionalProperties: false, required: ['members'], properties: { members: { type: 'array', items: memberSchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<MemberList> => {
        requireAbility(ctx, 'admin', ADMINS_ONLY);
        const members = await listMembers(ctx);
        await logAccess(ctx, 'members', { count: members.length });
        return { members };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: NewMember }>(
    '/api/practices/:orgId/members',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['email', 'displayName', 'roles'],
          properties: { email: { type: 'string', minLength: 3, maxLength: 254 }, displayName, roles: rolesSchema },
        },
        response: { 201: memberSchema },
      },
    },
    async (request, reply) => {
      const email = request.body.email.trim().toLowerCase();
      const name = request.body.displayName.trim();
      if (!EMAIL.test(email)) throw new HttpError(400, 'That does not look like an email address.');
      if (!name) throw new HttpError(400, 'A display name is needed.');
      // Check the caller is an admin here before creating any sign-in account.
      await inPractice(request, request.params.orgId, async (ctx) => requireAbility(ctx, 'admin', ADMINS_ONLY));
      const userId = await opts.idp.createUser(email);
      // Someone removed from every practice had their account turned off; turn it back on first, so
      // that if this fails nothing has changed yet and adding them again simply retries.
      try {
        await opts.idp.enableUser(userId);
      } catch (err) {
        request.log.error({ err }, 'could not turn the sign-in account on');
        throw new HttpError(502, 'Their sign-in account could not be turned on, so they were not added. Try again.');
      }
      const created = await inPractice(request, request.params.orgId, async (ctx) => {
        await ctx.tx.query('select invite_member($1, $2, $3, $4, $5)', [ctx.orgId, userId, email, name, ordered(request.body.roles)]);
        return member(ctx, userId);
      });
      return reply.code(201).send(created);
    },
  );

  app.patch<{ Params: { orgId: string; userId: string }; Body: { roles?: Role[]; displayName?: string } }>(
    '/api/practices/:orgId/members/:userId',
    {
      schema: {
        params: memberParams,
        body: {
          type: 'object', additionalProperties: false, minProperties: 1,
          properties: { roles: rolesSchema, displayName },
        },
        response: { 200: memberSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'admin', ADMINS_ONLY);
        const { roles, displayName: newName } = request.body;
        if (roles) await ctx.tx.query('select set_member_roles($1, $2, $3)', [ctx.orgId, request.params.userId, ordered(roles)]);
        if (newName !== undefined) {
          if (!newName.trim()) throw new HttpError(400, 'A display name is needed.');
          await ctx.tx.query('select set_display_name($1, $2, $3)', [ctx.orgId, request.params.userId, newName]);
        }
        return member(ctx, request.params.userId);
      }),
  );

  // Removing keeps the record (rule 10): the membership is marked removed and access ends at once.
  // If the person has no practice left, their sign-in account is then turned off and signed out
  // everywhere (security review F17). Removing someone already removed repeats only that last step,
  // so an admin can retry when the sign-in service could not be reached.
  app.post<{ Params: { orgId: string; userId: string } }>(
    '/api/practices/:orgId/members/:userId/remove',
    { schema: { params: memberParams, response: { 200: memberSchema } } },
    async (request) => {
      const { orgId, userId } = request.params;
      const { removed, stillNeeded } = await inPractice(request, orgId, async (ctx) => {
        requireAbility(ctx, 'admin', ADMINS_ONLY);
        if ((await member(ctx, userId)).status === 'active') {
          await ctx.tx.query('select remove_member($1, $2)', [ctx.orgId, userId]);
        }
        const r = await ctx.tx.query<{ needed: boolean }>('select signin_still_needed($1, $2) as needed', [ctx.orgId, userId]);
        return { removed: await member(ctx, userId), stillNeeded: r.rows[0]!.needed };
      });
      if (!stillNeeded) {
        try {
          await opts.idp.disableUser(userId);
        } catch (err) {
          request.log.error({ err }, 'could not turn the sign-in account off');
          throw new HttpError(502, 'Removed from the practice, but their sign-in account could not be turned off. Try removing them again.');
        }
      }
      return removed;
    },
  );
}
