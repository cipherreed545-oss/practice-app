// Reading scanned pages with AI into a draft visit (clinic suite step 5).
//
// Before anything is sent, inside one transaction as the signed-in person:
//   - reading is switched on for this API (AI_SCAN_READER) and the practice allows the frontier AI
//     service (organizations.allow_frontier_api, set by the platform owner only);
//   - the caller may enter visits; the patient's latest consent for "ai_scan_reading" is given;
//   - every page is this patient's, active, not an identity page and not page 1;
//   - the practice is under its daily limit of readings.
// Then the page images are read from storage, made upright and smaller, and sent to the reader with
// the form's schema. Nothing that identifies the patient is sent.
// Every reading is logged in ai_runs, including failures (in their own transaction, so the log stays
// when the request fails). A successful reading becomes a draft visit linked to its run; the database
// marks it ai_extracted, and a practitioner must check every field before it can be verified.
import type { FastifyInstance } from 'fastify';
import type { AiAccuracy, AiFieldCheck, AiRun, FieldAccuracy, NewScanReading, ScanReadingResult, ScanReadingStatus, VisitType } from '@practice/shared';
import type { AiSettings } from '../config.ts';
import { HttpError, notFound } from '../errors.ts';
import type { RecordedIdentity } from '../identifierCheck.ts';
import { allowed, inPractice, logAccess, requireAbility, requirePatient, type PracticeContext } from '../practice.ts';
import { fieldsToCheck } from '../ai/fieldCheck.ts';
import type { Storage } from '../storage.ts';
import { checkVisitData } from '../visitSchema.ts';
import { ReaderError, type ScanReader } from '../ai/reader.ts';
import { AnswerError, SYSTEM_PROMPT, buildPrompt, costOf, preparePage, readAnswer, type Reading } from '../ai/scanReading.ts';
import { IDENTIFIER_WARNING, loadVisit, todayInIndia } from './visits.ts';
import { patientParams, uuid } from './schemas.ts';

const CLINICAL_ONLY = 'Visits and scans are shown to practitioners, admins and data entry only.';
const SWITCHED_OFF = 'Reading pages with AI is switched off.';
const NOT_ALLOWED = 'This practice has not been set up to read pages with AI.';
const NO_CONSENT = 'The patient has not agreed to their pages being read with AI. Record their consent first.';
const READ_TIMEOUT_MS = 120_000;

const AI_RUN_COLUMNS = `id, provider, model, status, scan_ids as "scanIds", error, input_tokens as "inputTokens",
  output_tokens as "outputTokens", cost_usd::float8 as "costUsd", duration_ms as "durationMs",
  requested_by as "requestedBy", requested_at as "requestedAt"`;

export const aiRunResponse = {
  type: 'object', additionalProperties: false,
  required: ['id', 'provider', 'model', 'status', 'scanIds', 'error', 'inputTokens', 'outputTokens', 'costUsd', 'durationMs', 'requestedBy', 'requestedAt'],
  properties: {
    id: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' }, status: { type: 'string' },
    scanIds: { type: 'array', items: { type: 'string' } }, error: { type: ['string', 'null'] },
    inputTokens: { type: ['integer', 'null'] }, outputTokens: { type: ['integer', 'null'] }, costUsd: { type: ['number', 'null'] },
    durationMs: { type: ['integer', 'null'] }, requestedBy: { type: ['string', 'null'] }, requestedAt: { type: 'string', format: 'date-time' },
  },
} as const;

/** Why reading cannot be used here, or null when it can. Practice-level checks only. */
async function blocker(ctx: PracticeContext, reader: ScanReader | undefined): Promise<string | null> {
  if (!reader) return SWITCHED_OFF;
  const r = await ctx.tx.query<{ allow: boolean }>('select allow_frontier_api as allow from organizations where id = $1', [ctx.orgId]);
  if (!r.rows[0]?.allow) return NOT_ALLOWED;
  return null;
}

async function consentGiven(ctx: PracticeContext, patientId: string): Promise<boolean> {
  const r = await ctx.tx.query<{ status: string }>(
    `select status from patient_consents where org_id = $1 and patient_id = $2 and purpose = 'ai_scan_reading'
      order by seq desc limit 1`, [ctx.orgId, patientId]);
  return r.rows[0]?.status === 'given';
}

interface Page { id: string; key: string; rotation: number; pageNumber: number | null; identity: boolean; status: string }

async function pagesToRead(ctx: PracticeContext, patientId: string, scanIds: string[]): Promise<Page[]> {
  const r = await ctx.tx.query<Page>(
    `select id, object_key as key, rotation, page_number as "pageNumber", is_identity_page as identity, status
       from scans where org_id = $1 and patient_id = $2 and id = any($3::uuid[])`, [ctx.orgId, patientId, scanIds]);
  const byId = new Map(r.rows.map((p) => [p.id, p]));
  const pages = scanIds.map((id) => byId.get(id));
  if (pages.some((p) => !p)) throw new HttpError(400, 'Choose pages of this patient only.');
  for (const p of pages as Page[]) {
    if (p.identity) throw new HttpError(400, 'Identity pages are never read with AI. Leave them out.');
    if (p.pageNumber === 1) throw new HttpError(400, 'Page 1 holds the patient\'s details and is never read with AI. Leave it out.');
    if (p.status !== 'active') throw new HttpError(400, 'A withdrawn page cannot be read.');
  }
  return pages as Page[];
}

async function underDailyLimit(ctx: PracticeContext, limit: number): Promise<boolean> {
  const r = await ctx.tx.query<{ n: number }>(
    `select count(*)::int as n from ai_runs where org_id = $1
        and requested_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`, [ctx.orgId]);
  return (r.rows[0]?.n ?? 0) < limit;
}

function pageRef(pages: Page[]): string | null {
  const numbers = pages.map((p) => p.pageNumber).filter((n): n is number => n !== null);
  if (numbers.length === 0) return null;
  return numbers.length === 1 ? `Page ${numbers[0]}` : `Pages ${numbers.join(', ')}`;
}

export async function scanReadingRoutes(app: FastifyInstance, opts: { reader?: ScanReader; settings: AiSettings; storage: Storage }) {
  const { reader, settings, storage } = opts;

  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/scan-reading',
    {
      schema: {
        params: { type: 'object', required: ['orgId'], additionalProperties: false, properties: { orgId: uuid } },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['available', 'reason', 'maxPages'],
            properties: { available: { type: 'boolean' }, reason: { type: ['string', 'null'] }, maxPages: { type: 'integer' } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<ScanReadingStatus> => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const reason = await blocker(ctx, reader);
        return { available: reason === null, reason, maxPages: settings.maxPages };
      }),
  );

  app.post<{ Params: { orgId: string; patientId: string }; Body: NewScanReading }>(
    '/api/practices/:orgId/patients/:patientId/scan-readings',
    {
      schema: {
        params: patientParams,
        body: {
          type: 'object', additionalProperties: false, required: ['scanIds', 'visitDate', 'visitType', 'schemaVersion'],
          properties: {
            scanIds: { type: 'array', minItems: 1, maxItems: settings.maxPages, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
            visitDate: { type: 'string', format: 'date' },
            visitType: { type: 'string', enum: ['first_visit', 'follow_up'] },
            schemaVersion: { type: 'string', minLength: 1, maxLength: 20 },
            branchId: { type: 'string', format: 'uuid' },
          },
        },
        response: {
          201: {
            type: 'object', additionalProperties: false, required: ['visit', 'run', 'warnings'],
            properties: { visit: { type: 'object', additionalProperties: true }, run: aiRunResponse, warnings: { type: 'array', items: { type: 'string' } } },
          },
        },
      },
    },
    async (request, reply) => {
      const { orgId, patientId } = request.params;
      const body = request.body;
      if (body.visitDate < '1900-01-01') throw new HttpError(400, 'The visit date is too far in the past. Check the year.');
      if (body.visitDate > todayInIndia()) throw new HttpError(400, 'The visit date cannot be in the future.');

      // 1. Every check, and what the reading needs, as the signed-in person.
      const prep = await inPractice(request, orgId, async (ctx) => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        await requirePatient(ctx, patientId);
        const reason = await blocker(ctx, reader);
        if (reason) throw new HttpError(reason === SWITCHED_OFF ? 503 : 403, reason);
        if (!(await consentGiven(ctx, patientId))) throw new HttpError(403, NO_CONSENT);
        const pages = await pagesToRead(ctx, patientId, body.scanIds);
        if (!(await underDailyLimit(ctx, settings.dailyLimitPerPractice))) {
          throw new HttpError(429, 'This practice has reached today\'s limit of AI readings. Try again tomorrow.');
        }
        const s = await ctx.tx.query<{ schema: object }>('select schema from schema_versions where version = $1', [body.schemaVersion]);
        const schema = s.rows[0]?.schema;
        if (!schema) throw new HttpError(400, `Form version ${body.schemaVersion} is not available.`);
        // The recorded name and phone, to replace them in the answer. Only read when the caller may read them;
        // the reader is told to write [name] in any case.
        let identity: RecordedIdentity | null = null;
        if (allowed(ctx, 'identity')) {
          const r = await ctx.tx.query<RecordedIdentity>('select full_name as "fullName", phone from patient_identity where patient_id = $1 and org_id = $2', [patientId, orgId]);
          identity = r.rows[0] ?? null;
        }
        return { pages, schema, identity };
      });

      // 2. The reading itself, outside any transaction.
      const started = Date.now();
      let tokens: { inputTokens: number | null; outputTokens: number | null } = { inputTokens: null, outputTokens: null };
      let reading: Reading | null = null;
      let failure: string | null = null;
      try {
        const images = [];
        for (const p of prep.pages) {
          const chunks: Buffer[] = [];
          for await (const c of await storage.get(p.key)) chunks.push(c as Buffer);
          images.push(await preparePage(Buffer.concat(chunks), p.rotation));
        }
        const answer = await reader!.read({
          system: SYSTEM_PROMPT, prompt: buildPrompt(prep.schema, body.visitType), pages: images, signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        });
        tokens = { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens };
        reading = readAnswer(answer.text, prep.schema, body.visitType, prep.identity);
      } catch (err) {
        if (err instanceof ReaderError || err instanceof AnswerError) {
          failure = err.message;
        } else {
          request.log.error({ err }, 'scan reading failed');
          failure = 'The pages could not be read. Try again.';
        }
      }
      const durationMs = Date.now() - started;

      // 3. Log the run; on success, make the draft visit in the same transaction.
      const prices = { input: settings.priceInputPerMTok, output: settings.priceOutputPerMTok };
      const logRun = async (ctx: PracticeContext, output: object | null, error: string | null): Promise<AiRun> => {
        const r = await ctx.tx.query<AiRun>(
          `insert into ai_runs(org_id, patient_id, task, provider, model, scan_ids, status, output, error,
                               input_tokens, output_tokens, cost_usd, duration_ms)
           values ($1, $2, 'scan_reading', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning ${AI_RUN_COLUMNS}`,
          [orgId, patientId, reader!.name, reader!.model, body.scanIds, output ? 'succeeded' : 'failed', output, error,
            tokens.inputTokens, tokens.outputTokens, costOf(tokens.inputTokens, tokens.outputTokens, prices), durationMs]);
        return r.rows[0]!;
      };
      const fail = async (message: string): Promise<never> => {
        // Its own transaction, so the failure stays in the log although the request fails.
        await inPractice(request, orgId, (ctx) => logRun(ctx, null, message));
        throw new HttpError(502, message);
      };
      if (failure || !reading) return fail(failure ?? 'The answer could not be read as a form.');

      const done = reading;
      const result = await inPractice(request, orgId, async (ctx): Promise<ScanReadingResult | null> => {
        const code = (await ctx.tx.query<{ code: string }>('select code from patients where id = $1 and org_id = $2', [patientId, orgId])).rows[0]?.code;
        if (!code) throw notFound();
        const data = { ...done.data, schema_version: body.schemaVersion, patient_id: code, visit_date: body.visitDate, visit_type: body.visitType as VisitType };
        try {
          await checkVisitData(ctx.tx, body.schemaVersion, data);
        } catch {
          return null;   // cannot happen after readAnswer's checks; logged as a failed reading below
        }
        const run = await logRun(ctx, { visit_date: done.visitDate, source_text: done.sourceText, data: done.data }, null);
        const v = await ctx.tx.query<{ id: string }>(
          `insert into visits(org_id, patient_id, visit_date, visit_type, entry_mode, schema_version, data, source_text,
                              source_page_ref, scan_ids, branch_id, ai_run_id)
           values ($1, $2, $3, $4, 'historical', $5, $6, $7, $8, $9, $10, $11) returning id`,
          [orgId, patientId, body.visitDate, body.visitType, body.schemaVersion, data, done.sourceText,
            pageRef(prep.pages), body.scanIds, body.branchId ?? null, run.id]);
        const visit = await loadVisit(ctx, v.rows[0]!.id);
        const warnings = ['Filled in by AI from the pages. A practitioner must check every field before this visit can be verified.'];
        if (done.visitDate && done.visitDate !== body.visitDate) {
          warnings.push(`The pages seem to say ${done.visitDate}, but the visit was saved for ${body.visitDate}. Check the date.`);
        }
        if (done.dropped > 0) {
          warnings.push(done.dropped === 1 ? '1 value read from the pages did not fit the form and was left out.'
            : `${done.dropped} values read from the pages did not fit the form and were left out.`);
        }
        if (done.redacted > 0) warnings.push('The patient\'s name or phone number was found in what was read and replaced.');
        if (visit.possibleIdentifiers?.length) warnings.push(IDENTIFIER_WARNING);
        return { visit, run, warnings };
      });
      if (!result) return fail('The answer did not fit the form.');
      return reply.code(201).send(result);
    },
  );

  app.get<{ Params: { orgId: string; runId: string } }>(
    '/api/practices/:orgId/ai-runs/:runId',
    {
      schema: {
        params: { type: 'object', required: ['orgId', 'runId'], additionalProperties: false, properties: { orgId: uuid, runId: uuid } },
        response: { 200: { type: 'object', additionalProperties: false, required: ['run', 'output'], properties: { run: aiRunResponse, output: { type: ['object', 'null'], additionalProperties: true } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const r = await ctx.tx.query<AiRun & { output: object | null; patientId: string }>(
          `select ${AI_RUN_COLUMNS}, output, patient_id as "patientId" from ai_runs where id = $1 and org_id = $2`, [request.params.runId, ctx.orgId]);
        const row = r.rows[0];
        if (!row) throw notFound();
        const { output, patientId, ...run } = row;
        await logAccess(ctx, 'visit', { patientId, objectId: run.id });
        return { run, output };
      }),
  );

  // The fields of a visit filled in by AI, for the practitioner to tick before verifying (step 5c).
  app.get<{ Params: { orgId: string; visitId: string } }>(
    '/api/practices/:orgId/visits/:visitId/ai-check',
    {
      schema: {
        params: { type: 'object', required: ['orgId', 'visitId'], additionalProperties: false, properties: { orgId: uuid, visitId: uuid } },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['runId', 'version', 'fields'],
            properties: {
              runId: { type: 'string' }, version: { type: 'string' },
              fields: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false, required: ['field', 'read', 'current', 'outcome'],
                  properties: { field: { type: 'string' }, read: {}, current: {}, outcome: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<AiFieldCheck> => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const visit = await loadVisit(ctx, request.params.visitId);
        const check = await fieldsToCheck(ctx, visit.id);
        if (!check) throw new HttpError(404, 'This visit was not filled in by AI.');
        await logAccess(ctx, 'visit', { patientId: visit.patientId, objectId: visit.id });
        return { runId: check.runId, version: visit.version, fields: check.fields };
      }),
  );

  // Per field, how often what AI read was kept, changed, added or removed by the practitioner who checked it.
  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/ai-accuracy',
    {
      schema: {
        params: { type: 'object', required: ['orgId'], additionalProperties: false, properties: { orgId: uuid } },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['checkedVisits', 'fields'],
            properties: {
              checkedVisits: { type: 'integer' },
              fields: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false, required: ['field', 'kept', 'changed', 'added', 'removed', 'total'],
                  properties: {
                    field: { type: 'string' }, kept: { type: 'integer' }, changed: { type: 'integer' }, added: { type: 'integer' },
                    removed: { type: 'integer' }, total: { type: 'integer' },
                  },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<AiAccuracy> => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const n = await ctx.tx.query<{ n: number }>('select count(distinct visit_id)::int as n from ai_feedback where org_id = $1', [ctx.orgId]);
        const r = await ctx.tx.query<FieldAccuracy>(
          `select field, kept::int, changed::int, added::int, removed::int, total::int
             from ai_field_accuracy where org_id = $1 order by total desc, field`, [ctx.orgId]);
        return { checkedVisits: n.rows[0]?.n ?? 0, fields: r.rows };
      }),
  );
}
