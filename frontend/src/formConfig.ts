// The form configs the web app knows, one per kept version (generated/versions/<version>/).
// New visits use the current config version; an existing visit always opens with the config of the
// version it was saved under, so its fields and options never change underneath it.
import current from '../../config/form_config.json';
import type { VisitData } from '@practice/shared';

export interface FormOption {
  code: string;
  label_en: string;
  label_mr?: string;
  retired?: boolean;
}

export interface FormField {
  id: string;
  label: string;
  label_mr?: string;
  type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multi' | 'rows' | 'term';
  /** For a term field: which codes of the shared vocabulary, such as diagnosis. */
  term_kind?: string;
  required?: boolean;
  min?: number;
  max?: number;
  /** Whole numbers only, such as a 0 to 10 score. */
  whole?: boolean;
  options?: FormOption[];
  cols?: FormField[];
}

export interface FormSection {
  id: string;
  title: string;
  title_mr?: string;
  first_only?: boolean;
  fields: FormField[];
}

export interface FormConfig {
  title: string;
  version: string;
  formulary: string[];
  sections: FormSection[];
}

const kept = import.meta.glob<FormConfig>('../../generated/versions/*/form_config.json', { eager: true, import: 'default' });
const byVersion = new Map(Object.values(kept).map((c) => [c.version, c]));

export const CURRENT_VERSION: string = (current as FormConfig).version;

export function configFor(version: string): FormConfig | null {
  return byVersion.get(version) ?? null;
}

/** Fields of the "visit" section that the visit's own details (date, type, patient) supply. */
export const VISIT_FIELDS = ['schema_version', 'patient_id', 'visit_date', 'visit_type'];

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v as object).length === 0;
  return false;
}

/** Remove empty answers, empty table rows and empty sections, so only what was entered is saved. */
export function tidy(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(tidy).filter((v) => !isEmpty(v));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const t = tidy(v);
      if (!isEmpty(t)) out[k] = typeof t === 'string' ? t.trim() : t;
    }
    return out;
  }
  return value;
}

/** Form data ready to save: tidied, without first-visit sections on a follow-up, without the visit's own details. */
export function dataToSave(config: FormConfig, data: VisitData, visitType: string): VisitData {
  const out = { ...(tidy(data) as VisitData) };
  for (const k of VISIT_FIELDS) delete out[k];
  if (visitType === 'follow_up') {
    for (const s of config.sections) if (s.first_only) delete out[s.id];
  }
  return out;
}

/** What "Copy from previous visit" carries over: everything except the visit's own details and baseline sections. */
export function copyableData(config: FormConfig, previous: VisitData): VisitData {
  return dataToSave(config, previous, 'follow_up');
}

/**
 * A place reported by the API (such as "complaints.notes", "complaints.items.complaint" or "source_text")
 * in words, for example "Complaints: Notes". Unknown places are shown as they are.
 */
export function placeLabel(config: FormConfig, place: string): string {
  if (place === 'source_text') return 'Original text, as written';
  const [first, ...rest] = place.split('.');
  const section = config.sections.find((s) => s.id === first);
  // Fields of the "visit" section sit at the top level of the data.
  const [sec, ids] = section ? [section, rest] : [config.sections.find((s) => s.id === 'visit'), [first!, ...rest]];
  if (!sec) return place;
  const words: string[] = sec.id === 'visit' ? [] : [sec.title];
  let fields: FormField[] | undefined = sec.fields;
  for (const id of ids) {
    const f: FormField | undefined = fields?.find((x) => x.id === id);
    if (!f) break;
    if (f.type !== 'rows' || words.length === 0) words.push(f.label);
    fields = f.cols;
  }
  return words.length > 0 ? words.join(': ') : place;
}
