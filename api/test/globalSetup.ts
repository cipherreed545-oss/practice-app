// Builds a fresh test database once per test run: bootstrap, the real migrations, the dummy seed.
// Uses the same superuser PG* variables as the Python tests (see README, "Run it locally").
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TEST_DB = 'practice_api_test';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function psql(sql: string, database: string, user = process.env.PGUSER) {
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', database, '-f', '-'], {
    input: sql,
    env: { ...process.env, PGUSER: user },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
}

export default function setup() {
  if (!process.env.PGHOST) {
    throw new Error('PGHOST is not set. Start the local database first: make db-start (see README).');
  }
  psql(`drop database if exists ${TEST_DB} with (force);`, 'postgres');
  psql(
    `do $$ begin
       if not exists (select 1 from pg_roles where rolname = 'migrator') then
         create role migrator login nosuperuser nobypassrls; end if;
     end $$;
     create database ${TEST_DB} owner migrator;`,
    'postgres',
  );
  psql(readFileSync(`${ROOT}db/bootstrap.sql`, 'utf8'), TEST_DB);
  // Local test database only: let the application role log in (over the local socket, no password).
  psql('alter role practice_app login;', TEST_DB);
  const python = process.env.PYTHON ?? 'python3';
  execFileSync(python, [`${ROOT}scripts/migrate.py`], {
    env: { ...process.env, PGDATABASE: TEST_DB, PGUSER: 'migrator' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  psql(readFileSync(`${ROOT}db/seed/dummy.sql`, 'utf8'), TEST_DB);
  psql(readFileSync(`${ROOT}generated/seed_schema_version.sql`, 'utf8'), TEST_DB); // register the current form version
}
