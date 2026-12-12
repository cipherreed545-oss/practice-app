// Scanned page images. Everything goes through the API: the browser never gets a direct link to
// storage, so every view is checked here against the database rules (and can be logged).
// - Upload: one image per request (the body is the image itself). It is checked, re-saved without
//   metadata, and stored under a name made only of codes. The original file name is never used.
// - View: only after the database shows the page in this practice; identity pages only for
//   practitioners and admins.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Scan, ScanList } from '@practice/shared';
import { HttpError, notFound } from '../errors.ts';
import { MAX_IMAGE_BYTES, cleanImage } from '../images.ts';
import { allowed, inPractice, logAccess, requireAbility, requirePatient, type PracticeContext } from '../practice.ts';

const CLINICAL_ONLY = 'Visits and scans are shown to practitioners, admins and data entry only.';
import type { Storage } from '../storage.ts';
import { patientParams, uuid } from './schemas.ts';

const SCAN_COLUMNS = `
  s.id, s.patient_id as "patientId", s.page_number as "pageNumber", s.rotation, s.is_identity_page as "isIdentityPage",
  s.status, s.content_type as "contentType", s.byte_size as "byteSize", s.width, s.height,
  s.uploaded_by as "uploadedBy", s.uploaded_at as "uploadedAt",
  coalesce((select array_agg(v.id order by v.visit_date, v.created_at) from visits v
             where v.org_id = s.org_id and s.id = any(v.scan_ids)), '{}') as "visitIds"`;

const scanResponse = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'patientId', 'pageNumber', 'rotation', 'isIdentityPage', 'status', 'contentType', 'byteSize', 'width', 'height', 'uploadedBy', 'uploadedAt', 'visitIds'],
  properties: {
    id: { type: 'string' }, patientId: { type: 'string' }, pageNumber: { type: ['integer', 'null'] }, rotation: { type: 'integer' },
    isIdentityPage: { type: 'boolean' }, status: { type: 'string' }, contentType: { type: 'string' }, byteSize: { type: 'integer' },
    width: { type: ['integer', 'null'] }, height: { type: ['integer', 'null'] }, uploadedBy: { type: ['string', 'null'] },
    uploadedAt: { type: 'string', format: 'date-time' }, visitIds: { type: 'array', items: { type: 'string' } },
  },
} as const;

const scanParams = {
  type: 'object', required: ['orgId', 'scanId'], additionalProperties: false, properties: { orgId: uuid, scanId: uuid },
} as const;

async function loadScan(ctx: PracticeContext, scanId: string): Promise<Scan> {
  const r = await ctx.tx.query<Scan>(`select ${SCAN_COLUMNS} from scans s where s.id = $1 and s.org_id = $2`, [scanId, ctx.orgId]);
  const scan = r.rows[0];
  if (!scan) throw notFound();
  return scan;
}


export async function scanRoutes(app: FastifyInstance, opts: { storage: Storage }) {
  const { storage } = opts;

  // The upload body is the image itself, kept as raw bytes (never parsed or logged).
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES },
    (_request, body, done) => done(null, body));

  app.post<{ Params: { orgId: string; patientId: string }; Querystring: { pageNumber?: number; identityPage?: boolean }; Body: Buffer }>(
    '/api/practices/:orgId/patients/:patientId/scans',
    {
      bodyLimit: MAX_IMAGE_BYTES,
      schema: {
        params: patientParams,
        querystring: {
          type: 'object', additionalProperties: false,
          properties: { pageNumber: { type: 'integer', minimum: 1, maximum: 1000 }, identityPage: { type: 'boolean', default: false } },
        },
        response: { 201: scanResponse },
      },
    },
    async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) throw new HttpError(415, 'Upload a JPEG, PNG or WebP image of one page.');
      const image = await cleanImage(request.body);   // heavy work, before the database transaction
      const scan = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const patientId = request.params.patientId;
        await requirePatient(ctx, patientId);
        const dup = await ctx.tx.query<{ page: number | null }>(
          "select page_number as page from scans where org_id = $1 and patient_id = $2 and sha256 = $3 and status = 'active'",
          [ctx.orgId, patientId, image.sha256],
        );
        if (dup.rowCount) {
          const page = dup.rows[0]!.page;
          throw new HttpError(409, `This image was already uploaded for this patient${page ? ` (page ${page})` : ''}.`);
        }
        const id = randomUUID();
        const key = `org/${ctx.orgId}/patient/${patientId}/${id}.${image.ext}`;
        await storage.put(key, image.data, image.contentType);
        await ctx.tx.query(
          `insert into scans(id, org_id, patient_id, object_key, content_type, byte_size, sha256, width, height, page_number, is_identity_page)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [id, ctx.orgId, patientId, key, image.contentType, image.data.length, image.sha256, image.width, image.height,
            request.query.pageNumber ?? null, request.query.identityPage ?? false],
        );
        return loadScan(ctx, id);
      });
      return reply.code(201).send(scan);
    },
  );

  app.get<{ Params: { orgId: string; patientId: string }; Querystring: { includeWithdrawn?: boolean } }>(
    '/api/practices/:orgId/patients/:patientId/scans',
    {
      schema: {
        params: patientParams,
        querystring: { type: 'object', additionalProperties: false, properties: { includeWithdrawn: { type: 'boolean', default: false } } },
        response: { 200: { type: 'object', additionalProperties: false, required: ['scans'], properties: { scans: { type: 'array', items: scanResponse } } } },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx): Promise<ScanList> => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        await requirePatient(ctx, request.params.patientId);
        const r = await ctx.tx.query<Scan>(
          `select ${SCAN_COLUMNS} from scans s
            where s.org_id = $1 and s.patient_id = $2 and (s.status = 'active' or $3)
            order by s.page_number nulls last, s.uploaded_at, s.id`,
          [ctx.orgId, request.params.patientId, request.query.includeWithdrawn ?? false],
        );
        await logAccess(ctx, 'scans', { patientId: request.params.patientId, count: r.rows.length });
        return { scans: r.rows };
      }),
  );

  app.get<{ Params: { orgId: string; scanId: string } }>(
    '/api/practices/:orgId/scans/:scanId/image',
    { schema: { params: scanParams } },
    async (request, reply) => {
      const found = await inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const r = await ctx.tx.query<{ key: string; type: string; identity: boolean; patientId: string }>(
          'select object_key as key, content_type as type, is_identity_page as identity, patient_id as "patientId" from scans where id = $1 and org_id = $2',
          [request.params.scanId, ctx.orgId],
        );
        const row = r.rows[0];
        if (!row) throw notFound();
        if (row.identity && !allowed(ctx, 'restoreScans')) {
          throw new HttpError(403, 'Identity pages can be opened by practitioners and admins only.');
        }
        await logAccess(ctx, 'scan_image', { patientId: row.patientId, objectId: request.params.scanId });
        return row;
      });
      const body = await storage.get(found.key);   // after the transaction: do not hold it open while sending
      return reply
        .header('content-type', found.type)
        .header('cache-control', 'no-store, private')
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', 'inline; filename="page"')
        .send(body);
    },
  );

  app.patch<{ Params: { orgId: string; scanId: string }; Body: { pageNumber?: number | null; rotation?: number; isIdentityPage?: boolean; status?: 'active' | 'withdrawn' } }>(
    '/api/practices/:orgId/scans/:scanId',
    {
      schema: {
        params: scanParams,
        body: {
          type: 'object', additionalProperties: false, minProperties: 1,
          properties: {
            pageNumber: { type: ['integer', 'null'], minimum: 1, maximum: 1000 },
            rotation: { type: 'integer', enum: [0, 90, 180, 270] },
            isIdentityPage: { type: 'boolean' },
            status: { type: 'string', enum: ['active', 'withdrawn'] },
          },
        },
        response: { 200: scanResponse },
      },
    },
    (request) =>
      inPractice(request, request.params.orgId, async (ctx) => {
        requireAbility(ctx, 'clinical', CLINICAL_ONLY);
        const current = await loadScan(ctx, request.params.scanId);
        const b = request.body;
        const canDecide = allowed(ctx, 'restoreScans');
        if (current.isIdentityPage && b.isIdentityPage === false && !canDecide) {
          throw new HttpError(403, 'Only a practitioner or admin can unmark an identity page.');
        }
        if (current.status === 'withdrawn' && b.status === 'active' && !canDecide) {
          throw new HttpError(403, 'Only a practitioner or admin can restore a withdrawn page.');
        }
        await ctx.tx.query(
          'update scans set page_number = $3, rotation = $4, is_identity_page = $5, status = $6 where id = $1 and org_id = $2',
          [current.id, ctx.orgId, 'pageNumber' in b ? b.pageNumber : current.pageNumber, b.rotation ?? current.rotation,
            b.isIdentityPage ?? current.isIdentityPage, b.status ?? current.status],
        );
        return loadScan(ctx, current.id);
      }),
  );
}
