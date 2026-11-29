// Builds a fresh test database once per test run: bootstrap, the real migrations, the dummy seed.
// Uses the same superuser PG* variables as the Python tests (see README, "Run it locally").
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localStorage } from './storageEnv.ts';

export const TEST_DB = 'practice_api_test';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function psql(sql: string, database: string, user = process.env.PGUSER) {
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', database, '-f', '-'], {
    input: sql,
    env: { ...process.env, PGUSER: user },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
}

/** Create (or recreate) a database with the real migrations, the dummy seed and the current form version. */
export function createTestDatabase(DBNAME: string) {
  if (!process.env.PGHOST) {
    throw new Error('PGHOST is not set. Start the local database first: make db-start (see README).');
  }
  psql(`drop database if exists ${DBNAME} with (force);`, 'postgres');
  psql(
    `do $$ begin
       if not exists (select 1 from pg_roles where rolname = 'migrator') then
         create role migrator login nosuperuser nobypassrls; end if;
     end $$;
     create database ${DBNAME} owner migrator;`,
    'postgres',
  );
  psql(readFileSync(`${ROOT}db/bootstrap.sql`, 'utf8'), DBNAME);
  // Local test database only: let the application role log in (over the local socket, no password).
  psql('alter role practice_app login;', DBNAME);
  const python = process.env.PYTHON ?? 'python3';
  execFileSync(python, [`${ROOT}scripts/migrate.py`], {
    env: { ...process.env, PGDATABASE: DBNAME, PGUSER: 'migrator' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  psql(readFileSync(`${ROOT}db/seed/dummy.sql`, 'utf8'), DBNAME);
  psql(readFileSync(`${ROOT}generated/seed_schema_version.sql`, 'utf8'), DBNAME); // register the current form version
}

export default function setup() {
  localStorage();   // fails early with a clear message if local scan storage is not set up
  createTestDatabase(TEST_DB);
}
