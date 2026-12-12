// Measuring how well a reader reads pages, field by field, against a practitioner's own answers
// (the gold set; AI_FOUNDATION.md). The pages go through exactly the same steps as in the app:
// prepared the same way, the same instructions, the answer fitted to the form the same way.
// Run it with scripts/evaluate-reading.ts. The gold pages must be de-identified (no identity pages,
// no page 1, names written as [name]) and are never committed to the repository.
import { compareFields, type VisitData, type VisitType } from '@practice/shared';
import type { ScanReader } from './reader.ts';
import { AnswerError, SYSTEM_PROMPT, buildPrompt, preparePage, readAnswer } from './scanReading.ts';
import { ReaderError } from './reader.ts';

export interface GoldCase {
  name: string;
  visitType: VisitType;
  /** The page images, in order. */
  pages: Buffer[];
  /** What a practitioner says the pages hold, as form data. */
  expected: VisitData;
}

export interface FieldScore {
  /** List rows folded together: complaints.items.*.score */
  field: string;
  /** Read and the same as the practitioner's answer. */
  correct: number;
  /** Read, but different. */
  wrong: number;
  /** In the practitioner's answer, not read. */
  missed: number;
  /** Read, but not in the practitioner's answer. */
  extra: number;
}

export interface Evaluation {
  cases: number;
  /** Cases where the reader gave no usable answer, with our own message. */
  failures: { name: string; error: string }[];
  fields: FieldScore[];
  totals: Omit<FieldScore, 'field'>;
  inputTokens: number;
  outputTokens: number;
}

const fold = (field: string) => field.replace(/\.\d+\./g, '.*.');

export async function evaluate(reader: ScanReader, schema: object, cases: GoldCase[]): Promise<Evaluation> {
  const scores = new Map<string, FieldScore>();
  const failures: Evaluation['failures'] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  for (const c of cases) {
    let data: VisitData;
    try {
      const pages = await Promise.all(c.pages.map((p) => preparePage(p, 0)));
      const answer = await reader.read({ system: SYSTEM_PROMPT, prompt: buildPrompt(schema, c.visitType), pages });
      inputTokens += answer.inputTokens ?? 0;
      outputTokens += answer.outputTokens ?? 0;
      data = readAnswer(answer.text, schema, c.visitType, null).data;
    } catch (err) {
      if (!(err instanceof ReaderError || err instanceof AnswerError)) throw err;
      failures.push({ name: c.name, error: err.message });
      continue;
    }
    for (const f of compareFields(data, c.expected)) {
      const key = fold(f.field);
      const s = scores.get(key) ?? { field: key, correct: 0, wrong: 0, missed: 0, extra: 0 };
      if (f.outcome === 'kept') s.correct += 1;
      else if (f.outcome === 'changed') s.wrong += 1;
      else if (f.outcome === 'added') s.missed += 1;
      else s.extra += 1;
      scores.set(key, s);
    }
  }
  const fields = [...scores.values()].sort((a, b) => a.field.localeCompare(b.field));
  const totals = fields.reduce((t, f) => ({ correct: t.correct + f.correct, wrong: t.wrong + f.wrong, missed: t.missed + f.missed, extra: t.extra + f.extra }),
    { correct: 0, wrong: 0, missed: 0, extra: 0 });
  return { cases: cases.length, failures, fields, totals, inputTokens, outputTokens };
}

/** A plain-text table of the results. */
export function report(e: Evaluation): string {
  const pct = (s: Omit<FieldScore, 'field'>) => {
    const all = s.correct + s.wrong + s.missed + s.extra;
    return all === 0 ? '-' : `${Math.round((100 * s.correct) / all)}%`;
  };
  const lines = [
    `Cases: ${e.cases}, no usable answer: ${e.failures.length}. Tokens: ${e.inputTokens} in, ${e.outputTokens} out.`,
    ...e.failures.map((f) => `  ${f.name}: ${f.error}`),
    '',
    ['field', 'correct', 'wrong', 'missed', 'extra', 'accuracy'].join('\t'),
    ...e.fields.map((f) => [f.field, f.correct, f.wrong, f.missed, f.extra, pct(f)].join('\t')),
    ['all fields', e.totals.correct, e.totals.wrong, e.totals.missed, e.totals.extra, pct(e.totals)].join('\t'),
  ];
  return lines.join('\n');
}
