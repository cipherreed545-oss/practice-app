import Fastify, { type FastifyInstance, type FastifyLoggerOptions, type FastifyRequest } from 'fastify';
import type { Config } from './config.ts';
import type { Db, Tx } from './db.ts';
import { AuthError, type TokenVerifier } from './auth.ts';
import { HttpError, notSetUp } from './errors.ts';
import { healthRoutes } from './routes/health.ts';
import { devRoutes } from './routes/dev.ts';
import { meRoutes } from './routes/me.ts';
import { patientRoutes } from './routes/patients.ts';
import { consentRoutes } from './routes/consents.ts';
import { visitRoutes } from './routes/visits.ts';
import { reviewRoutes } from './routes/review.ts';
import { scanRoutes } from './routes/scans.ts';
import type { Storage } from './storage.ts';
import type { IdentityProvider } from './idp.ts';
import { peopleRoutes } from './routes/people.ts';
import { createRateLimiter, securityHeaders, type RateLimit } from './hardening.ts';
import { branchRoutes } from './routes/branches.ts';
import { registrationRoutes } from './routes/registrations.ts';
import { terminologyRoutes } from './routes/terminology.ts';
import { formularyRoutes } from './routes/formulary.ts';
import { stockRoutes } from './routes/stock.ts';
import { dispensingRoutes } from './routes/dispensing.ts';
import { billingRoutes } from './routes/billing.ts';
import { identityRoutes } from './routes/identity.ts';
import { accessLogRoutes } from './routes/accessLog.ts';
import { appointmentRoutes } from './routes/appointments.ts';
import { scanReadingRoutes } from './routes/scanReading.ts';
import { programmeRoutes } from './routes/programmes.ts';
import type { ScanReader } from './ai/reader.ts';

export interface AppDeps {
  config: Config;
  db: Db;
  verifier: TokenVerifier;
  storage: Storage;
  idp: IdentityProvider;
  /** Reads scanned pages with AI (step 5). Absent when AI_SCAN_READER is off, the default. */
  scanReader?: ScanReader;
  /** Development only: the accounts the dummy-user sign-in offers, besides the fixed dummy users. */
  devAccounts?: () => { id: string; email: string }[];
  /** Development only: accounts the local stand-in for Cognito has turned off (removed people). */
  devIsDisabled?: (userId: string) => boolean;
  /** Present only in development mode: signs a token for a dummy user. */
  devSign?: (userId: string) => Promise<string>;
  /** Requests per person; defaults to 600 a minute. */
  rateLimit?: RateLimit;
  /** Logger settings; false turns logging off (tests). */
  logger?: FastifyLoggerOptions | false;
}

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
    /** Run database work as the signed-in user, in one transaction. */
    tx<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  }
  interface FastifyContextConfig {
    /** Routes marked public need no sign-in. */
    public?: boolean;
  }
}

// Logs must never contain patient data. Requests are logged as method and path only (no headers,
// no bodies), and errors as their type, code and message only: database errors carry a "detail"
// field that can include the row's values, so it is dropped. The stack holds code locations only.
export const loggerOptions: FastifyLoggerOptions = {
  level: 'info',
  serializers: {
    req: (req) => ({ method: req.method, url: req.routeOptions?.url ?? 'unknown route' }),
    err: (err: Error & { code?: unknown; statusCode?: unknown }) => ({
      type: err.name,
      stack: err.stack ?? '',
      code: err.code,
      statusCode: err.statusCode,
      message: err.message,
    }),
  },
};

const OVERLAPS: Record<string, string> = {
  appointments_no_double_staff: 'This person already has an appointment at that time.',
  appointments_no_double_room: 'This room is already booked at that time.',
};

export function buildApp(deps: AppDeps): FastifyInstance {
  const app: FastifyInstance = Fastify({
    logger: deps.logger ?? loggerOptions,
    bodyLimit: 1024 * 1024,
    // Behind the AWS load balancer: read the client's address and HTTPS only from headers the load
    // balancer adds, never from anyone else (security review F21). Locally nothing is trusted.
    trustProxy: deps.config.trustedProxies ?? false,
    // Refuse fields we did not ask for instead of quietly dropping them.
    ajv: { customOptions: { removeAdditional: false } },
  });

  securityHeaders(app, { https: !['local', 'test'].includes(deps.config.appEnv) });
  const checkRate = createRateLimiter(deps.rateLimit ?? { max: 600, windowMs: 60_000 });

  app.decorateRequest('userId', '');
  app.decorateRequest('tx', function (this: FastifyRequest) {
    throw new Error('not signed in');
  });

  // Every route needs a valid token unless it is marked public.
  app.addHook('onRequest', async (request) => {
    if (!request.routeOptions.url || request.routeOptions.config.public) return; // unknown routes fall through to 404
    const header = request.headers.authorization ?? '';
    const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header);
    if (!match?.[1]) throw new AuthError('No token');
    const userId = await deps.verifier.verify(match[1]);
    checkRate(userId);
    request.userId = userId;
    request.tx = (work) =>
      deps.db.withUser(userId, async (tx) => {
        // A valid token is not enough: the person must also exist in our users table.
        const me = await tx.query('select 1 from users where id = current_user_id()');
        if (me.rowCount !== 1) throw notSetUp();
        return work(tx);
      });
  });

  app.setErrorHandler((err: Error & { validation?: unknown; statusCode?: number }, request, reply) => {
    if (err instanceof AuthError) {
      return reply.code(401).send({ error: 'Please sign in again.' });
    }
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send(err.details ? { error: err.message, details: err.details } : { error: err.message });
    }
    if ((err as { code?: unknown }).code === 'P0001') {
      // A rule in the database refused the change (raise exception in a trigger). Those messages
      // are fixed, plain-English sentences written in the migrations, with no record data in them.
      return reply.code(400).send({ error: err.message });
    }
    if ((err as { code?: unknown }).code === '23P01') {
      // An exclusion constraint: two appointments at the same time for one person or one room (migration 016).
      const constraint = (err as { constraint?: unknown }).constraint;
      return reply.code(409).send({ error: OVERLAPS[String(constraint)] ?? 'That time overlaps another booking.' });
    }
    if ((err as { code?: unknown }).code === '23505') {
      return reply.code(409).send({ error: 'This already exists.' });
    }
    if (err.statusCode === 413) {
      return reply.code(413).send({ error: 'The file is too large.' });
    }
    if ((err as { code?: unknown }).code === '42501') {
      // The database refused (row-level security or a missing privilege). Routes check roles first,
      // so this is a safety net; log it because it may mean a route forgot a check.
      request.log.warn({ err }, 'database refused a request');
      return reply.code(403).send({ error: 'You do not have permission to do that.' });
    }
    if (err.validation) {
      return reply.code(400).send({ error: 'Some details are not valid.', details: err.message });
    }
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: 'The request could not be handled.' });
    }
    request.log.error({ err }, 'request failed');
    return reply.code(500).send({ error: 'Something went wrong. Please try again.' });
  });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'Not found.' }));

  app.register(healthRoutes);
  if (deps.devSign) {
    app.register(devRoutes, { sign: deps.devSign, accounts: deps.devAccounts ?? (() => []), isDisabled: deps.devIsDisabled ?? (() => false) });
  }
  app.register(meRoutes);
  app.register(patientRoutes);
  app.register(consentRoutes);
  app.register(visitRoutes);
  app.register(reviewRoutes);
  app.register(scanRoutes, { storage: deps.storage });
  app.register(peopleRoutes, { idp: deps.idp });
  app.register(branchRoutes);
  app.register(registrationRoutes);
  app.register(terminologyRoutes);
  app.register(formularyRoutes);
  app.register(stockRoutes);
  app.register(dispensingRoutes);
  app.register(billingRoutes);
  app.register(identityRoutes);
  app.register(accessLogRoutes);
  app.register(appointmentRoutes);
  app.register(programmeRoutes);
  app.register(scanReadingRoutes, { reader: deps.scanReader, settings: deps.config.ai, storage: deps.storage });
  return app;
}
