// Appointments, rooms, leave and the live queue (clinic suite step 2, migrations 016 and 017).
//
// - Admins, practitioners, visiting practitioners and front desk book, move, cancel and check in.
//   Therapists see the calendar. Pharmacists and data entry get a plain 403.
// - The database refuses double booking, bookings during leave or blocked time, and any status change
//   out of order; the checks here only give clearer messages.
// - Patients' names are shown on the calendar and the queue to roles that may see names, and each
//   such view is in the access log ('schedule' or 'queue', with the number of appointments shown).
// - The visit a consultation opens is linked by the visit route (visits.ts); its id is shown only to
//   roles that read visits, so front desk never gets a way into clinical records.
import type { FastifyInstance } from 'fastify';
import type {
  Appointment, AppointmentList, AppointmentMove, BlockedTime, BlockedTimeList, NewAppointment, NewBlockedTime, NewWalkIn,
  Queue, Room, RoomList, SavedBlockedTime, ScheduleStaff,
} from '@practice/shared';
import { APPOINTMENT_KINDS } from '@practice/shared';
import { HttpError, notFound } from '../errors.ts';
import { allowed, inPractice, logAccess, requireAbility, requirePatient, type PracticeContext } from '../practice.ts';
import { practiceParams, uuid } from './schemas.ts';
import { todayInIndia } from './visits.ts';

const SEE_ONLY = 'Appointments are shown to admins, practitioners, front desk and therapists only.';
const BOOK_ONLY = 'Only admins, practitioners and front desk can book and change appointments.';
const START_ONLY = 'Only a practitioner or admin can start a consultation.';
const ADMINS_ONLY = 'Only admins can change the rooms of a practice.';
const MAX_RANGE_DAYS = 31;

// ---- schemas -------------------------------------------------------------------------------------

const dateTime = { type: 'string', format: 'date-time' } as const;
const date = { type: 'string', format: 'date' } as const;
const nullableUuid = { type: ['string', 'null'], format: 'uuid' } as const;
const kind = { type: 'string', enum: APPOINTMENT_KINDS } as const;
const nameSchema = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' } as const;
const idParams = (name: string) => ({
  type: 'object', required: ['orgId', name], additionalProperties: false, properties: { orgId: uuid, [name]: uuid },
}) as const;

const roomSchema = {
  type: 'object', additionalProperties: false, required: ['id', 'branchId', 'name', 'status', 'createdAt'],
  properties: {
    id: { type: 'string' }, branchId: { type: 'string' }, name: { type: 'string' },
    status: { type: 'string', enum: ['active', 'closed'] }, createdAt: dateTime,
  },
} as const;

export const appointmentSchema = {
  type: 'object', additionalProperties: false,
  required: ['id', 'branchId', 'patientId', 'patientCode', 'patientName', 'kind', 'walkIn', 'staffId', 'roomId', 'startsAt', 'endsAt',
    'status', 'queueNumber', 'checkedInAt', 'startedAt', 'finishedAt', 'visitId'],
  properties: {
    id: { type: 'string' }, branchId: { type: 'string' }, patientId: { type: 'string' }, patientCode: { type: 'string' },
    patientName: { type: ['string', 'null'] }, kind: { type: 'string' }, walkIn: { type: 'boolean' },
    staffId: { type: ['string', 'null'] }, roomId: { type: ['string', 'null'] }, startsAt: dateTime, endsAt: dateTime,
    status: { type: 'string' }, queueNumber: { type: ['integer', 'null'] },
    checkedInAt: { type: ['string', 'null'], format: 'date-time' }, startedAt: { type: ['string', 'null'], format: 'date-time' },
    finishedAt: { type: ['string', 'null'], format: 'date-time' }, visitId: { type: ['string', 'null'] },
  },
} as const;
const appointmentList = {
  type: 'object', additionalProperties: false, required: ['appointments'],
  properties: { appointments: { type: 'array', items: appointmentSchema } },
} as const;

const blockedTimeSchema = {
  type: 'object', additionalProperties: false, required: ['id', 'staffId', 'roomId', 'kind', 'startsAt', 'endsAt', 'status'],
  properties: {
    id: { type: 'string' }, staffId: { type: ['string', 'null'] }, roomId: { type: ['string', 'null'] },
    kind: { type: 'string', enum: ['leave', 'blocked'] }, startsAt: dateTime, endsAt: dateTime,
    status: { type: 'string', enum: ['active', 'cancelled'] },
  },
} as const;

const rangeQuery = {
  type: 'object', additionalProperties: false, required: ['from', 'to'],
  properties: { from: date, to: date, branchId: uuid },
} as const;

// ---- helpers --------------------------------------------------------------------------------------

const ROOM_COLUMNS = 'id, branch_id as "branchId", name, status, created_at as "createdAt"';
const BLOCKED_COLUMNS = 'id, staff_id as "staffId", room_id as "roomId", kind, starts_at as "startsAt", ends_at as "endsAt", status';

/** Columns of an appointment. Names and visit ids only where the caller's roles allow them. */
function appointmentColumns(ctx: PracticeContext): string {
  const name = allowed(ctx, 'identity') ? 'i.full_name' : 'null::text';
  const visit = allowed(ctx, 'clinical') ? 'a.visit_id' : 'null::uuid';
  return `a.id, a.branch_id as "branchId", a.patient_id as "patientId", p.code as "patientCode", ${name} as "patientName",
          a.kind, a.walk_in as "walkIn", a.staff_id as "staffId", a.room_id as "roomId", a.starts_at as "startsAt",
          a.ends_at as "endsAt", a.status, a.queue_number as "queueNumber", a.checked_in_at as "checkedInAt",
          a.started_at as "startedAt", a.finished_at as "finishedAt", ${visit} as "visitId"`;
}
function fromAppointments(ctx: PracticeContext): string {
  const identity = allowed(ctx, 'identity')
    ? 'left join patient_identity i on i.patient_id = a.patient_id and i.org_id = a.org_id'
    : '';
  return `from appointments a join patients p on p.id = a.patient_id and p.org_id = a.org_id ${identity}`;
}

/** How many names an answer shows, for the access log. */
const namesShown = (list: Appointment[]) => list.filter((a) => a.patientName !== null).length;

async function logNames(ctx: PracticeContext, kind: 'schedule' | 'queue', list: Appointment[]): Promise<void> {
  if (allowed(ctx, 'identity') && list.length > 0) await logAccess(ctx, kind, { count: namesShown(list) });
}

async function loadAppointment(ctx: PracticeContext, id: string): Promise<Appointment> {
  const r = await ctx.tx.query<Appointment>(
    `select ${appointmentColumns(ctx)} ${fromAppointments(ctx)} where a.id = $1 and a.org_id = $2`, [id, ctx.orgId]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}

/** Load one appointment the caller works with, then log the name it shows (one patient). */
async function answerOne(ctx: PracticeContext, id: string): Promise<Appointment> {
  const a = await loadAppointment(ctx, id);
  if (a.patientName !== null) await logAccess(ctx, 'schedule', { patientId: a.patientId, objectId: a.id });
  return a;
}

/** Start and end of a range of India days, as timestamps the database compares. */
function dayRange(from: string, to: string): [string, string] {
  if (to < from) throw new HttpError(400, 'The end date is before the start date.');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days >= MAX_RANGE_DAYS) throw new HttpError(400, `Ask for at most ${MAX_RANGE_DAYS} days at a time.`);
  return [`${from}T00:00:00+05:30`, `${to}T24:00:00+05:30`];
}

function checkTimes(startsAt: string, endsAt: string): void {
  if (Date.parse(endsAt) <= Date.parse(startsAt)) throw new HttpError(400, 'The end time must be after the start time.');
}

async function requireBranch(ctx: PracticeContext, branchId: string): Promise<void> {
  const r = await ctx.tx.query('select 1 from branches where id = $1 and org_id = $2', [branchId, ctx.orgId]);
  if (r.rowCount !== 1) throw new HttpError(400, 'Choose an open branch of this practice');
}

async function requireAppointment(ctx: PracticeContext, id: string): Promise<{ status: string }> {
  const r = await ctx.tx.query<{ status: string }>('select status from appointments where id = $1 and org_id = $2', [id, ctx.orgId]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}

async function setStatus(ctx: PracticeContext, id: string, status: string): Promise<Appointment> {
  await requireAppointment(ctx, id);
  await ctx.tx.query('update appointments set status = $3 where id = $1 and org_id = $2', [id, ctx.orgId, status]);
  return answerOne(ctx, id);
}

// ---- routes --------------------------------------------------------------------------------------

export async function appointmentRoutes(app: FastifyInstance) {
  // Rooms ----------------------------------------------------------------------------------------

  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/rooms',
    {
      schema: {
        params: practiceParams,
        response: { 200: { type: 'object', additionalProperties: false, required: ['rooms'], properties: { rooms: { type: 'array', items: roomSchema } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<RoomList> => {
        const r = await ctx.tx.query<Room>(`select ${ROOM_COLUMNS} from rooms where org_id = $1 order by status, lower(name)`, [ctx.orgId]);
        return { rooms: r.rows };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: { branchId: string; name: string } }>(
    '/api/practices/:orgId/rooms',
    {
      schema: {
        params: practiceParams,
        body: { type: 'object', additionalProperties: false, required: ['branchId', 'name'], properties: { branchId: uuid, name: nameSchema } },
        response: { 201: roomSchema },
      },
    },
    async (request, reply) => {
      const room = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'admin', ADMINS_ONLY);
        await requireBranch(ctx, request.body.branchId);
        const r = await ctx.tx.query<Room>(
          `insert into rooms(org_id, branch_id, name) values ($1, $2, $3) returning ${ROOM_COLUMNS}`,
          [ctx.orgId, request.body.branchId, request.body.name]);
        return r.rows[0]!;
      });
      return reply.code(201).send(room);
    },
  );

  app.patch<{ Params: { orgId: string; roomId: string }; Body: { name?: string; status?: 'active' | 'closed' } }>(
    '/api/practices/:orgId/rooms/:roomId',
    {
      schema: {
        params: idParams('roomId'),
        body: {
          type: 'object', additionalProperties: false, minProperties: 1,
          properties: { name: nameSchema, status: { type: 'string', enum: ['active', 'closed'] } },
        },
        response: { 200: roomSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'admin', ADMINS_ONLY);
        const r = await ctx.tx.query<Room>(
          `update rooms set name = coalesce($3, name), status = coalesce($4, status) where id = $1 and org_id = $2 returning ${ROOM_COLUMNS}`,
          [request.params.roomId, ctx.orgId, request.body.name ?? null, request.body.status ?? null]);
        if (!r.rows[0]) throw notFound();
        return r.rows[0];
      }),
  );

  // Who can be booked ------------------------------------------------------------------------------

  app.get<{ Params: { orgId: string } }>(
    '/api/practices/:orgId/schedule-staff',
    {
      schema: {
        params: practiceParams,
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['staff'],
            properties: {
              staff: {
                type: 'array',
                items: {
                  type: 'object', additionalProperties: false, required: ['userId', 'displayName', 'roles'],
                  properties: { userId: { type: 'string' }, displayName: { type: ['string', 'null'] }, roles: { type: 'array', items: { type: 'string' } } },
                },
              },
            },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<{ staff: ScheduleStaff[] }> => {
        requireAbility(ctx, 'seeSchedule', SEE_ONLY);
        const r = await ctx.tx.query<ScheduleStaff>(
          'select user_id as "userId", display_name as "displayName", roles from schedule_staff($1)', [ctx.orgId]);
        return { staff: r.rows };
      }),
  );

  // The calendar -----------------------------------------------------------------------------------

  app.get<{ Params: { orgId: string }; Querystring: { from: string; to: string; branchId?: string } }>(
    '/api/practices/:orgId/appointments',
    { schema: { params: practiceParams, querystring: rangeQuery, response: { 200: appointmentList } } },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<AppointmentList> => {
        requireAbility(ctx, 'seeSchedule', SEE_ONLY);
        const [from, to] = dayRange(request.query.from, request.query.to);
        const r = await ctx.tx.query<Appointment>(
          `select ${appointmentColumns(ctx)} ${fromAppointments(ctx)}
            where a.org_id = $1 and a.starts_at < $3 and a.ends_at > $2 and ($4::uuid is null or a.branch_id = $4)
            order by a.starts_at, a.queue_number nulls last, a.id`,
          [ctx.orgId, from, to, request.query.branchId ?? null]);
        await logNames(ctx, 'schedule', r.rows);
        return { appointments: r.rows };
      }),
  );

  app.get<{ Params: { orgId: string; appointmentId: string } }>(
    '/api/practices/:orgId/appointments/:appointmentId',
    { schema: { params: idParams('appointmentId'), response: { 200: appointmentSchema } } },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'seeSchedule', SEE_ONLY);
        return answerOne(ctx, request.params.appointmentId);
      }),
  );

  app.post<{ Params: { orgId: string }; Body: NewAppointment }>(
    '/api/practices/:orgId/appointments',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['branchId', 'patientId', 'kind', 'staffId', 'startsAt', 'endsAt'],
          properties: { branchId: uuid, patientId: uuid, kind, staffId: uuid, roomId: nullableUuid, startsAt: dateTime, endsAt: dateTime },
        },
        response: { 201: appointmentSchema },
      },
    },
    async (request, reply) => {
      const b = request.body;
      checkTimes(b.startsAt, b.endsAt);
      const saved = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'schedule', BOOK_ONLY);
        await requirePatient(ctx, b.patientId);
        await requireBranch(ctx, b.branchId);
        const r = await ctx.tx.query<{ id: string }>(
          `insert into appointments(org_id, branch_id, patient_id, kind, staff_id, room_id, starts_at, ends_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
          [ctx.orgId, b.branchId, b.patientId, b.kind, b.staffId, b.roomId ?? null, b.startsAt, b.endsAt]);
        return answerOne(ctx, r.rows[0]!.id);
      });
      return reply.code(201).send(saved);
    },
  );

  app.post<{ Params: { orgId: string }; Body: NewWalkIn }>(
    '/api/practices/:orgId/walk-ins',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['branchId', 'patientId', 'kind'],
          properties: {
            branchId: uuid, patientId: uuid, kind: { type: 'string', enum: ['in_clinic', 'new_patient', 'therapy'] },
            staffId: nullableUuid, roomId: nullableUuid,
          },
        },
        response: { 201: appointmentSchema },
      },
    },
    async (request, reply) => {
      const b = request.body;
      const saved = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'schedule', BOOK_ONLY);
        await requirePatient(ctx, b.patientId);
        await requireBranch(ctx, b.branchId);
        // The database sets the times to now and checks the walk-in in.
        const r = await ctx.tx.query<{ id: string }>(
          `insert into appointments(org_id, branch_id, patient_id, kind, walk_in, staff_id, room_id, starts_at, ends_at)
           values ($1, $2, $3, $4, true, $5, $6, now(), now() + interval '15 minutes') returning id`,
          [ctx.orgId, b.branchId, b.patientId, b.kind, b.staffId ?? null, b.roomId ?? null]);
        return answerOne(ctx, r.rows[0]!.id);
      });
      return reply.code(201).send(saved);
    },
  );

  app.patch<{ Params: { orgId: string; appointmentId: string }; Body: AppointmentMove }>(
    '/api/practices/:orgId/appointments/:appointmentId',
    {
      schema: {
        params: idParams('appointmentId'),
        body: {
          type: 'object', additionalProperties: false, minProperties: 1,
          properties: { branchId: uuid, kind, staffId: uuid, roomId: nullableUuid, startsAt: dateTime, endsAt: dateTime },
        },
        response: { 200: appointmentSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'schedule', BOOK_ONLY);
        const b = request.body;
        const id = request.params.appointmentId;
        const cur = await ctx.tx.query<{ startsAt: string; endsAt: string }>(
          'select starts_at as "startsAt", ends_at as "endsAt" from appointments where id = $1 and org_id = $2', [id, ctx.orgId]);
        if (!cur.rows[0]) throw notFound();
        checkTimes(b.startsAt ?? cur.rows[0].startsAt, b.endsAt ?? cur.rows[0].endsAt);
        if (b.branchId) await requireBranch(ctx, b.branchId);
        await ctx.tx.query(
          `update appointments set branch_id = coalesce($3, branch_id), kind = coalesce($4, kind), staff_id = coalesce($5, staff_id),
                  room_id = case when $6::boolean then $7::uuid else room_id end,
                  starts_at = coalesce($8, starts_at), ends_at = coalesce($9, ends_at)
            where id = $1 and org_id = $2`,
          [id, ctx.orgId, b.branchId ?? null, b.kind ?? null, b.staffId ?? null, 'roomId' in b, b.roomId ?? null,
            b.startsAt ?? null, b.endsAt ?? null]);
        return answerOne(ctx, id);
      }),
  );

  // The day ------------------------------------------------------------------------------------------

  // Therapists (runSessions) also start and finish their own therapy appointments; the database
  // (migration 040) refuses them anything else.
  const action = (path: string, status: string, ability: 'schedule' | 'startConsult', message: string, therapists = false) =>
    app.post<{ Params: { orgId: string; appointmentId: string } }>(
      `/api/practices/:orgId/appointments/:appointmentId/${path}`,
      { schema: { params: idParams('appointmentId'), response: { 200: appointmentSchema } } },
      (request) =>
        inPractice(request, request.params.orgId, async (ctx) => {
          if (!allowed(ctx, ability)) {
            if (!(therapists && allowed(ctx, 'runSessions'))) requireAbility(ctx, ability, message);
            const own = await ctx.tx.query(
              `select 1 from appointments where id = $1 and org_id = $2 and kind = 'therapy' and staff_id = current_user_id()`,
              [request.params.appointmentId, ctx.orgId]);
            if (own.rowCount !== 1) throw new HttpError(403, 'Therapists start and finish only their own therapy appointments.');
          }
          return setStatus(ctx, request.params.appointmentId, status);
        }),
    );
  action('check-in', 'checked_in', 'schedule', BOOK_ONLY);
  action('cancel', 'cancelled', 'schedule', BOOK_ONLY);
  action('no-show', 'no_show', 'schedule', BOOK_ONLY);
  action('start', 'in_consult', 'startConsult', START_ONLY, true);
  action('finish', 'done', 'schedule', BOOK_ONLY, true);

  app.get<{ Params: { orgId: string }; Querystring: { branchId: string } }>(
    '/api/practices/:orgId/queue',
    {
      schema: {
        params: practiceParams,
        querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: { branchId: uuid } },
        response: {
          200: {
            type: 'object', additionalProperties: false, required: ['day', 'branchId', 'appointments'],
            properties: { day: date, branchId: { type: 'string' }, appointments: { type: 'array', items: appointmentSchema } },
          },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<Queue> => {
        requireAbility(ctx, 'seeSchedule', SEE_ONLY);
        await requireBranch(ctx, request.query.branchId);
        const day = todayInIndia();
        const [from, to] = dayRange(day, day);
        // Everyone who has arrived today, plus those still expected today.
        const r = await ctx.tx.query<Appointment>(
          `select ${appointmentColumns(ctx)} ${fromAppointments(ctx)}
            where a.org_id = $1 and a.branch_id = $2
              and (a.queue_day = $3::date or (a.status = 'booked' and a.starts_at >= $4 and a.starts_at < $5))
            order by a.queue_number nulls last, a.starts_at, a.id`,
          [ctx.orgId, request.query.branchId, day, from, to]);
        await logNames(ctx, 'queue', r.rows);
        return { day, branchId: request.query.branchId, appointments: r.rows };
      }),
  );

  // Leave and blocked time ---------------------------------------------------------------------------

  app.get<{ Params: { orgId: string }; Querystring: { from: string; to: string } }>(
    '/api/practices/:orgId/blocked-times',
    {
      schema: {
        params: practiceParams,
        querystring: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: date, to: date } },
        response: {
          200: { type: 'object', additionalProperties: false, required: ['blockedTimes'], properties: { blockedTimes: { type: 'array', items: blockedTimeSchema } } },
        },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<BlockedTimeList> => {
        requireAbility(ctx, 'seeSchedule', SEE_ONLY);
        const [from, to] = dayRange(request.query.from, request.query.to);
        const r = await ctx.tx.query<BlockedTime>(
          `select ${BLOCKED_COLUMNS} from blocked_times where org_id = $1 and status = 'active' and starts_at < $3 and ends_at > $2
            order by starts_at, id`, [ctx.orgId, from, to]);
        return { blockedTimes: r.rows };
      }),
  );

  app.post<{ Params: { orgId: string }; Body: NewBlockedTime }>(
    '/api/practices/:orgId/blocked-times',
    {
      schema: {
        params: practiceParams,
        body: {
          type: 'object', additionalProperties: false, required: ['kind', 'startsAt', 'endsAt'],
          properties: { staffId: nullableUuid, roomId: nullableUuid, kind: { type: 'string', enum: ['leave', 'blocked'] }, startsAt: dateTime, endsAt: dateTime },
        },
        response: {
          201: {
            type: 'object', additionalProperties: false, required: ['blockedTime', 'clashes'],
            properties: { blockedTime: blockedTimeSchema, clashes: { type: 'array', items: appointmentSchema } },
          },
        },
      },
    },
    async (request, reply) => {
      const b = request.body;
      checkTimes(b.startsAt, b.endsAt);
      if (!b.staffId === !b.roomId) throw new HttpError(400, 'Choose either a person or a room.');
      const saved = await inPractice(request, request.params.orgId, async (ctx): Promise<SavedBlockedTime> => {
        requireAbility(ctx, 'seeSchedule', SEE_ONLY);
        const others = allowed(ctx, 'schedule');
        if (!others && b.staffId !== request.userId) throw new HttpError(403, 'You can enter only your own leave.');
        const r = await ctx.tx.query<BlockedTime>(
          `insert into blocked_times(org_id, staff_id, room_id, kind, starts_at, ends_at) values ($1, $2, $3, $4, $5, $6)
           returning ${BLOCKED_COLUMNS}`,
          [ctx.orgId, b.staffId ?? null, b.roomId ?? null, b.kind, b.startsAt, b.endsAt]);
        const blockedTime = r.rows[0]!;
        // Bookings already inside it stay booked; whoever entered it sees them, to move or cancel.
        const clashes = await ctx.tx.query<Appointment>(
          `select ${appointmentColumns(ctx)} ${fromAppointments(ctx)}
            where a.org_id = $1 and a.status = 'booked' and not a.walk_in
              and a.starts_at < $3 and a.ends_at > $2 and (a.staff_id = $4 or a.room_id = $5)
            order by a.starts_at`,
          [ctx.orgId, blockedTime.startsAt, blockedTime.endsAt, blockedTime.staffId, blockedTime.roomId]);
        await logNames(ctx, 'schedule', clashes.rows);
        return { blockedTime, clashes: clashes.rows };
      });
      return reply.code(201).send(saved);
    },
  );

  app.patch<{ Params: { orgId: string; blockedTimeId: string }; Body: { status: 'active' | 'cancelled' } }>(
    '/api/practices/:orgId/blocked-times/:blockedTimeId',
    {
      schema: {
        params: idParams('blockedTimeId'),
        body: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: ['active', 'cancelled'] } } },
        response: { 200: blockedTimeSchema },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'seeSchedule', SEE_ONLY);
        const r = await ctx.tx.query<BlockedTime>(
          `update blocked_times set status = $3 where id = $1 and org_id = $2 returning ${BLOCKED_COLUMNS}`,
          [request.params.blockedTimeId, ctx.orgId, request.body.status]);
        if (!r.rows[0]) {
          const seen = await ctx.tx.query('select 1 from blocked_times where id = $1 and org_id = $2', [request.params.blockedTimeId, ctx.orgId]);
          if (seen.rowCount === 1) throw new HttpError(403, 'You can change only your own leave.');
          throw notFound();
        }
        return r.rows[0];
      }),
  );
}
