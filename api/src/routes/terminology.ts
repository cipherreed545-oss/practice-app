// The shared vocabulary (terminology table): codes every practice uses, written only by the platform
// owner. For now only diagnosis codes are offered (migration 015). Anyone signed in may read it; it
// holds no patient or practice data.
import type { FastifyInstance } from 'fastify';
import type { Term, TermList } from '@practice/shared';

const KINDS = ['diagnosis'] as const;
const CODE = '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$';

const termSchema = {
  type: 'object', additionalProperties: false, required: ['code', 'labelEn', 'labelMr', 'active'],
  properties: { code: { type: 'string' }, labelEn: { type: 'string' }, labelMr: { type: ['string', 'null'] }, active: { type: 'boolean' } },
} as const;

export async function terminologyRoutes(app: FastifyInstance) {
  app.get<{ Params: { kind: (typeof KINDS)[number] }; Querystring: { q?: string; codes?: string } }>(
    '/api/terminology/:kind',
    {
      schema: {
        params: { type: 'object', required: ['kind'], additionalProperties: false, properties: { kind: { type: 'string', enum: [...KINDS] } } },
        querystring: {
          type: 'object', additionalProperties: false,
          properties: {
            q: { type: 'string', minLength: 1, maxLength: 100 },
            // Look up codes already on a record, including ones no longer offered, to show their names.
            codes: { type: 'string', maxLength: 500, pattern: '^[A-Za-z0-9._,-]+$' },
          },
        },
        response: { 200: { type: 'object', additionalProperties: false, required: ['terms'], properties: { terms: { type: 'array', items: termSchema } } } },
      },
    },
    (request) =>
      request.tx(async (tx): Promise<TermList> => {
        const { kind } = request.params;
        const cols = 'code, label_en as "labelEn", label_mr as "labelMr", active';
        if (request.query.codes !== undefined) {
          const codes = request.query.codes.split(',').filter((c) => new RegExp(CODE).test(c)).slice(0, 10);
          const r = await tx.query<Term>(`select ${cols} from terminology where kind = $1 and code = any($2) order by code`, [kind, codes]);
          return { terms: r.rows };
        }
        // Matches the start of the code, of any word in the English name or of a synonym, or any part
        // of the Marathi name; active codes only, at most 20. The search text is escaped for LIKE.
        const q = (request.query.q ?? '').trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);
        const r = await tx.query<Term>(
          `select ${cols} from terminology
            where kind = $1 and active
              and ($2 = '' or lower(code) like $2 || '%'
                   or ' ' || lower(regexp_replace(label_en, '[^[:alnum:]]+', ' ', 'g')) like '% ' || $2 || '%'
                   or lower(coalesce(label_mr, '')) like '%' || $2 || '%'
                   or exists (select 1 from unnest(synonyms) s where lower(s) like $2 || '%'))
            order by label_en limit 20`,
          [kind, q]);
        return { terms: r.rows };
      }),
  );
}
