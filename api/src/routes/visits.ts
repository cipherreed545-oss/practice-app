// Visits and the per-patient timeline.
//
// - A new visit is always a draft entered by the caller (the database enforces this).
// - Its form data is checked against the JSON Schema of its form version, and keeps that version
//   for life, even when edited later (CLAUDE.md rule 8).
// - The visit's date, type and patient code live in their own columns; the API copies them into the
//   form data and refuses a save where the two disagree.
// - Edits must send back the `version` they read. If someone else saved in between, the edit is refused.
// - Nothing can be deleted. Verifying is a separate step (routes/review.ts), or "save and verify"
//   here for practitioners. The database returns any changed visit to draft (migration 004).
import type { FastifyInstance } from 'fastify';
import type { NewVisit, SavedVisit, SentBack, Timeline, TimelineEntry, Visit, VisitData, VisitEdit, VisitReview, VisitType } from '@practice/shared';
import { HttpError, notFound } from '../errors.ts';
import { allowed, inPractice, logAccess, requireAbility, requireCheckedRegistration, type PracticeContext } from '../practice.ts';

const CLINICAL_ONLY = 'Visits and scans are shown to practitioners, admins and data entry only.';
import { checkVisitData } from '../visitSchema.ts';
import { recordCheck } from '../ai/fieldCheck.ts';
import { findIdentifiers, type RecordedIdentity } from '../identifierCheck.ts';
import { patientParams, uuid } from './schemas.ts';

const EARLIEST_DATE = '1900-01-01';

/** Today's date in India, as YYYY-MM-DD. */
export function todayInIndia(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

const VISIT_COLUMNS = `
  v.id, v.patient_id as "patientId", p.code as "patientCode", v.visit_date as "visitDate",
  v.visit_type as "visitType", v.entry_mode as "entryMode", v.status, v.schema_version as "schemaVersion",
  v.data, v.source_text as "sourceText", v.source_page_ref as "sourcePageRef", v.data_origin as "dataOrigin",
  v.entered_by as "enteredBy", v.verified_by as "verifiedBy", v.verified_at as "verifiedAt", v.created_at as "createdAt",
  v.updated_at::text as "version", v.scan_ids as "scanIds", v.branch_id as "branchId",
  v.ai_run_id as "aiRunId"`;
const FROM_VISITS = 'from visits v join patients p on p.id = v.patient_id and p.org_id = v.org_id';

// ---- schemas -----------------------------------------------------------------------------------

const visitDate = { type: 'string', format: 'date' } as const;
const visitType = { type: 'string', enum: ['first_visit', 'follow_up'] } as const;
const formData = { type: 'object' } as const;
const sourceText = { type: ['string', 'null'], maxLength: 20000 } as const;
const sourcePageRef = { type: ['string', 'null'], maxLength: 100 } as const;
const scanIds = { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', format: 'uuid' } } as const;
const branchId = { type: 'string', format: 'uuid' } as const;

export const visitResponse = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'patientId', 'patientCode', 'visitDate', 'visitType', 'entryMode', 'status', 'schemaVersion', 'data',
    'sourceText', 'sourcePageRef', 'dataOrigin', 'enteredBy', 'verifiedBy', 'verifiedAt', 'createdAt', 'version', 'reviews', 'scanIds',
    'branchId', 'possibleIdentifiers', 'aiRunId'],
  properties: {
    id: { type: 'string' }, patientId: { type: 'string' }, patientCode: { type: 'string' },
    visitDate: { type: 'string' }, visitType: { type: 'string' }, entryMode: { type: 'string' },
    status: { type: 'string' }, schemaVersion: { type: 'string' },
    data: { type: 'object', additionalProperties: true },
    sourceText: { type: ['string', 'null'] }, sourcePageRef: { type: ['string', 'null'] },
    dataOrigin: { type: 'string' }, enteredBy: { type: ['string', 'null'] }, verifiedBy: { type: ['string', 'null'] },
    verifiedAt: { type: ['string', 'null'], format: 'date-time' },
    createdAt: { type: 'string', format: 'date-time' }, version: { type: 'string' },
    scanIds: { type: 'array', items: { type: 'string' } },
    branchId: { type: 'string' },
    possibleIdentifiers: { type: ['array', 'null'], items: { type: 'string' } },
    aiRunId: { type: ['string', 'null'] },
    reviews: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['action', 'note', 'byUser', 'at'],
        properties: { action: { type: 'string' }, note: { type: ['string', 'null'] }, byUser: { type: ['string', 'null'] }, at: { type: 'string', format: 'date-time' } },
      },
    },
  },
} as const;

export const sentBackSchema = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['note', 'byUser', 'at', 'changedSince'],
  properties: { note: { type: 'string' }, byUser: { type: ['string', 'null'] }, at: { type: 'string', format: 'date-time' }, changedSince: { type: 'boolean' } },
} as const;

const savedResponse = {
  type: 'object',
  additionalProperties: false,
  required: ['visit', 'warnings'],
  properties: { visit: visitResponse, warnings: { type: 'array', items: { type: 'string' } } },
} as const;

const strings = { type: 'array', items: { type: 'string' } } as const;
const timelineResponse = {
  type: 'object',
  additionalProperties: false,
  required: ['patient', 'visits'],
  properties: {
    patient: {
      type: 'object', additionalProperties: false, required: ['id', 'code'],
      properties: { id: { type: 'string' }, code: { type: 'string' } },
    },
    visits: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'branchId', 'visitDate', 'visitType', 'entryMode', 'status', 'schemaVersion', 'enteredBy', 'verifiedBy',
          'verifiedAt', 'sentBack', 'daysSincePrevious', 'complaints', 'medicines', 'scanCount'],
        properties: {
          id: { type: 'string' }, branchId: { type: 'string' }, visitDate: { type: 'string' }, visitType: { type: 'string' },
          entryMode: { type: 'string' }, status: { type: 'string' }, schemaVersion: { type: 'string' },
          enteredBy: { type: ['string', 'null'] }, verifiedBy: { type: ['string', 'null'] },
          verifiedAt: { type: ['string', 'null'], format: 'date-time' }, sentBack: sentBackSchema,
          daysSincePrevious: { type: ['integer', 'null'] }, complaints: strings, medicines: strings, scanCount: { type: 'integer' },
        },
      },
    },
  },
} as const;

// ---- helpers -----------------------------------------------------------------------------------

function checkDate(date: string): void {
  if (date < EARLIEST_DATE) throw new HttpError(400, 'The visit date is too far in the past. Check the year.');
  if (date > todayInIndia()) throw new HttpError(400, 'The visit date cannot be in the future.');
}

/** Copy the visit's own columns into the form data, refusing a save where they disagree. */
function withVisitFields(data: VisitData, fields: Record<string, string>): VisitData {
  const out: VisitData = { ...data };
  for (const [key, value] of Object.entries(fields)) {
    if (key in data && data[key] !== null && data[key] !== value) {
      throw new HttpError(400, `The form's ${key.replaceAll('_', ' ')} (${String(data[key])}) does not match the visit (${value}).`);
    }
    out[key] = value;
  }
  return out;
}

const VISIT_FIELDS = ['schema_version', 'patient_id', 'visit_date', 'visit_type'];

/** The form data without the copies of the visit's own columns (they are filled in again on save). */
function withoutVisitFields(data: VisitData): VisitData {
  return Object.fromEntries(Object.entries(data).filter(([k]) => !VISIT_FIELDS.includes(k)));
}

async function patientCode(ctx: PracticeContext, patientId: string): Promise<string> {
  const r = await ctx.tx.query<{ code: string }>('select code from patients where id = $1 and org_id = $2', [patientId, ctx.orgId]);
  const code = r.rows[0]?.code;
  if (!code) throw notFound();
  return code;
}

/** Plain-English notes about the visit's place in the patient's history. They never block a save. */
async function warningsFor(ctx: PracticeContext, patientId: string, visitId: string | null, date: string, type: VisitType) {
  const r = await ctx.tx.query<{ visitDate: string }>(
    `select visit_date as "visitDate" from visits
      where org_id = $1 and patient_id = $2 and visit_type = 'first_visit' and ($3::uuid is null or id <> $3)
      order by visit_date`,
    [ctx.orgId, patientId, visitId],
  );
  const firsts = r.rows.map((x) => x.visitDate);
  const warnings: string[] = [];
  if (type === 'first_visit' && firsts.length > 0) {
    warnings.push(`This patient already has a first visit on ${firsts[0]}. Check whether this should be a follow-up.`);
  }
  if (type === 'follow_up') {
    if (firsts.length === 0) warnings.push('This patient has no first visit yet. Old records are easiest to check when entered in date order.');
    else if (date < firsts[0]!) warnings.push(`This follow-up is dated before the patient's first visit (${firsts[0]}). Check the date.`);
  }
  return warnings;
}

const REVIEW_COLUMNS = `action, note, by_user as "byUser", at`;

/** Practitioners and admins only: places in the visit's text where the patient's recorded name or phone
 *  appears (security review F3). Null for data entry, decided by role alone, so that nothing in the reply
 *  depends on a name they may not read. The name and phone never leave the API. */
async function possibleIdentifiers(ctx: PracticeContext, visit: Omit<Visit, 'reviews' | 'possibleIdentifiers'>): Promise<string[] | null> {
  if (!allowed(ctx, 'identity')) return null;
  const r = await ctx.tx.query<RecordedIdentity>(
    'select full_name as "fullName", phone from patient_identity where patient_id = $1 and org_id = $2', [visit.patientId, ctx.orgId]);
  return findIdentifiers(r.rows[0] ?? null, visit);
}

export const IDENTIFIER_WARNING =
  "This visit may contain the patient's name or phone number. The places are marked on the visit; replace them with [name].";

/** The appointment a new visit is started from: same patient, and only clinicians may start one. */
async function appointmentFor(ctx: PracticeContext, id: string, patientId: string): Promise<{ id: string; branchId: string }> {
  if (!allowed(ctx, 'startConsult')) throw new HttpError(403, 'Only a practitioner or admin can start a consultation.');
  const r = await ctx.tx.query<{ id: string; branchId: string; patientId: string }>(
    'select id, branch_id as "branchId", patient_id as "patientId" from appointments where id = $1 and org_id = $2', [id, ctx.orgId]);
  const a = r.rows[0];
  if (!a) throw new HttpError(400, 'That appointment was not found.');
  if (a.patientId !== patientId) throw new HttpError(400, 'That appointment is for another patient.');
  return a;
}

export async function loadVisit(ctx: PracticeContext, visitId: string): Promise<Visit> {
  const r = await ctx.tx.query<Omit<Visit, 'reviews' | 'possibleIdentifiers'>>(`select ${VISIT_COLUMNS} ${FROM_VISITS} where v.id = $1 and v.org_id = $2`, [visitId, ctx.orgId]);
  const visit = r.rows[0];
  if (!visit) throw notFound();
  const reviews = await ctx.tx.query<VisitReview>(
    `select ${REVIEW_COLUMNS} from visit_reviews where org_id = $1 and visit_id = $2 order by seq`, [ctx.orgId, visitId]);
  return { ...visit, reviews: reviews.rows, possibleIdentifiers: await possibleIdentifiers(ctx, visit) };
}

export type LatestReview = VisitReview & { visitId: string; changedSince: boolean };

/** The latest review of each visit, and whether the visit changed after it. */
export const LATEST_REVIEWS_SQL = `
  select distinct on (r.visit_id) r.visit_id as "visitId", r.action, r.note, r.by_user as "byUser", r.at,
         v.updated_at > r.at as "changedSince"
    from visit_reviews r join visits v on v.id = r.visit_id and v.org_id = r.org_id
   where r.org_id = $1 and r.visit_id = any($2::uuid[])
   order by r.visit_id, r.seq desc`;

/** The practitioner's note, when the latest review of a draft sent it back. */
export function sentBackFrom(latest: LatestReview | undefined, status: string): SentBack | null {
  if (!latest || latest.action !== 'sent_back' || status !== 'draft' || latest.note === null) return null;
  return { note: latest.note, byUser: latest.byUser, at: latest.at, changedSince: latest.changedSince };
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function texts(data: VisitData, section: string, column: string): string[] {
  const items = (data[section] as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .map((i) => (i as Record<string, unknown>)?.[column])
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '');
}

// ---- routes ------------------------------------------------------------------------------------

export async function visitRoutes(app: FastifyInstance) {
  app.post<{ Params: { orgId: string; patientId: string }; Body: NewVisit }>(
    '/api/practices/:orgId/patients/:patientId/visits',
    {
      schema: {
        params: patientParams,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['visitDate', 'visitType', 'entryMode', 'schemaVersion', 'data'],
          properties: {
            visitDate, visitType, entryMode: { type: 'string', enum: ['new', 'historical'] },
            schemaVersion: { type: 'string', minLength: 1, maxLength: 20 }, data: formData, sourceText, sourcePageRef, scanIds, branchId,
            appointmentId: { type: 'string', format: 'uuid' },
          },
        },
        response: { 201: savedResponse },
      },
    },
    async (request, reply) => {
      const body = request.body;
      checkDate(body.visitDate);
      const saved = await inPractice(request, request.params.orgId, async (ctx): Promise<SavedVisit> => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const patientId = request.params.patientId;
        const code = await patientCode(ctx, patientId);
        const data = withVisitFields(body.data, {
          schema_version: body.schemaVersion, patient_id: code, visit_date: body.visitDate, visit_type: body.visitType,
        });
        await checkVisitData(ctx.tx, body.schemaVersion, data);
        const warnings = await warningsFor(ctx, patientId, null, body.visitDate, body.visitType);
        const appointment = body.appointmentId ? await appointmentFor(ctx, body.appointmentId, patientId) : null;
        const r = await ctx.tx.query<{ id: string }>(
          `insert into visits(org_id, patient_id, visit_date, visit_type, entry_mode, schema_version, data, source_text, source_page_ref, scan_ids, branch_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
          [ctx.orgId, patientId, body.visitDate, body.visitType, body.entryMode, body.schemaVersion, data,
            body.sourceText ?? null, body.sourcePageRef ?? null, body.scanIds ?? [], body.branchId ?? appointment?.branchId ?? null],
        );
        if (appointment) {
          // A checked-in patient's consultation starts now; the database links the visit once (migration 016).
          await ctx.tx.query(
            `update appointments set status = case when status = 'checked_in' then 'in_consult' else status end, visit_id = $3
              where id = $1 and org_id = $2`, [appointment.id, ctx.orgId, r.rows[0]!.id]);
        }
        const visit = await loadVisit(ctx, r.rows[0]!.id);
        if (visit.possibleIdentifiers?.length) warnings.push(IDENTIFIER_WARNING);
        return { visit, warnings };
      });
      return reply.code(201).send(saved);
    },
  );

  app.get<{ Params: { orgId: string; visitId: string } }>(
    '/api/practices/:orgId/visits/:visitId',
    {
      schema: {
        params: { type: 'object', required: ['orgId', 'visitId'], additionalProperties: false, properties: { orgId: uuid, visitId: uuid } },
        response: { 200: visitResponse },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const visit = await loadVisit(ctx, request.params.visitId);
        await logAccess(ctx, 'visit', { patientId: visit.patientId, objectId: visit.id });
        return visit;
      }),
  );

  app.patch<{ Params: { orgId: string; visitId: string }; Body: VisitEdit }>(
    '/api/practices/:orgId/visits/:visitId',
    {
      schema: {
        params: { type: 'object', required: ['orgId', 'visitId'], additionalProperties: false, properties: { orgId: uuid, visitId: uuid } },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['version'],
          minProperties: 2,
          properties: {
            version: { type: 'string', minLength: 1, maxLength: 64 }, visitDate, visitType, data: formData, sourceText, sourcePageRef,
            scanIds, branchId, verify: { type: 'boolean' },
            checkedFields: { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 300 } },
          },
        },
        response: { 200: savedResponse },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<SavedVisit> => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const body = request.body;
        const current = await loadVisit(ctx, request.params.visitId);
        if (current.status === 'verified' && !allowed(ctx, 'editVerified')) {
          throw new HttpError(403, 'This visit has been verified. Only a practitioner or admin can change it.');
        }
        if (body.verify && !allowed(ctx, 'verify')) throw new HttpError(403, 'Only a practitioner can verify a visit.');
        if (body.verify) await requireCheckedRegistration(ctx);
        if (body.version !== current.version) {
          throw new HttpError(409, 'This visit was changed by someone else. Reload it to see the latest version.');
        }
        const date = body.visitDate ?? current.visitDate;
        const type = body.visitType ?? current.visitType;
        if (body.visitDate) checkDate(date);
        // The visit keeps the form version it was first saved under.
        // Without new form data, keep the saved data and refresh its copies of date and type.
        const data = withVisitFields(body.data ?? withoutVisitFields(current.data), {
          schema_version: current.schemaVersion, patient_id: current.patientCode, visit_date: date, visit_type: type,
        });
        await checkVisitData(ctx.tx, current.schemaVersion, data);
        const r = await ctx.tx.query(
          `update visits set visit_date = $3, visit_type = $4, data = $5,
                  source_text = $6, source_page_ref = $7, scan_ids = $9, branch_id = $10
            where id = $1 and org_id = $2 and updated_at = $8::timestamptz`,
          [current.id, ctx.orgId, date, type, data,
            'sourceText' in body ? body.sourceText : current.sourceText,
            'sourcePageRef' in body ? body.sourcePageRef : current.sourcePageRef,
            current.version, body.scanIds ?? current.scanIds, body.branchId ?? current.branchId],
        );
        if (r.rowCount !== 1) throw new HttpError(409, 'This visit was changed by someone else. Reload it to see the latest version.');
        // The database has returned a changed visit to draft. Verifying is a separate step, in the same transaction.
        if (body.verify) {
          await recordCheck(ctx, current.id, body.checkedFields);
          await ctx.tx.query("update visits set status = 'verified' where id = $1 and org_id = $2 and status = 'draft'", [current.id, ctx.orgId]);
        }
        const warnings = await warningsFor(ctx, current.patientId, current.id, date, type);
        const visit = await loadVisit(ctx, current.id);
        if (current.status === 'verified' && visit.status === 'draft') {
          warnings.unshift('This visit went back to draft and needs verifying again.');
        }
        if (visit.possibleIdentifiers?.length) warnings.push(IDENTIFIER_WARNING);
        return { visit, warnings };
      }),
  );

  app.get<{ Params: { orgId: string; patientId: string } }>(
    '/api/practices/:orgId/patients/:patientId/timeline',
    { schema: { params: patientParams, response: { 200: timelineResponse } } },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<Timeline> => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const patientId = request.params.patientId;
        const code = await patientCode(ctx, patientId);
        await logAccess(ctx, 'timeline', { patientId });
        const r = await ctx.tx.query<Omit<Visit, 'reviews' | 'possibleIdentifiers'>>(
          `select ${VISIT_COLUMNS} ${FROM_VISITS}
            where v.org_id = $1 and v.patient_id = $2
            order by v.visit_date, v.created_at, v.id`,
          [ctx.orgId, patientId],
        );
        const latest = await ctx.tx.query<LatestReview>(LATEST_REVIEWS_SQL, [ctx.orgId, r.rows.map((v) => v.id)]);
        const latestByVisit = new Map(latest.rows.map((x) => [x.visitId, x]));
        let previous: string | null = null;
        const visits: TimelineEntry[] = r.rows.map((v) => {
          const entry: TimelineEntry = {
            id: v.id, branchId: v.branchId, visitDate: v.visitDate, visitType: v.visitType, entryMode: v.entryMode, status: v.status,
            schemaVersion: v.schemaVersion, enteredBy: v.enteredBy, verifiedBy: v.verifiedBy, verifiedAt: v.verifiedAt,
            sentBack: sentBackFrom(latestByVisit.get(v.id), v.status),
            daysSincePrevious: previous === null ? null : daysBetween(previous, v.visitDate),
            complaints: texts(v.data, 'complaints', 'complaint'),
            medicines: texts(v.data, 'prescription', 'medicine'),
            scanCount: v.scanIds.length,
          };
          previous = v.visitDate;
          return entry;
        });
        return { patient: { id: patientId, code }, visits };
      }),
  );
}
