// Measure a reader against a gold set of de-identified pages:
//   npm run -w api evaluate-reading -- path/to/gold
// The folder holds one folder per case, each with case.json:
//   { "visit_type": "follow_up", "pages": ["p3.jpg", "p4.jpg"], "expected": { ...form data... } }
// The reader comes from AI_SCAN_READER (fake, or bedrock with its settings, see .env.example).
// With bedrock this calls Claude on Amazon Bedrock and costs money; it is never run by the tests.
// Never put identity pages, page 1 or real names in a gold set, and never commit one.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadAiSettings } from '../src/config.ts';
import { bedrockReader } from '../src/ai/bedrock.ts';
import { fakeReader } from '../src/ai/reader.ts';
import { evaluate, report, type GoldCase } from '../src/ai/evaluate.ts';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: evaluate-reading.ts GOLD_FOLDER');
  process.exit(2);
}
const settings = loadAiSettings(process.env, process.env.APP_ENV ?? 'local');
if (settings.reader === 'off') {
  console.error('Set AI_SCAN_READER to fake or bedrock (see .env.example).');
  process.exit(2);
}
const reader = settings.reader === 'bedrock' ? bedrockReader(settings) : fakeReader();
const schema = JSON.parse(readFileSync(new URL('../../generated/visit_schema.json', import.meta.url), 'utf8'));

const cases: GoldCase[] = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()).sort().map((name) => {
  const spec = JSON.parse(readFileSync(join(dir, name, 'case.json'), 'utf8'));
  return { name, visitType: spec.visit_type, pages: spec.pages.map((p: string) => readFileSync(join(dir, name, p))), expected: spec.expected };
});
console.log(`Reader: ${reader.name} (${reader.model})`);
console.log(report(await evaluate(reader, schema, cases)));
