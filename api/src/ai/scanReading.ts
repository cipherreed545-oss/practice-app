// Reading scanned pages into a visit draft: the instructions sent with the pages, the page images
// themselves, and the checks on what comes back. No database or network here, so it is tested alone.
//
// What is sent: page images (upright, at most 1568 pixels on the long side, re-encoded, so no
// metadata) and the form's JSON Schema. Never the patient's code, name, phone or address, and
// never an identity page or page 1 (the route and the database both refuse those).
//
// What comes back is untrusted: it is parsed, every value is checked against the form's own
// schema, anything that does not fit is dropped (and counted), names and phone numbers the
// practice has recorded are replaced, and the result is only ever a draft for a practitioner.
import sharp from 'sharp';
import type { VisitData, VisitType } from '@practice/shared';
import { redactIdentifiers, type RecordedIdentity } from '../identifierCheck.ts';
import type { PageImage } from './reader.ts';

/** Claude's image guidance: a long side over about 1568 pixels is scaled down anyway, and costs more. */
export const MAX_IMAGE_SIDE = 1568;

/** The visit's own columns, which the API fills in; never taken from a reading. */
const VISIT_FIELDS = new Set(['schema_version', 'patient_id', 'visit_date', 'visit_type']);
/** Fields a reading must not fill: diagnosis codes come from the shared code list, chosen by a person. */
const NOT_READ: Record<string, string[]> = { assessment: ['diagnosis_codes'] };
const MAX_SOURCE_TEXT = 20000;

export const SYSTEM_PROMPT = [
  'You transcribe photographs of handwritten Ayurvedic clinic records into a structured form.',
  'The pages are mostly Marathi handwriting mixed with English, with Sanskrit medicine names.',
  'A practitioner checks every field you fill in before anything is saved as a record, so accuracy matters more than completeness.',
  'Rules:',
  '- Fill in only what the pages clearly show. Leave a field out when it is not there or you are unsure. Never guess.',
  '- Use only the option codes the schema lists. Numbers must be within the schema\'s limits.',
  '- Never write a person\'s name, phone number or address anywhere. Write [name] instead.',
  '- Ignore fee or payment arithmetic written on the pages.',
  '- Copy clinic shorthand you are unsure of (such as "do", "VP", "1-1-1") into the notes as written rather than expanding it.',
  '- Answer with one JSON object and nothing else.',
].join('\n');

/** The instructions sent with the pages: the form's schema without the visit's own columns. */
export function buildPrompt(schema: { properties?: Record<string, unknown> }, visitType: VisitType): string {
  const sections = Object.fromEntries(
    Object.entries(schema.properties ?? {}).filter(([k]) => !VISIT_FIELDS.has(k)).map(([k, v]) => [k, withoutNotRead(k, v)]),
  );
  return [
    `These pages are one ${visitType === 'first_visit' ? 'first visit' : 'follow-up visit'}.`,
    visitType === 'follow_up' ? 'A follow-up has no background, lifestyle or physiology sections: leave them out.' : '',
    'Answer with this JSON object:',
    '{"visit_date": "YYYY-MM-DD as written on the page, or null", "source_text": "a faithful transcription of the pages, with [name] for any name", "data": { ...the form sections below... }}',
    'The form sections, as a JSON Schema:',
    JSON.stringify(sections),
  ].filter(Boolean).join('\n');
}

function withoutNotRead(section: string, schema: unknown): unknown {
  const drop = NOT_READ[section];
  const props = (schema as { properties?: Record<string, unknown> })?.properties;
  if (!drop || !props) return schema;
  return { ...(schema as object), properties: Object.fromEntries(Object.entries(props).filter(([k]) => !drop.includes(k))) };
}

/** An upright, resized, metadata-free copy of a stored page, rotated as the practice has set it. */
export async function preparePage(stored: Buffer, rotation: number): Promise<PageImage> {
  const data = await sharp(stored)
    .rotate(rotation)
    .resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { data, format: 'jpeg' };
}

export interface Reading {
  visitDate: string | null;
  sourceText: string | null;
  data: VisitData;
  /** How many values were dropped because they did not fit the form. */
  dropped: number;
  /** How many places held the patient's recorded name or phone and were replaced. */
  redacted: number;
}

export class AnswerError extends Error {}

/** The JSON object in the model's answer, also when it is wrapped in a code block. */
function parseJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(trimmed.slice(start, end + 1)); } catch { /* fall through */ }
    }
    throw new AnswerError('The answer could not be read as a form.');
  }
}

type Schema = {
  type?: string | string[]; properties?: Record<string, Schema>; items?: Schema; enum?: unknown[];
  minimum?: number; maximum?: number; maxItems?: number; pattern?: string; uniqueItems?: boolean; maxLength?: number;
};

const types = (s: Schema) => (Array.isArray(s.type) ? s.type : s.type ? [s.type] : []);

/** The value if it fits the schema (keeping what fits inside objects and lists), or undefined. Counts what is dropped. */
function fit(value: unknown, schema: Schema | undefined, count: { dropped: number }): unknown {
  if (value === null || value === undefined || schema === undefined) {
    if (value !== null && value !== undefined) count.dropped += 1;
    return undefined;
  }
  const t = types(schema);
  if (schema.properties) {
    if (typeof value !== 'object' || Array.isArray(value)) { count.dropped += 1; return undefined; }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const kept = fit(v, schema.properties[k], count);
      if (kept !== undefined) out[k] = kept;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (t.includes('array')) {
    if (!Array.isArray(value)) { count.dropped += 1; return undefined; }
    let out = value.map((v) => fit(v, schema.items, count)).filter((v) => v !== undefined);
    if (schema.uniqueItems) out = [...new Map(out.map((v) => [JSON.stringify(v), v])).values()];
    if (schema.maxItems !== undefined && out.length > schema.maxItems) { count.dropped += out.length - schema.maxItems; out = out.slice(0, schema.maxItems); }
    return out.length ? out : undefined;
  }
  if (schema.enum) {
    if (schema.enum.includes(value)) return value;
    count.dropped += 1;
    return undefined;
  }
  if (t.includes('integer') || t.includes('number')) {
    const ok = typeof value === 'number' && Number.isFinite(value) && (!t.includes('integer') || t.includes('number') || Number.isInteger(value))
      && (schema.minimum === undefined || value >= schema.minimum) && (schema.maximum === undefined || value <= schema.maximum);
    if (ok) return value;
    count.dropped += 1;
    return undefined;
  }
  if (t.includes('string')) {
    if (typeof value !== 'string') { count.dropped += 1; return undefined; }
    const s = value.trim();
    if (!s) return undefined;
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(s)) { count.dropped += 1; return undefined; }
    return schema.maxLength !== undefined ? s.slice(0, schema.maxLength) : s;
  }
  count.dropped += 1;
  return undefined;
}

/** Strings anywhere inside a value, with the identity replaced. Counts the places changed. */
function redactAll(value: unknown, identity: RecordedIdentity | null, count: { redacted: number }): unknown {
  if (typeof value === 'string') {
    const out = redactIdentifiers(identity, value);
    if (out !== value) count.redacted += 1;
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => redactAll(v, identity, count));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactAll(v, identity, count)]));
  }
  return value;
}

/**
 * Turn the model's answer into draft form data that fits the form version. Anything that does not fit
 * is dropped; follow-ups lose first-visit sections; diagnosis codes are never taken from a reading.
 * The identity is the patient's recorded name and phone, when the caller may read them (else null).
 */
export function readAnswer(text: string, schema: Schema & { then?: { properties?: Record<string, unknown> } }, visitType: VisitType,
  identity: RecordedIdentity | null): Reading {
  const answer = parseJson(text);
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new AnswerError('The answer could not be read as a form.');
  const a = answer as { visit_date?: unknown; source_text?: unknown; data?: unknown };
  const count = { dropped: 0, redacted: 0 };

  const sectionsSchema: Schema = {
    properties: Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([k]) => !VISIT_FIELDS.has(k))
      .map(([k, v]) => [k, withoutNotRead(k, v) as Schema])),
  };
  let data = (fit(a.data ?? {}, sectionsSchema, count) ?? {}) as VisitData;
  if (visitType === 'follow_up') {
    // The form refuses first-visit sections on a follow-up (the schema's "then" lists them as false).
    const firstOnly = Object.entries(schema.then?.properties ?? {}).filter(([, v]) => v === false).map(([k]) => k);
    for (const k of firstOnly) {
      if (k in data) { count.dropped += 1; delete data[k]; }
    }
  }
  data = redactAll(data, identity, count) as VisitData;

  let sourceText: string | null = typeof a.source_text === 'string' && a.source_text.trim() ? a.source_text.trim().slice(0, MAX_SOURCE_TEXT) : null;
  if (sourceText) sourceText = redactAll(sourceText, identity, count) as string;

  const visitDate = typeof a.visit_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.visit_date) && !Number.isNaN(Date.parse(a.visit_date))
    ? a.visit_date : null;
  return { visitDate, sourceText, data, dropped: count.dropped, redacted: count.redacted };
}

/** Cost in US dollars from token counts and the configured prices, or null when either is unknown. */
export function costOf(inputTokens: number | null, outputTokens: number | null, prices: { input?: number; output?: number }): number | null {
  if (inputTokens === null || outputTokens === null || prices.input === undefined || prices.output === undefined) return null;
  return Math.round(((inputTokens * prices.input + outputTokens * prices.output) / 1_000_000) * 1e6) / 1e6;
}
