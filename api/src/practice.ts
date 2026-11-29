// Work inside one practice. The practice id comes from the address (/api/practices/:orgId/...).
// Inside the transaction we look up the caller's role there. No role means the practice does not
// exist for this person, and they get "Not found." (never "forbidden", which would confirm it exists).
// Row-level security in the database is still the real guard; this gives clean answers.
import type { FastifyRequest } from 'fastify';
import type { AccessKind, Role } from '@practice/shared';
import type { Tx } from './db.ts';
import { HttpError, notFound } from './errors.ts';

export interface PracticeContext {
  tx: Tx;
  orgId: string;
  role: Role;
}

export function inPractice<T>(request: FastifyRequest, orgId: string, work: (ctx: PracticeContext) => Promise<T>): Promise<T> {
  return request.tx(async (tx) => {
    const r = await tx.query<{ role: Role | null }>('select my_role($1::uuid) as role', [orgId]);
    const role = r.rows[0]?.role;
    if (!role) throw notFound();
    return work({ tx, orgId, role });
  });
}

export function requireRole(ctx: PracticeContext, roles: readonly Role[], message: string): void {
  if (!roles.includes(ctx.role)) throw new HttpError(403, message);
}

/**
 * Record that the signed-in person viewed a record (migration 007). Runs in the same transaction as
 * the read, so a read that cannot be logged does not happen. Search words are never passed here.
 */
export async function logAccess(
  ctx: PracticeContext, kind: AccessKind, opts: { patientId?: string; objectId?: string; count?: number } = {},
): Promise<void> {
  await ctx.tx.query('select log_access($1, $2, $3, $4, $5)',
    [ctx.orgId, kind, opts.patientId ?? null, opts.objectId ?? null, opts.count ?? null]);
}

/** Load a patient of this practice, or answer "Not found." */
export async function requirePatient(ctx: PracticeContext, patientId: string): Promise<void> {
  const r = await ctx.tx.query('select 1 from patients where id = $1 and org_id = $2', [patientId, ctx.orgId]);
  if (r.rowCount !== 1) throw notFound();
}
