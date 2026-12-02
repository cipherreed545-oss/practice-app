// Development login: registered only when AUTH_MODE=dev, which config.ts allows only for
// APP_ENV=local or test. It hands out a token for a dummy user; every other route then checks
// that token exactly as it would check a Cognito token.
import type { FastifyInstance } from 'fastify';
import { DEV_USERS, type DevAccountList, type DevLoginResponse } from '@practice/shared';
import { DEV_TOKEN_SECONDS } from '../auth.ts';
import { HttpError } from '../errors.ts';

export async function devRoutes(
  app: FastifyInstance,
  opts: { sign: (userId: string) => Promise<string>; accounts: () => { id: string; email: string }[]; isDisabled: (userId: string) => boolean },
) {
  // Everyone the dummy-user sign-in can offer: the fixed dummy users, then anyone invited locally.
  // Accounts turned off (people removed from their last practice) are left out, as Cognito would.
  app.get('/api/dev/accounts', { config: { public: true } }, async (): Promise<DevAccountList> => ({
    accounts: [
      ...DEV_USERS.filter((u) => !opts.isDisabled(u.id)).map((u) => ({ id: u.id, label: u.label })),
      ...opts.accounts().map((a) => ({ id: a.id, label: `${a.email} (invited)` })),
    ],
  }));

  app.post<{ Body: { userId: string } }>(
    '/api/dev/login',
    {
      config: { public: true },
      schema: {
        body: {
          type: 'object',
          required: ['userId'],
          additionalProperties: false,
          properties: { userId: { type: 'string', format: 'uuid' } },
        },
      },
    },
    async (request): Promise<DevLoginResponse> => {
      const userId = request.body.userId.toLowerCase();
      if (opts.isDisabled(userId)) throw new HttpError(403, 'This account has been turned off.');
      return { accessToken: await opts.sign(userId), expiresInSeconds: DEV_TOKEN_SECONDS };
    },
  );
}
