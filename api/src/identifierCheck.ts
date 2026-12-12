// Security review F3: names and phone numbers typed into a visit's free text by mistake.
//
// Finds the places in a visit where the patient's recorded name or phone number appears, so a
// practitioner can replace them with [name] before verifying. Only practitioners and admins are
// told (see loadVisit): they can read names anyway. Data entry operators are never told, because a
// yes/no answer would let them guess a name they are not allowed to see.
//
// Known limits: a name recorded in English letters is not found when written in Marathi script (or
// the other way round), relatives' names are not found, and a name that is also an ordinary word
// can give a false alarm. The warning helps; it does not replace reading the text.
import type { VisitData } from '@practice/shared';

export interface RecordedIdentity {
  fullName: string | null;
  phone: string | null;
}

/** Where the original transcription is reported, alongside form places such as "complaints.notes". */
export const SOURCE_TEXT = 'source_text';

/** Copies of the visit's own columns inside the form data; they hold no free text. */
const SKIPPED_KEYS = new Set(['schema_version', 'patient_id', 'visit_date', 'visit_type']);

/** Titles and honorifics, compared without capitals and full stops. */
const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'miss', 'smt', 'shri', 'shree', 'sau', 'kumari', 'kum', 'late', 'baby']);
const MIN_WORD = 3;
const MIN_PHONE_DIGITS = 7;

// A "word" is letters with their accent marks (Devanagari vowel signs are marks) and digits.
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}]';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function nameWords(fullName: string): string[] {
  const words = fullName.normalize('NFC').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  return [...new Set(words.filter((w) => [...w].length >= MIN_WORD && !TITLES.has(w.toLowerCase())))];
}

function matchers(identity: RecordedIdentity): ((text: string) => boolean)[] {
  const out: ((text: string) => boolean)[] = [];
  for (const word of nameWords(identity.fullName ?? '')) {
    const re = new RegExp(`(?<!${WORD_CHAR})${escape(word)}(?!${WORD_CHAR})`, 'iu');
    out.push((text) => re.test(text.normalize('NFC')));
  }
  const digits = (identity.phone ?? '').replace(/\D/g, '');
  if (digits.length >= MIN_PHONE_DIGITS) {
    // The last ten digits (the number without a country code), allowing spaces, dashes and dots between them.
    const tail = digits.slice(-10);
    const re = new RegExp(`(?<!\\d)${[...tail].join('[\\s.\\-]*')}(?!\\d)`);
    out.push((text) => re.test(text));
  }
  return out;
}

/** Every text value in the form data with its place: section, field and (for tables) column ids, without row numbers. */
function texts(value: unknown, path: string[], out: [string, string][]): void {
  if (typeof value === 'string') {
    out.push([path.join('.'), value]);
  } else if (Array.isArray(value)) {
    for (const v of value) texts(v, path, out);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (!SKIPPED_KEYS.has(k)) texts(v, [...path, k], out);
    }
  }
}

/** The places (for example "complaints.notes" or "source_text") whose text contains the name or phone. */
export function findIdentifiers(identity: RecordedIdentity | null, visit: { data: VisitData; sourceText: string | null }): string[] {
  if (!identity) return [];
  const match = matchers(identity);
  if (match.length === 0) return [];
  const all: [string, string][] = [];
  if (visit.sourceText) all.push([SOURCE_TEXT, visit.sourceText]);
  texts(visit.data, [], all);
  const found = new Set<string>();
  for (const [place, text] of all) {
    if (!found.has(place) && match.some((m) => m(text))) found.add(place);
  }
  return [...found];
}

/**
 * The text with the patient's recorded name words replaced by [name] and their phone by [phone].
 * Used on what an AI reading returns, before it is saved as a draft (rule 12). Same limits as above.
 */
export function redactIdentifiers(identity: RecordedIdentity | null, text: string): string {
  if (!identity) return text;
  let out = text.normalize('NFC');
  for (const word of nameWords(identity.fullName ?? '')) {
    out = out.replace(new RegExp(`(?<!${WORD_CHAR})${escape(word)}(?!${WORD_CHAR})`, 'giu'), '[name]');
  }
  const digits = (identity.phone ?? '').replace(/\D/g, '');
  if (digits.length >= MIN_PHONE_DIGITS) {
    out = out.replace(new RegExp(`(?<!\\d)${[...digits.slice(-10)].join('[\\s.\\-]*')}(?!\\d)`, 'g'), '[phone]');
  }
  return out === text.normalize('NFC') ? text : out;
}
