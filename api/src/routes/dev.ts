// Development login: registered only when AUTH_MODE=dev, which config.ts allows only for
// APP_ENV=local or test. It hands out a token for a dummy user; every other route then checks
// that token exactly as it would check a Cognito token.
import type { FastifyInstance } from 'fastify';
import type { DevLoginResponse } from '@practice/shared';
import { DEV_TOKEN_SECONDS } from '../auth.ts';

export async function devRoutes(app: FastifyInstance, opts: { sign: (userId: string) => Promise<string> }) {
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
    async (request): Promise<DevLoginResponse> => ({
      accessToken: await opts.sign(request.body.userId.toLowerCase()),
      expiresInSeconds: DEV_TOKEN_SECONDS,
    }),
  );
}
