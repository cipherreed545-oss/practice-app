import type { FastifyInstance } from 'fastify';
import type { MeResponse, PracticeMembership } from '@practice/shared';

// The response schema also acts as a filter: only the listed fields are ever sent.
const meSchema = {
  response: {
    200: {
      type: 'object',
      required: ['userId', 'email', 'practices'],
      additionalProperties: false,
      properties: {
        userId: { type: 'string' },
        email: { type: ['string', 'null'] },
        practices: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'name', 'roles', 'registration'],
            additionalProperties: false,
            properties: {
              id: { type: 'string' }, name: { type: 'string' }, roles: { type: 'array', items: { type: 'string' } },
              registration: { type: ['string', 'null'], enum: ['checked', 'not_checked', 'expired', null] },
            },
          },
        },
      },
    },
  },
};

export async function meRoutes(app: FastifyInstance) {
  app.get('/api/me', { schema: meSchema }, (request) =>
    request.tx(async (tx): Promise<MeResponse> => {
      const user = await tx.query<{ email: string | null }>('select email from users where id = current_user_id()');
      // Row-level security limits memberships to the caller's own and organizations to their practices.
      const practices = await tx.query<PracticeMembership>(
        `select o.id, o.name, m.roles, my_registration(o.id) as registration
           from memberships m join organizations o on o.id = m.org_id
          where m.user_id = current_user_id() and m.status = 'active'
          order by o.name`,
      );
      return { userId: request.userId, email: user.rows[0]?.email ?? null, practices: practices.rows };
    }),
  );
}
