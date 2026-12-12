// Work inside one practice. The practice id comes from the address (/api/practices/:orgId/...).
// Inside the transaction we look up the caller's roles there (a person may hold several). No role means
// the practice does not exist for this person, and they get "Not found." (never "forbidden", which would
// confirm it exists).
// Row-level security in the database is still the real guard; this gives clean answers.
import type { FastifyRequest } from 'fastify';
import { can, rolesFor, type Ability, type AccessKind, type Role } from '@practice/shared';
import type { Tx } from './db.ts';
import { HttpError, notFound } from './errors.ts';

export interface PracticeContext {
  tx: Tx;
  orgId: string;
  roles: Role[];
}

export function inPractice<T>(request: FastifyRequest, orgId: string, work: (ctx: PracticeContext) => Promise<T>): Promise<T> {
  return request.tx(async (tx) => {
    const r = await tx.query<{ roles: Role[] }>('select my_roles($1::uuid) as roles', [orgId]);
    const roles = r.rows[0]?.roles ?? [];
    if (roles.length === 0) throw notFound();
    return work({ tx, orgId, roles });
  });
}

/** Answer 403 with this message unless the caller holds at least one of these roles. */
export function requireRole(ctx: PracticeContext, roles: readonly Role[], message: string): void {
  if (!ctx.roles.some((r) => roles.includes(r))) throw new HttpError(403, message);
}

/** Answer 403 with this message unless one of the caller's roles allows this (shared/src/roles.ts). */
export function requireAbility(ctx: PracticeContext, ability: Ability, message: string): void {
  requireRole(ctx, rolesFor(ability), message);
}

/** May the caller do this here? */
export const REGISTRATION_NEEDED =
  'You can verify visits once your registration has been checked and while it is current. Enter or renew it on the Registration page.';

/** Verifying needs a practitioner role and a checked, current registration (migration 014). */
export async function requireCheckedRegistration(ctx: PracticeContext): Promise<void> {
  const r = await ctx.tx.query<{ status: string | null }>('select my_registration($1::uuid) as status', [ctx.orgId]);
  if (r.rows[0]?.status !== 'checked') throw new HttpError(403, REGISTRATION_NEEDED);
}

export function allowed(ctx: PracticeContext, ability: Ability): boolean {
  return can(ctx.roles, ability);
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
