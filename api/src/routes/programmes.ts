// Panchakarma programmes (clinic suite step 7, migration 040).
//
// - Templates: everyone who sees programmes reads them; admins and practitioners add and retire them.
// - Programmes: admins, practitioners, visiting practitioners and therapists see them; admins,
//   practitioners and visiting practitioners plan, book, cancel, stop and record procedure consent.
//   Front desk, pharmacists and data entry get a plain 403 (front desk still sees the booked therapy
//   appointments in the calendar).
// - Booking a whole programme is all or nothing: the database books every open session as a therapy
//   appointment with one therapist and one room, or nothing, and names each day that failed.
// - Therapists start and finish their own therapy appointments (appointments.ts) and write notes.
// - Every answer that shows programmes is in the access log ('programmes'), with the patient where
//   there is one. Programmes never carry names, only patient codes.
import type { FastifyInstance } from 'fastify';
import {
  CURRENT_PROCEDURE_FORMS, PROGRAMME_PHASES,
  type NewTemplate, type ProgrammeConsent, type ProgrammeDetail, type ProgrammeSession, type ProgrammeSummary,
  type ProgrammeTemplate, type SessionListItem, type SessionNote, type TemplateItem,
} from '@practice/shared';
import { HttpError, notFound } from '../errors.ts';
import { inPractice, logAccess, requireAbility, requirePatient, type PracticeContext } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';

const SEE = 'Programmes are shown to admins, practitioners and therapists only.';
const PLAN = 'Only practitioners and admins plan and book programmes.';
const TEMPLATES = 'Only admins and practitioners change programme templates.';
const NOTES = 'Only therapists, practitioners and admins write session notes.';
const MAX_RANGE_DAYS = 31;

// ---- schemas -------------------------------------------------------------------------------------

const dateTime = { type: 'string', format: 'date-time' } as const;
const date = { type: 'string', format: 'date' } as const;
const nullableString = { type: ['string', 'null'] } as const;
const text = (max: number) => ({ type: 'string', minLength: 1, maxLength: max, pattern: '\\S' }) as const;
const idParams = (name: string) => ({
  type: 'object', required: ['orgId', name], additionalProperties: false, properties: { orgId: uuid, [name]: uuid },
}) as const;

const itemSchema = {
  type: 'object', additionalProperties: false,
  required: ['dayNo', 'position', 'phase', 'therapy', 'minutes', 'oilMedicineId', 'oilMedicine', 'oilQuantity'],
  properties: {
    dayNo: { type: 'integer' }, position: { type: 'integer' }, phase: { type: 'string' }, therapy: { type: 'string' },
    minutes: { type: 'integer' }, oilMedicineId: nullableString, oilMedicine: nullableString,
    oilQuantity: { type: ['integer', 'null'] },
  },
} as const;
const templateSchema = {
  type: 'object', additionalProperties: false, required: ['id', 'name', 'days', 'description', 'status', 'items'],
  properties: {
    id: { type: 'string' }, name: { type: 'string' }, days: { type: 'integer' }, description: nullableString,
    status: { type: 'string' }, items: { type: 'array', items: itemSchema },
  },
} as const;
const balanceSchema = {
  type: 'object', additionalProperties: false, required: ['included', 'done', 'cancelled', 'remaining', 'booked'],
  properties: {
    included: { type: 'integer' }, done: { type: 'integer' }, cancelled: { type: 'integer' },
    remaining: { type: 'integer' }, booked: { type: 'integer' },
  },
} as const;
const summaryProperties = {
  id: { type: 'string' }, branchId: { type: 'string' }, patientId: { type: 'string' }, patientCode: { type: 'string' },
  templateId: { type: 'string' }, name: { type: 'string' }, days: { type: 'integer' }, startDate: { type: 'string' },
  endDate: { type: 'string' }, status: { type: 'string' }, stopReason: nullableString, consentGiven: { type: 'boolean' },
  balance: balanceSchema,
} as const;
const summaryRequired = ['id', 'branchId', 'patientId', 'patientCode', 'templateId', 'name', 'days', 'startDate', 'endDate',
  'status', 'stopReason', 'consentGiven', 'balance'] as const;
const summarySchema = { type: 'object', additionalProperties: false, required: summaryRequired, properties: summaryProperties } as const;
const sessionSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'dayNo', 'date', 'position', 'phase', 'therapy', 'minutes', 'oilMedicineId', 'oilMedicine', 'oilQuantity',
    'status', 'cancelReason', 'doneAt', 'oilUsed', 'appointment'],
  properties: {
    id: { type: 'string' }, dayNo: { type: 'integer' }, date: { type: 'string' }, position: { type: 'integer' },
    phase: { type: 'string' }, therapy: { type: 'string' }, minutes: { type: 'integer' }, oilMedicineId: nullableString,
    oilMedicine: nullableString, oilQuantity: { type: ['integer', 'null'] }, status: { type: 'string' },
    cancelReason: nullableString, doneAt: { type: ['string', 'null'], format: 'date-time' },
    oilUsed: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['batchId', 'batchNo', 'unit', 'used'],
        properties: { batchId: { type: 'string' }, batchNo: { type: 'string' }, unit: { type: 'string' }, used: { type: 'integer' } },
      },
    },
    appointment: {
      type: ['object', 'null'], additionalProperties: false, required: ['id', 'staffId', 'roomId', 'startsAt', 'endsAt', 'status'],
      properties: {
        id: { type: 'string' }, staffId: nullableString, roomId: nullableString, startsAt: dateTime, endsAt: dateTime,
        status: { type: 'string' },
      },
    },
  },
} as const;
const consentSchema = {
  type: 'object', additionalProperties: false,
  required: ['status', 'givenBy', 'noticeVersion', 'scanId', 'recordedBy', 'recordedAt'],
  properties: {
    status: { type: 'string' }, givenBy: { type: 'string' }, noticeVersion: { type: 'string' }, scanId: nullableString,
    recordedBy: nullableString, recordedAt: dateTime,
  },
} as const;
const noteSchema = {
  type: 'object', additionalProperties: false, required: ['id', 'sessionId', 'note', 'createdBy', 'createdAt'],
  properties: { id: { type: 'string' }, sessionId: { type: 'string' }, note: { type: 'string' }, createdBy: nullableString, createdAt: dateTime },
} as const;
const detailSchema = {
  type: 'object', additionalProperties: false, required: [...summaryRequired, 'sessions', 'consents', 'notes'],
  properties: {
    ...summaryProperties,
    sessions: { type: 'array', items: sessionSchema },
    consents: { type: 'array', items: consentSchema },
    notes: { type: 'array', items: noteSchema },
  },
} as const;
const sessionListSchema = {
  type: 'object', additionalProperties: false,
  required: ['sessionId', 'programmeId', 'programmeName', 'patientId', 'patientCode', 'dayNo', 'days', 'phase', 'therapy',
    'minutes', 'status', 'consentGiven', 'appointmentId', 'staffId', 'roomId', 'startsAt', 'endsAt', 'appointmentStatus'],
  properties: {
    sessionId: { type: 'string' }, programmeId: { type: 'string' }, programmeName: { type: 'string' }, patientId: { type: 'string' },
    patientCode: { type: 'string' }, dayNo: { type: 'integer' }, days: { type: 'integer' }, phase: { type: 'string' },
    therapy: { type: 'string' }, minutes: { type: 'integer' }, status: { type: 'string' }, consentGiven: { type: 'boolean' },
    appointmentId: { type: 'string' }, staffId: nullableString, roomId: nullableString, startsAt: dateTime, endsAt: dateTime,
    appointmentStatus: { type: 'string' },
  },
} as const;

// ---- reading ---------------------------------------------------------------------------------------

async function loadTemplates(ctx: PracticeContext, id?: string): Promise<ProgrammeTemplate[]> {
  const t = await ctx.tx.query<Omit<ProgrammeTemplate, 'items'>>(
    `select id, name, days, description, status from programme_templates
      where org_id = $1 and ($2::uuid is null or id = $2) order by status, lower(name)`, [ctx.orgId, id ?? null]);
  const items = await ctx.tx.query<TemplateItem & { templateId: string }>(
    `select i.template_id as "templateId", i.day_no as "dayNo", i.position, i.phase, i.therapy, i.minutes,
            i.oil_medicine_id as "oilMedicineId", f.name as "oilMedicine", i.oil_quantity as "oilQuantity"
       from programme_template_items i left join formulary f on f.id = i.oil_medicine_id
      where i.org_id = $1 and ($2::uuid is null or i.template_id = $2) order by i.day_no, i.position`, [ctx.orgId, id ?? null]);
  return t.rows.map((row) => ({
    ...row,
    items: items.rows.filter((i) => i.templateId === row.id).map(({ templateId: _t, ...i }) => i),
  }));
}

const SUMMARY_COLUMNS = `p.id, p.branch_id as "branchId", p.patient_id as "patientId", pt.code as "patientCode",
  p.template_id as "templateId", p.name, p.days, to_char(p.start_date, 'YYYY-MM-DD') as "startDate",
  to_char(p.start_date + p.days - 1, 'YYYY-MM-DD') as "endDate", p.status, p.stop_reason as "stopReason",
  programme_consent_given(p.id) as "consentGiven",
  json_build_object('included', b.sessions_included, 'done', b.done, 'cancelled', b.cancelled, 'remaining', b.remaining,
                    'booked', b.booked) as balance`;
const SUMMARY_FROM = `from therapy_programmes p join patients pt on pt.id = p.patient_id and pt.org_id = p.org_id
  join programme_balance b on b.id = p.id`;

async function loadSummaries(ctx: PracticeContext, where: string, params: unknown[]): Promise<ProgrammeSummary[]> {
  const r = await ctx.tx.query<ProgrammeSummary>(
    `select ${SUMMARY_COLUMNS} ${SUMMARY_FROM} where p.org_id = $1 and ${where}
      order by p.start_date desc, p.created_at desc`, [ctx.orgId, ...params]);
  return r.rows;
}

async function loadDetail(ctx: PracticeContext, id: string): Promise<ProgrammeDetail> {
  const [p] = await loadSummaries(ctx, 'p.id = $2', [id]);
  if (!p) throw notFound();
  const sessions = await ctx.tx.query<Omit<ProgrammeSession, 'oilUsed'>>(
    `select s.id, s.day_no as "dayNo", to_char(p.start_date + s.day_no - 1, 'YYYY-MM-DD') as date, s.position, s.phase,
            s.therapy, s.minutes, s.oil_medicine_id as "oilMedicineId", f.name as "oilMedicine", s.oil_quantity as "oilQuantity",
            s.status, s.cancel_reason as "cancelReason", s.done_at as "doneAt",
            case when a.id is null then null else json_build_object('id', a.id, 'staffId', a.staff_id, 'roomId', a.room_id,
              'startsAt', a.starts_at, 'endsAt', a.ends_at, 'status', a.status) end as appointment
       from programme_sessions s join therapy_programmes p on p.id = s.programme_id
       left join appointments a on a.id = s.appointment_id
       left join formulary f on f.id = s.oil_medicine_id
      where s.org_id = $1 and s.programme_id = $2 order by s.day_no, s.position`, [ctx.orgId, id]);
  const consents = await ctx.tx.query<ProgrammeConsent>(
    `select status, given_by as "givenBy", notice_version as "noticeVersion", scan_id as "scanId",
            recorded_by as "recordedBy", recorded_at as "recordedAt"
       from programme_consents where org_id = $1 and programme_id = $2 order by seq`, [ctx.orgId, id]);
  const notes = await ctx.tx.query<SessionNote>(
    `select n.id, n.session_id as "sessionId", n.note, n.created_by as "createdBy", n.created_at as "createdAt"
       from session_notes n join programme_sessions s on s.id = n.session_id
      where n.org_id = $1 and s.programme_id = $2 order by n.created_at, n.id`, [ctx.orgId, id]);
  const oil = await ctx.tx.query<{ sessionId: string; batchId: string; batchNo: string; unit: string; used: number }>(
    `select session_id as "sessionId", batch_id as "batchId", batch_no as "batchNo", unit, used
       from programme_oil_used($1)`, [id]);
  // json_build_object writes times in PostgreSQL's format; answer them like every other time.
  const iso = (v: string) => new Date(v).toISOString();
  const withTimes: ProgrammeSession[] = sessions.rows.map((s) => ({
    ...s,
    oilUsed: oil.rows.filter((o) => o.sessionId === s.id).map(({ sessionId: _s, ...o }) => o),
    appointment: s.appointment
      ? { ...s.appointment, startsAt: iso(s.appointment.startsAt), endsAt: iso(s.appointment.endsAt) }
      : null,
  }));
  return { ...p, sessions: withTimes, consents: consents.rows, notes: notes.rows };
}

/** Load a programme's detail and log the view (one patient). */
async function answerDetail(ctx: PracticeContext, id: string): Promise<ProgrammeDetail> {
  const d = await loadDetail(ctx, id);
  await logAccess(ctx, 'programmes', { patientId: d.patientId, objectId: d.id });
  return d;
}

/** The programme a session belongs to, or "Not found." */
async function programmeOfSession(ctx: PracticeContext, sessionId: string): Promise<string> {
  const r = await ctx.tx.query<{ id: string }>(
    'select programme_id as id from programme_sessions where id = $1 and org_id = $2', [sessionId, ctx.orgId]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0].id;
}

async function requireProgramme(ctx: PracticeContext, id: string): Promise<void> {
  const r = await ctx.tx.query('select 1 from therapy_programmes where id = $1 and org_id = $2', [id, ctx.orgId]);
  if (r.rowCount !== 1) throw notFound();
}

function checkTemplate(t: NewTemplate): void {
  const seen = new Map<number, number>();
  for (const i of t.items) {
    if (i.dayNo > t.days) throw new HttpError(400, `Day ${i.dayNo} is after the end of the programme (${t.days} days).`);
    if ((i.oilMedicineId ?? null) === null !== ((i.oilQuantity ?? null) === null)) {
      throw new HttpError(400, 'Give both the oil and how much of it, or neither.');
    }
    seen.set(i.dayNo, (seen.get(i.dayNo) ?? 0) + 1);
    if (seen.get(i.dayNo)! > 20) throw new HttpError(400, `Day ${i.dayNo} has more than 20 therapies.`);
  }
}

// ---- routes ------------------------------------------------------------------------------------------

export async function programmeRoutes(app: FastifyInstance) {
  // Templates -------------------------------------------------------------------------------------------

  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/programme-templates',
    {
      schema: {
        params: practiceParams,
        response: { 200: { type: 'object', additionalProperties: false, required: ['templates'],
          properties: { templates: { type: 'array', items: templateSchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'seeProgrammes', SEE);
        return { templates: await loadTemplates(ctx) };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: NewTemplate }>(
    '/api/practices/:orgId/programme-templates',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['name', 'days', 'items'],
          properties: {
            name: text(100), days: { type: 'integer', minimum: 1, maximum: 60 },
            description: { type: ['string', 'null'], maxLength: 500 },
            items: {
              type: 'array', minItems: 1, maxItems: 600,
              items: {
                type: 'object', additionalProperties: false, required: ['dayNo', 'phase', 'therapy', 'minutes'],
                properties: {
                  dayNo: { type: 'integer', minimum: 1, maximum: 60 }, phase: { type: 'string', enum: [...PROGRAMME_PHASES] },
                  therapy: text(100), minutes: { type: 'integer', minimum: 5, maximum: 240 },
                  oilMedicineId: { type: ['string', 'null'], format: 'uuid' },
                  oilQuantity: { type: ['integer', 'null'], minimum: 1, maximum: 100000 },
                },
              },
            },
          },
        },
        response: { 201: templateSchema },
      },
    },
    async (request, reply) => {
      const created = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageTemplates', TEMPLATES);
        const t = request.body;
        checkTemplate(t);
        const r = await ctx.tx.query<{ id: string }>(
          'insert into programme_templates(org_id, name, days, description) values ($1, $2, $3, $4) returning id',
          [ctx.orgId, t.name, t.days, t.description ?? null]);
        const id = r.rows[0]!.id;
        // Therapies keep the order they were given in, numbered within each day.
        const position = new Map<number, number>();
        for (const i of t.items) {
          const pos = (position.get(i.dayNo) ?? 0) + 1;
          position.set(i.dayNo, pos);
          await ctx.tx.query(
            `insert into programme_template_items(org_id, template_id, day_no, position, phase, therapy, minutes, oil_medicine_id, oil_quantity)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [ctx.orgId, id, i.dayNo, pos, i.phase, i.therapy, i.minutes, i.oilMedicineId ?? null, i.oilQuantity ?? null]);
        }
        return (await loadTemplates(ctx, id))[0]!;
      });
      return reply.code(201).send(created);
    },
  );

  app.patch<{ Params: { orgId: string; templateId: string }; Body: { status: 'active' | 'retired' } }>(
    '/api/practices/:orgId/programme-templates/:templateId',
    {
      schema: {
        params: idParams('templateId'),
        body: { type: 'object', additionalProperties: false, required: ['status'],
          properties: { status: { type: 'string', enum: ['active', 'retired'] } } },
        response: { 200: templateSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageTemplates', TEMPLATES);
        const r = await ctx.tx.query('update programme_templates set status = $3 where id = $1 and org_id = $2',
          [request.params.templateId, ctx.orgId, request.body.status]);
        if (r.rowCount !== 1) throw notFound();
        return (await loadTemplates(ctx, request.params.templateId))[0]!;
      }),
  );

  // Programmes -------------------------------------------------------------------------------------------

  app.get<{ Params: { orgId: string }; Querystring: { branchId?: string; status?: 'active' | 'completed' | 'stopped' } }>(
    '/api/practices/:orgId/programmes',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object', additionalProperties: false,
          properties: { branchId: uuid, status: { type: 'string', enum: ['active', 'completed', 'stopped'], default: 'active' } },
        },
        response: { 200: { type: 'object', additionalProperties: false, required: ['programmes'],
          properties: { programmes: { type: 'array', items: summarySchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'seeProgrammes', SEE);
        const list = await loadSummaries(ctx, '($2::uuid is null or p.branch_id = $2) and p.status = $3',
          [request.query.branchId ?? null, request.query.status ?? 'active']);
        if (list.length > 0) await logAccess(ctx, 'programmes', { count: list.length });
        return { programmes: list };
      }),
  );

  app.get<{ Params: { orgId: string; patientId: string } }>(
    '/api/practices/:orgId/patients/:patientId/programmes',
    {
      schema: {
        params: idParams('patientId'),
        response: { 200: { type: 'object', additionalProperties: false, required: ['programmes'],
          properties: { programmes: { type: 'array', items: summarySchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'seeProgrammes', SEE);
        await requirePatient(ctx, request.params.patientId);
        const list = await loadSummaries(ctx, 'p.patient_id = $2', [request.params.patientId]);
        await logAccess(ctx, 'programmes', { patientId: request.params.patientId, count: list.length });
        return { programmes: list };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: { branchId: string; patientId: string; templateId: string; startDate: string } }>(
    '/api/practices/:orgId/programmes',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['branchId', 'patientId', 'templateId', 'startDate'],
          properties: { branchId: uuid, patientId: uuid, templateId: uuid, startDate: date },
        },
        response: { 201: detailSchema },
      },
    },
    async (request, reply) => {
      const detail = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'planProgrammes', PLAN);
        const b = request.body;
        await requirePatient(ctx, b.patientId);
        const br = await ctx.tx.query('select 1 from branches where id = $1 and org_id = $2', [b.branchId, ctx.orgId]);
        if (br.rowCount !== 1) throw notFound();
        const r = await ctx.tx.query<{ id: string }>('select plan_programme($1, $2, $3, $4, $5) as id',
          [ctx.orgId, b.branchId, b.patientId, b.templateId, b.startDate]);
        return answerDetail(ctx, r.rows[0]!.id);
      });
      return reply.code(201).send(detail);
    },
  );

  app.get<{ Params: { orgId: string; programmeId: string } }>(
    '/api/practices/:orgId/programmes/:programmeId',
    { schema: { params: idParams('programmeId'), response: { 200: detailSchema } } },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'seeProgrammes', SEE);
        return answerDetail(ctx, request.params.programmeId);
      }),
  );

  app.post<{ Params: { orgId: string; programmeId: string }; Body: { therapistId: string; roomId: string; firstStart: string } }>(
    '/api/practices/:orgId/programmes/:programmeId/book',
    {
      schema: {
        params: idParams('programmeId'),
        body: {
          type: 'object', additionalProperties: false, required: ['therapistId', 'roomId', 'firstStart'],
          properties: { therapistId: uuid, roomId: uuid, firstStart: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' } },
        },
        response: { 200: detailSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'planProgrammes', PLAN);
        await requireProgramme(ctx, request.params.programmeId);
        const b = request.body;
        await ctx.tx.query('select * from book_programme_sessions($1, $2, $3, $4::time)',
          [request.params.programmeId, b.therapistId, b.roomId, b.firstStart]);
        return answerDetail(ctx, request.params.programmeId);
      }),
  );

  app.post<{ Params: { orgId: string; programmeId: string }; Body: { reason: string } }>(
    '/api/practices/:orgId/programmes/:programmeId/stop',
    {
      schema: {
        params: idParams('programmeId'),
        body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: text(500) } },
        response: { 200: detailSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'planProgrammes', PLAN);
        await requireProgramme(ctx, request.params.programmeId);
        await ctx.tx.query('select stop_programme($1, $2)', [request.params.programmeId, request.body.reason]);
        return answerDetail(ctx, request.params.programmeId);
      }),
  );

  app.post<{ Params: { orgId: string; programmeId: string };
    Body: { status: 'given' | 'withdrawn'; givenBy: 'patient' | 'guardian'; noticeVersion: string; scanId?: string | null } }>(
    '/api/practices/:orgId/programmes/:programmeId/consents',
    {
      schema: {
        params: idParams('programmeId'),
        body: {
          type: 'object', additionalProperties: false, required: ['status', 'givenBy', 'noticeVersion'],
          properties: {
            status: { type: 'string', enum: ['given', 'withdrawn'] }, givenBy: { type: 'string', enum: ['patient', 'guardian'] },
            noticeVersion: { type: 'string', enum: [...CURRENT_PROCEDURE_FORMS] }, scanId: { type: ['string', 'null'], format: 'uuid' },
          },
        },
        response: { 201: detailSchema },
      },
    },
    async (request, reply) => {
      const detail = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'planProgrammes', 'Only practitioners and admins record consent.');
        await requireProgramme(ctx, request.params.programmeId);
        const b = request.body;
        await ctx.tx.query(
          `insert into programme_consents(org_id, programme_id, patient_id, status, given_by, notice_version, scan_id)
           select org_id, id, patient_id, $3, $4, $5, $6 from therapy_programmes where id = $1 and org_id = $2`,
          [request.params.programmeId, ctx.orgId, b.status, b.givenBy, b.noticeVersion, b.scanId ?? null]);
        return answerDetail(ctx, request.params.programmeId);
      });
      return reply.code(201).send(detail);
    },
  );

  // Sessions -------------------------------------------------------------------------------------------

  app.get<{ Params: { orgId: string }; Querystring: { from: string; to: string; branchId?: string; staffId?: string } }>(
    '/api/practices/:orgId/programme-sessions',
    {
      schema: {
        params: practiceParams,
        querystring: {
          type: 'object', additionalProperties: false, required: ['from', 'to'],
          properties: { from: date, to: date, branchId: uuid, staffId: uuid },
        },
        response: { 200: { type: 'object', additionalProperties: false, required: ['sessions'],
          properties: { sessions: { type: 'array', items: sessionListSchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'seeProgrammes', SEE);
        const { from, to, branchId, staffId } = request.query;
        if (to < from) throw new HttpError(400, 'The end date is before the start date.');
        if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_RANGE_DAYS) {
          throw new HttpError(400, `Choose at most ${MAX_RANGE_DAYS} days.`);
        }
        const r = await ctx.tx.query<SessionListItem>(
          `select s.id as "sessionId", p.id as "programmeId", p.name as "programmeName", p.patient_id as "patientId",
                  pt.code as "patientCode", s.day_no as "dayNo", p.days, s.phase, s.therapy, s.minutes, s.status,
                  programme_consent_given(p.id) as "consentGiven", a.id as "appointmentId", a.staff_id as "staffId",
                  a.room_id as "roomId", a.starts_at as "startsAt", a.ends_at as "endsAt", a.status as "appointmentStatus"
             from programme_sessions s
             join therapy_programmes p on p.id = s.programme_id
             join patients pt on pt.id = p.patient_id and pt.org_id = p.org_id
             join appointments a on a.id = s.appointment_id
            where s.org_id = $1 and a.status not in ('cancelled', 'no_show')
              and (a.starts_at at time zone 'Asia/Kolkata')::date between $2::date and $3::date
              and ($4::uuid is null or p.branch_id = $4) and ($5::uuid is null or a.staff_id = $5)
            order by a.starts_at, a.id`, [ctx.orgId, from, to, branchId ?? null, staffId ?? null]);
        if (r.rows.length > 0) await logAccess(ctx, 'programmes', { count: r.rows.length });
        return { sessions: r.rows };
      }),
  );

  app.post<{ Params: { orgId: string; sessionId: string }; Body: { therapistId: string; roomId: string; startsAt: string } }>(
    '/api/practices/:orgId/programme-sessions/:sessionId/book',
    {
      schema: {
        params: idParams('sessionId'),
        body: {
          type: 'object', additionalProperties: false, required: ['therapistId', 'roomId', 'startsAt'],
          properties: { therapistId: uuid, roomId: uuid, startsAt: dateTime },
        },
        response: { 200: detailSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'planProgrammes', PLAN);
        const prog = await programmeOfSession(ctx, request.params.sessionId);
        const b = request.body;
        await ctx.tx.query('select book_programme_session($1, $2, $3, $4)',
          [request.params.sessionId, b.therapistId, b.roomId, b.startsAt]);
        return answerDetail(ctx, prog);
      }),
  );

  app.post<{ Params: { orgId: string; sessionId: string }; Body: { reason: string } }>(
    '/api/practices/:orgId/programme-sessions/:sessionId/cancel',
    {
      schema: {
        params: idParams('sessionId'),
        body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: text(500) } },
        response: { 200: detailSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'planProgrammes', PLAN);
        const prog = await programmeOfSession(ctx, request.params.sessionId);
        await ctx.tx.query('select cancel_programme_session($1, $2)', [request.params.sessionId, request.body.reason]);
        return answerDetail(ctx, prog);
      }),
  );

  // Oil that was not used goes back into the batch it came from (admins and pharmacists, from the
  // batch's history on the Pharmacy page). Never more than the session took from that batch.
  app.post<{ Params: { orgId: string; sessionId: string }; Body: { batchId: string; quantity: number; note?: string | null } }>(
    '/api/practices/:orgId/programme-sessions/:sessionId/oil-return',
    {
      schema: {
        params: idParams('sessionId'),
        body: {
          type: 'object', additionalProperties: false, required: ['batchId', 'quantity'],
          properties: { batchId: uuid, quantity: { type: 'integer', minimum: 1, maximum: 100000 }, note: { type: ['string', 'null'], maxLength: 500 } },
        },
        response: { 201: { type: 'object', additionalProperties: false, required: ['returnable'], properties: { returnable: { type: 'integer' } } } },
      },
    },
    async (request, reply) => {
      const result = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'manageStock', 'Only admins and pharmacists take oil back into stock.');
        const b = request.body;
        await ctx.tx.query('select return_session_oil($1, $2, $3, $4)', [request.params.sessionId, b.batchId, b.quantity, b.note ?? null]);
        const r = await ctx.tx.query<{ returnable: number }>(
          `select greatest(0, coalesce(-sum(quantity), 0))::integer as returnable from stock_movements
            where org_id = $1 and programme_session_id = $2 and batch_id = $3 and kind in ('session_use', 'session_return')`,
          [ctx.orgId, request.params.sessionId, b.batchId]);
        return r.rows[0]!;
      });
      return reply.code(201).send(result);
    },
  );

  app.post<{ Params: { orgId: string; sessionId: string }; Body: { note: string } }>(
    '/api/practices/:orgId/programme-sessions/:sessionId/notes',
    {
      schema: {
        params: idParams('sessionId'),
        body: { type: 'object', additionalProperties: false, required: ['note'], properties: { note: text(2000) } },
        response: { 201: noteSchema },
      },
    },
    async (request, reply) => {
      const note = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'runSessions', NOTES);
        await programmeOfSession(ctx, request.params.sessionId);
        const r = await ctx.tx.query<SessionNote>(
          `insert into session_notes(org_id, session_id, note) values ($1, $2, $3)
           returning id, session_id as "sessionId", note, created_by as "createdBy", created_at as "createdAt"`,
          [ctx.orgId, request.params.sessionId, request.body.note]);
        return r.rows[0]!;
      });
      return reply.code(201).send(note);
    },
  );
}
