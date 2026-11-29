# Practice records app

A multi-practice web app for Ayurvedic visit records. Each practice's data is isolated by the database itself. See `PLAN.md` for the roadmap, `CLAUDE.md` for project rules, `DEPLOYMENT.md` and `AWS_SETUP.md` for hosting, and `AI_FOUNDATION.md` for the AI design.

## Status
Phase 1 (foundation) is done:
- One config (`config/form_config.json`) generates the JSON Schema, a standalone form and the schema registration SQL.
- Database migrations for plain PostgreSQL 15+ with row-level security forced on every table.
- 60 automated tests prove practice isolation, role rules, no deletion, append-only consent and the AI eligibility gate.

Not built yet: the API, the login (Cognito), the real web app, scans, admin screens. They are Phases 2 to 5.
`legacy/supabase-prototype/` holds the earlier prototype for reference only.

## Layout
| Path | What it is |
|---|---|
| `config/form_config.json` | Source of truth for form fields and options. Edit this, then `make build` |
| `generated/` | Built files. Never edit by hand; CI fails if they are stale |
| `db/bootstrap.sql` | Run once per database by an administrator. Creates the app role |
| `db/migrations/` | Numbered SQL migrations. Never edit one after it is applied; add a new one |
| `scripts/` | `build.py`, `migrate.py`, `pg_local.sh` (standard library and psql only) |
| `tests/` | Isolation, catalog guard and build tests |

## How the database enforces isolation
- The API connects as `practice_app`, which is not a superuser and cannot bypass row-level security.
- Inside every transaction the API runs `select set_config('app.user_id', '<cognito sub>', true);`. No user id means no rows.
- Row-level security is forced on all tables, so even the owner role is restricted. `test_catalog.py` fails if a new table lacks it.
- `practice_app` has no DELETE privilege anywhere. Verification, consent and AI settings have extra rules in triggers, policies and grants.

## Run it locally
Needs Python 3.9+, the `psql` client, and PostgreSQL 15+ server binaries. Docker is optional.
On macOS: `brew install postgresql@16`, then add `/opt/homebrew/opt/postgresql@16/bin` to your PATH so `psql` is found.

```bash
python3 -m venv .venv && .venv/bin/pip install pytest jsonschema   # make uses .venv when present
make db-start                          # throwaway local PostgreSQL (or: docker compose up -d)
export PGHOST=/tmp/practice-pg PGPORT=55432 PGUSER=postgres   # printed by make db-start
make test                              # builds a fresh database, applies migrations, runs all tests
make db-stop
```
With Docker instead: `docker compose up -d`, then `export PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=postgres`.

## Changing the form
1. Edit `config/form_config.json`. Make changes additive (new fields or options).
2. `make build` and commit the generated files.
3. Bump `version` in the config for any change that affects saved records. Register the new schema with the generated `seed_schema_version.sql`. Old visits keep the version they were saved under.

## Changing the database
Add `db/migrations/00N_name.sql`. Every new table needs row-level security (enabled and forced), grants for `practice_app` that exclude DELETE, and tests in `tests/` showing practice A cannot read or write practice B's rows.

## Known gaps to handle in later phases
- Editing a verified visit does not yet send it back to draft (Phase 3).
- Users and memberships are created by an administrator script; the invite flow is Phase 5.
- No logging of record views yet; the audit log covers inserts and updates (Phase 6).
- The migration role and `practice_app` need passwords and network rules set in AWS (Phase 7).
- Tests run on PostgreSQL 16. Confirm the RDS version is 15 or newer, because the eligibility view uses `security_invoker`.
