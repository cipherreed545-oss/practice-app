// A practitioner's field-by-field check of a visit filled in by AI (step 5c), recorded just before
// verifying it. Migration 030 refuses to verify such a visit unless this check, by the person
// verifying, of the visit exactly as it is now, is in ai_feedback.
import { compareFields, type FieldComparison } from '@practice/shared';
import { HttpError } from '../errors.ts';
import type { PracticeContext } from '../practice.ts';

/** The fields of an AI-filled visit to show and tick: what was read beside what the visit holds now. */
export async function fieldsToCheck(ctx: PracticeContext, visitId: string): Promise<{ runId: string; version: string; fields: FieldComparison[] } | null> {
  const r = await ctx.tx.query<{ runId: string | null; output: { data?: unknown } | null; data: unknown; version: string }>(
    `select v.ai_run_id as "runId", a.output, v.data, v.updated_at::text as version
       from visits v left join ai_runs a on a.id = v.ai_run_id and a.org_id = v.org_id
      where v.id = $1 and v.org_id = $2`, [visitId, ctx.orgId]);
  const row = r.rows[0];
  if (!row?.runId) return null;
  return { runId: row.runId, version: row.version, fields: compareFields(row.output?.data ?? {}, row.data) };
}

/**
 * Record the check before verifying. Every field the reading filled in (kept, changed or removed)
 * must be ticked; fields the practitioner added themselves need no tick. Does nothing for a visit
 * that was not filled in by AI.
 */
export async function recordCheck(ctx: PracticeContext, visitId: string, checkedFields: string[] | undefined): Promise<void> {
  const check = await fieldsToCheck(ctx, visitId);
  if (!check) return;
  const ticked = new Set(checkedFields ?? []);
  const missing = check.fields.filter((f) => f.outcome !== 'added' && !ticked.has(f.field));
  if (missing.length > 0) {
    throw new HttpError(400, missing.length === 1
      ? 'Tick every field filled in by AI before verifying: 1 field is not ticked yet.'
      : `Tick every field filled in by AI before verifying: ${missing.length} fields are not ticked yet.`);
  }
  await ctx.tx.query(
    `insert into ai_feedback(org_id, visit_id, ai_run_id, visit_version, fields) values ($1, $2, $3, $4::timestamptz, $5)`,
    [ctx.orgId, visitId, check.runId, check.version, Object.fromEntries(check.fields.map((f) => [f.field, f.outcome]))]);
}
