// Comparing what AI read from the pages with the visit as a practitioner is about to verify it
// (step 5c). The API uses this to record the check (ai_feedback, migration 030) and the web app to
// list the fields to tick, so both always agree on the field names.

/** The visit's own columns, which are never read from the pages. */
const VISIT_FIELDS = new Set(['schema_version', 'patient_id', 'visit_date', 'visit_type']);

export type FieldOutcome = 'kept' | 'changed' | 'added' | 'removed';

export interface FieldComparison {
  /** A dotted path, with list rows by number: complaints.items.0.complaint */
  field: string;
  /** What was read, or null when nothing was read here. */
  read: unknown;
  /** What the visit holds now, or null when nothing. */
  current: unknown;
  outcome: FieldOutcome;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * Every filled-in field of a form's data, by path. Objects and lists of objects are opened up;
 * a list of plain values (such as tongue features) is one field.
 */
export function fieldValues(data: unknown, prefix = ''): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (value: unknown, path: string) => {
    if (isObject(value)) {
      for (const [k, v] of Object.entries(value)) {
        if (!path && VISIT_FIELDS.has(k)) continue;
        walk(v, path ? `${path}.${k}` : k);
      }
    } else if (Array.isArray(value) && value.some((v) => isObject(v) || Array.isArray(v))) {
      value.forEach((v, i) => walk(v, `${path}.${i}`));
    } else if (!isEmpty(value) && path) {
      out.set(path, value);
    }
  };
  walk(data, prefix);
  return out;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b) || (typeof a === 'string' && typeof b === 'string' && a.trim() === b.trim());

/** Each field that was read or is filled in now, with what happened to it, sorted by path (list rows by number). */
export function compareFields(read: unknown, current: unknown): FieldComparison[] {
  const r = fieldValues(read);
  const c = fieldValues(current);
  const fields = [...new Set([...r.keys(), ...c.keys()])].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return fields.map((field) => {
    const a = r.has(field) ? r.get(field) : null;
    const b = c.has(field) ? c.get(field) : null;
    const outcome: FieldOutcome = !r.has(field) ? 'added' : !c.has(field) ? 'removed' : same(a, b) ? 'kept' : 'changed';
    return { field, read: a, current: b, outcome };
  });
}
