// Measuring a reader against a gold set (step 5e), with a fake reader and made-up pages only.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { evaluate, report } from '../src/ai/evaluate.ts';
import { fakeReader, ReaderError } from '../src/ai/reader.ts';

const schema = JSON.parse(readFileSync(new URL('../../generated/versions/2.0/visit_schema.json', import.meta.url), 'utf8'));
const page = () => sharp({ create: { width: 400, height: 560, channels: 3, background: '#f4f1e8' } }).jpeg().toBuffer();

describe('evaluating a reader', () => {
  it('scores each field as correct, wrong, missed or extra, with list rows folded', async () => {
    const answers = [
      { data: { complaints: { items: [{ complaint: 'Acidity', score: 6 }, { complaint: 'Headache', score: 2 }] }, prescription: { items: [{ medicine: 'Triphala churna' }] } } },
      'not a form',
    ];
    const reader = fakeReader(() => answers.shift());
    const e = await evaluate(reader, schema, [
      { name: 'case-1', visitType: 'follow_up', pages: [await page()],
        expected: { complaints: { items: [{ complaint: 'Acidity', score: 5 }, { complaint: 'Headache', score: 2, trend: 'same' }] } } },
      { name: 'case-2', visitType: 'follow_up', pages: [await page()], expected: {} },
    ]);
    expect(e.failures).toEqual([{ name: 'case-2', error: 'The answer could not be read as a form.' }]);
    expect(e.fields).toEqual([
      { field: 'complaints.items.*.complaint', correct: 2, wrong: 0, missed: 0, extra: 0 },
      { field: 'complaints.items.*.score', correct: 1, wrong: 1, missed: 0, extra: 0 },
      { field: 'complaints.items.*.trend', correct: 0, wrong: 0, missed: 1, extra: 0 },
      { field: 'prescription.items.*.medicine', correct: 0, wrong: 0, missed: 0, extra: 1 },
    ]);
    expect(e.totals).toEqual({ correct: 3, wrong: 1, missed: 1, extra: 1 });
    expect(e.inputTokens).toBe(3000);
    const text = report(e);
    expect(text).toContain('complaints.items.*.score\t1\t1\t0\t0\t50%');
    expect(text).toContain('all fields\t3\t1\t1\t1\t50%');
  });

  it('records a reader error as a failed case and goes on', async () => {
    const reader = fakeReader(() => { throw new ReaderError('The reading service did not answer.'); });
    const e = await evaluate(reader, schema, [{ name: 'only', visitType: 'first_visit', pages: [await page()], expected: {} }]);
    expect(e.failures).toEqual([{ name: 'only', error: 'The reading service did not answer.' }]);
  });

  it('runs from the command line on a folder of cases, with the fake reader', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gold-'));
    try {
      mkdirSync(join(dir, 'case-1'));
      writeFileSync(join(dir, 'case-1', 'p3.jpg'), await page());
      writeFileSync(join(dir, 'case-1', 'case.json'), JSON.stringify({ visit_type: 'follow_up', pages: ['p3.jpg'],
        expected: { complaints: { items: [{ complaint: 'Acidity (made-up reading)', score: 4 }] } } }));
      const run = (env: Record<string, string>) => execFileSync(process.execPath, ['scripts/evaluate-reading.ts', dir],
        { cwd: new URL('..', import.meta.url), env: { ...process.env, APP_ENV: 'local', ...env }, encoding: 'utf8', stdio: 'pipe' });
      const out = run({ AI_SCAN_READER: 'fake' });
      expect(out).toContain('Reader: fake (fake-reader-1)');
      expect(out).toContain('complaints.items.*.complaint\t1\t0\t0\t0\t100%');
      expect(() => run({ AI_SCAN_READER: 'off' })).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
