// Protective HTTP headers and a per-person request limit.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { HttpError } from './errors.ts';

/**
 * Sent with every API reply:
 * - never cache: replies can contain patient data, and clinic computers are often shared;
 * - do not guess content types, do not show inside frames, send no referrer, same-site use only;
 * - the API serves data, never pages, so its content policy allows nothing to run.
 * HSTS (always use HTTPS) only outside local development, where there is no HTTPS.
 */
export function securityHeaders(app: FastifyInstance, opts: { https: boolean }) {
  app.addHook('onSend', async (_request, reply: FastifyReply, payload) => {
    reply.header('cache-control', 'no-store, private');
    reply.header('pragma', 'no-cache');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (opts.https) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    return payload;
  });
}

export interface RateLimit {
  /** Requests allowed per person in each window. */
  max: number;
  windowMs: number;
  now?: () => number;
}

/**
 * A simple per-person limit, counted in this API process. It stops runaway scripts and scraping by
 * a signed-in account; the AWS web firewall adds limits per network address in front (Phase 7).
 */
export function createRateLimiter({ max, windowMs, now = Date.now }: RateLimit) {
  const windows = new Map<string, { start: number; count: number }>();
  return (userId: string) => {
    const t = now();
    const w = windows.get(userId);
    if (!w || t - w.start >= windowMs) {
      windows.set(userId, { start: t, count: 1 });
      if (windows.size > 10_000) for (const [k, v] of windows) if (t - v.start >= windowMs) windows.delete(k);
      return;
    }
    w.count += 1;
    if (w.count > max) throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
  };
}
