// Checks visit form data against the JSON Schema of the form version it is saved under.
// Schemas come from the schema_versions table (registered from generated/seed_schema_version.sql).
// A registered version never changes, so each is compiled once and kept.
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import type { Tx } from './db.ts';
import { HttpError } from './errors.ts';

// ajv-formats is published as CommonJS; depending on how it is loaded the function is the
// module itself or its default export.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (ajv: Ajv2020) => Ajv2020;

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const compiled = new Map<string, ValidateFunction>();

async function validatorFor(tx: Tx, version: string): Promise<ValidateFunction> {
  const cached = compiled.get(version);
  if (cached) return cached;
  const r = await tx.query<{ schema: object }>('select schema from schema_versions where version = $1', [version]);
  const schema = r.rows[0]?.schema;
  if (!schema) throw new HttpError(400, `Form version ${version} is not available.`);
  const validate = ajv.compile(schema);
  compiled.set(version, validate);
  return validate;
}

function describe(e: ErrorObject): string {
  const where = e.instancePath ? e.instancePath.slice(1).replaceAll('/', ' > ') : 'The form';
  if (e.keyword === 'additionalProperties') return `${where}: "${(e.params as { additionalProperty: string }).additionalProperty}" is not a field on this form`;
  if (e.keyword === 'enum') return `${where}: not one of the options on this form`;
  if (e.keyword === 'false schema' && e.schemaPath.startsWith('#/then')) return 'A follow-up visit cannot include the first-visit sections';
  if (e.keyword === 'if') return ''; // always paired with the clearer message above
  return `${where} ${e.message ?? 'is not valid'}`;
}

/** Throws a 400 listing each problem in plain words when the data does not fit its form version. */
export async function checkVisitData(tx: Tx, version: string, data: unknown): Promise<void> {
  const validate = await validatorFor(tx, version);
  if (validate(data)) return;
  const details = [...new Set((validate.errors ?? []).map(describe).filter(Boolean))];
  throw new HttpError(400, 'Some form details are not valid.', details);
}
