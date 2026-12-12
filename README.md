# Practice records app

A multi-practice web app for Ayurvedic visit records. Each practice's data is isolated by the database itself. See `PLAN.md` for the roadmap, `CLAUDE.md` for project rules, `DEPLOYMENT.md` and `AWS_SETUP.md` for hosting, and `AI_FOUNDATION.md` for the AI design.

## Status
Phase 1 (foundation) is done:
- One config (`config/form_config.json`) generates the JSON Schema, a standalone form and the schema registration SQL.
- Database migrations for plain PostgreSQL 15+ with row-level security forced on every table.
- Automated tests prove practice isolation, role rules, no deletion, append-only consent and the AI eligibility gate.

Phase 2 (core app) is built. Its "Done when" is proven by a browser test (`make e2e`): an operator enters a patient's old visits out of order and sees the timeline in date order, and another practice cannot see them.
- API skeleton (TypeScript, Fastify): token checking for Cognito, a development login for local use, `GET /api/me`, and one transaction per request that sets `app.user_id`.
- Patients API: list and search by code, add a patient, view one patient, and consent by purpose (recorded by practitioners and admins only). Another practice's records answer "Not found."

| Endpoint | What it does |
|---|---|
| `GET /api/practices/:orgId/patients?code=&after=&limit=` | Patients by code (prefix search, pages of up to 200) |
| `POST /api/practices/:orgId/patients` | Add a patient: `{"code": "P001"}` (letters and numbers, at least one number) |
| `GET /api/practices/:orgId/patients/:patientId` | One patient with current consent per purpose |
| `GET /api/practices/:orgId/patients/:patientId/consents` | Current consent and the full history |
| `POST /api/practices/:orgId/patients/:patientId/consents` | Record consent or a withdrawal (practitioners and admins) |
| `POST /api/practices/:orgId/patients/:patientId/visits` | Add a new or historical visit. Saved as a draft; form data checked against its form version |
| `GET /api/practices/:orgId/visits/:visitId` | One visit, with a `version` to send back when editing |
| `PATCH /api/practices/:orgId/visits/:visitId` | Edit a visit. Refused if someone else saved it in between, or if data entry edits a verified visit |
| `GET /api/practices/:orgId/patients/:patientId/timeline` | The patient's visits oldest first, with days between visits, complaints, medicines, verification and any send-back note |
| `GET /api/practices/:orgId/review-queue` | Drafts waiting for review, by patient, oldest first (practitioners and admins) |
| `POST /api/practices/:orgId/visits/:visitId/verify` | Verify, sending the `version` read (practitioners only, while their registration is checked and current) |
| `POST /api/practices/:orgId/visits/:visitId/send-back` | Keep a draft and send it back with a note (practitioners only) |
| `GET /api/practices/:orgId/staff` | Display names of the people in the practice |

| `POST /api/practices/:orgId/patients/:patientId/scans?pageNumber=&identityPage=` | Upload one page image (the request body is the JPEG, PNG or WebP file, up to 15 MB) |
| `GET /api/practices/:orgId/patients/:patientId/scans` | The patient's pages: page number, rotation, identity flag, linked visits |
| `GET /api/practices/:orgId/scans/:scanId/image` | The image itself (identity pages: practitioners and admins only; never cached) |
| `PATCH /api/practices/:orgId/scans/:scanId` | Fix rotation or page number, mark an identity page, or withdraw a page |

Visits accept `scanIds` (the pages that belong to them). Scan images go only through the API: the browser never gets a direct link to storage. Uploads are checked to be real images and re-saved without hidden metadata (such as GPS location); the stored name holds only codes.

Editing a verified visit returns it to draft (the database does this) and the reply warns about it. Practitioners can send `"verify": true` with an edit to save and verify in one step.

Saving a visit can return `warnings` (for example a follow-up dated before the first visit). They never block the save.

- Web app (Vite, React, TypeScript): sign-in, choose practice, patients list with search and "Add patient", patient page with timeline and consent status, and the visit form built from the config (English and Marathi labels, first-visit sections hidden on follow-ups, "Add old visit from paper" with original text and page reference, "Copy from previous visit", warnings and field errors in plain words).

Phase 3 (verification) is built. Its "Done when" is proven by a browser test: a practitioner finds a draft in the review queue, sends it back with a note, the operator fixes it, the practitioner verifies it; data entry has no Verify button and the API refuses them; practice B sees none of it.
- Screens: "Review queue (n)" for practitioners and admins, grouped by patient; a review view with the paper record's original text beside the form; Verify, Save changes and verify, and Send back with a note; names of who entered, verified and sent back; review history on each visit.
- Possible names (security review F3): practitioners and admins see a warning when a visit's text contains the patient's recorded name or phone number, with the boxes marked, and Verify asks first. Data entry is never told. It cannot find a name written in another script.

Phase 4 (scans) is built. Its "Done when" is proven by a browser test (`e2e/scans.spec.ts`): pages are uploaded, shown beside the form, linked to a visit and reviewed, and practice B gets "Not found" for practice A's image by any address.
- Screens: "Scanned pages" on the patient page (upload many pages at once in name order, thumbnails, identity pages, rotate, withdraw); a page viewer beside the form during historical entry and review (zoom, fit to width, rotate, previous and next page, "This page belongs to this visit", page reference filled in from the linked pages).

Phase 5 (admin) is built, proven end to end by a browser test (`e2e/admin.spec.ts`): an admin adds a practitioner, who records a patient's identity details and consent; data entry sees the consent but never the name; the admin removes the practitioner, who is locked out at once; practice B sees none of it.
- People (admins only): "People" page to add a person (email, display name, one or more roles), change roles and names, and remove people (they lose access at once; their names stay on history; if they have no practice left, their sign-in account is turned off too, and re-inviting turns it back on). At least one admin always remains. On this computer, invited people appear in the dummy-user sign-in list; in AWS, Cognito will email them a temporary password (Phase 7).

| Endpoint | What it does |
|---|---|
| `GET /api/practices/:orgId/members` | Everyone who is or was in the practice, with emails (admins only) |
| `POST /api/practices/:orgId/members` | Add a person: `{"email", "displayName", "roles": [...]}` |
| `PATCH /api/practices/:orgId/members/:userId` | Change roles (`{"roles": [...]}`) or display name |
| `POST /api/practices/:orgId/members/:userId/remove` | Remove a person (kept as removed, never deleted) |

- Medicine list: "Medicines" page (everyone can see it; admins and practitioners add one or paste many, rename, retire, restore). The visit form's Medicine box suggests these names; other names can still be typed for old records.
- Consent: on the patient page, practitioners and admins record consent per purpose (given or withdrawn, by the patient or a parent or guardian) under a notice version from `config/consent_notices.json`. Everyone sees the current status and history.

| Endpoint | What it does |
|---|---|
| `GET /api/practices/:orgId/formulary?includeRetired=` | The practice's medicine list |
| `POST /api/practices/:orgId/formulary` | Add names: `{"names": ["...", "..."]}` (repeats are skipped) |
| `PATCH /api/practices/:orgId/formulary` | Rename, retire or restore: `{"name", "newName"?, "active"?}` |
| `GET /api/practices/:orgId/branches` | The practice's branches, main branch first (everyone in the practice) |
| `POST /api/practices/:orgId/branches` | Add a branch: `{"name"}` (admins only) |
| `PATCH /api/practices/:orgId/branches/:branchId` | Rename, close or reopen: `{"name"?, "status"?}` (admins only; the main branch stays open) |
| `GET /api/terminology/diagnosis?q=` or `?codes=` | Diagnosis codes from the shared vocabulary: up to 20 offered codes matching a name, synonym or code, or the names of given codes (anyone signed in) |
| `GET /api/practices/:orgId/registrations` | Practitioner registrations with their status (`checked`, `not_checked`, `expired`): everyone's for admins, your own for anyone else |
| `PUT /api/practices/:orgId/registrations/:userId` | Enter or renew a registration: `{"council", "registrationNumber", "validUntil"}` (admins, or practitioners for themselves). Changing any detail needs a new check |

- Identity details: name, phone and address on the patient page, and "Find by name" on the patients page, for practitioners and admins only. The patient list marks patients with no identity details yet. Data entry never receives these from any endpoint (tested across the whole API).

| Endpoint | What it does |
|---|---|
| `GET` / `PUT /api/practices/:orgId/patients/:patientId/identity` | Read or save name, phone and address (practitioners and admins) |
| `GET /api/practices/:orgId/identity-search?name=` | Find patients by any part of their name (practitioners and admins) |

Phase 6 (security) is built in code; its "Done when" also needs a lawyer's review of consent and retention wording (see `docs/security/`):
- Access log: every view of a patient's records (patient page, timeline, visit, identity details, name search, scanned pages, consent) and of the people list, review queue and the log itself is recorded, add-only, in the same transaction as the read. Search words are never stored. Admins see their practice's log on the "Access log" page and, on each patient page, who has viewed that patient.

| Endpoint | What it does |
|---|---|
| `GET /api/practices/:orgId/access-log?userId=&patientId=&before=&limit=` | Views of records, newest first (admins only) |

- Hardening: every API reply is marked "never cache" and carries protective headers; a per-person limit of 600 requests a minute; automatic sign-out after 15 minutes without activity (warning a minute before); the web app's headers and content security policy in `frontend/security-headers.ts` (sent by `vite preview` now, by CloudFront in Phase 7); in AWS the API refuses to start unless Cognito requires multi-factor sign-in for everyone. `make check` also scans tracked files for secrets and audits packages for known vulnerabilities.

- Sign-in with Amazon Cognito (Phase 7.4b, `frontend/src/cognito.ts`): production builds show a "Sign in" button that goes to Cognito's own sign-in pages (password and authenticator app code) and come back to `/signed-in` (authorization code with PKCE; the returned `state` is checked). The 15-minute access token is renewed quietly while the app is in use; signing out, and the idle sign-out, revoke the refresh token and pass through Cognito's sign-out page, so the next person at a shared computer must sign in again. Settings are given at build time: `VITE_COGNITO_DOMAIN`, `VITE_COGNITO_CLIENT_ID`, `VITE_SIGNIN_REDIRECT` (from the Terraform outputs; step 7.6 does this). Development builds keep the dummy sign-in, and also show the Cognito button when those settings are given.
- Security documents in `docs/security/`: threat model, the Phase 6 review (24 findings with outcomes), backups and recovery, breach-response runbook, and a DPDP checklist for the lawyer. The review is a self-review by Claude; an independent review and a penetration test are still required before real data.

Not done yet: running in AWS. Phase 7 is written in `infra/` and the code, but nothing is applied until the AWS accounts exist (see `infra/README.md`).
`legacy/supabase-prototype/` holds the earlier prototype for reference only.

## Layout
| Path | What it is |
|---|---|
| `config/form_config.json` | Source of truth for form fields and options. Edit this, then `make build` |
| `config/consent_notices.json` | Consent notice versions that can be chosen when recording consent (add versions; never remove one) |
| `generated/` | Built files. Never edit by hand; CI fails if they are stale |
| `db/bootstrap.sql` | Run once per database by an administrator. Creates the app role |
| `db/migrations/` | Numbered SQL migrations. Never edit one after it is applied; add a new one |
| `scripts/` | `build.py`, `migrate.py`, `pg_local.sh` (standard library and psql only) |
| `tests/` | Isolation, catalog guard and build tests (Python, against the database directly) |
| `api/` | The API (TypeScript, Fastify). `api/test/` holds its tests |
| `frontend/` | The web app (Vite, React, TypeScript). `frontend/test/` holds its tests |
| `e2e/` | Browser tests of the whole app (Playwright) |
| `docs/security/` | Threat model, security review, backups and recovery, breach runbook, DPDP checklist |
| `shared/` | Types and dummy development users shared by the API and the web app |
| `db/seed/dummy.sql` | Dummy practices, users and patients for local development and API tests |

## How the database enforces isolation
- The API connects as `practice_app`, which is not a superuser and cannot bypass row-level security.
- Inside every transaction the API runs `select set_config('app.user_id', '<cognito sub>', true);`. No user id means no rows.
- Row-level security is forced on all tables, so even the owner role is restricted. `test_catalog.py` fails if a new table lacks it.
- `practice_app` has no DELETE privilege anywhere. Verification, consent and AI settings have extra rules in triggers, policies and grants.

## Run it locally
Needs Python 3.9+, the `psql` client, and PostgreSQL 15+ server binaries. Docker is optional.
On macOS: `brew install postgresql@16`, then add `/opt/homebrew/opt/postgresql@16/bin` to your PATH so `psql` is found.

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt   # make uses .venv when present
make db-start                          # throwaway local PostgreSQL (or: docker compose up -d)
export PGHOST=/tmp/practice-pg PGPORT=55432 PGUSER=postgres   # printed by make db-start
make test                              # builds a fresh database, applies migrations, runs all tests
make db-stop
```
`make test` runs the Python database tests, the API tests and the web app tests. `make e2e` runs the browser test of the whole app against its own database (`practice_e2e`) and ports (3100, 5174); the first time, run `npx playwright install chromium`. `make check` also type-checks the TypeScript.

### Automatic checks on GitHub
Every pull request and every merge to `main` runs `make check`, `make test`, `make e2e` and `make infra-check` (the Terraform in `infra/`, checked without any AWS access) on a fresh GitHub Linux machine (`.github/workflows/ci.yml`), with dummy data only and no secrets. Results show as a green tick or red cross on the pull request; click it for the log. When a browser test fails, the run's page offers `e2e-traces` to download (kept 7 days); open a trace with `npx playwright show-trace <file>.zip`. Do not merge a pull request with a red cross: GitHub's Free plan cannot enforce this for private repositories. After the checks pass on `main`, `.github/workflows/deploy-staging.yml` releases to staging; it does nothing until the AWS staging account exists (see `infra/README.md`).

### The API container image (for AWS)
`api/Dockerfile` builds the image the API will run as in AWS (built from the repository root: `docker build -f api/Dockerfile .`). It holds only the API, the shared code and the consent notices, runs as a non-root user, and sets `NODE_ENV=production`, so it refuses to start as local or test. Deployed, it also needs `APP_DB_CA_FILE` (set in the image) and `TRUSTED_PROXIES` (see `.env.example`). Docker is not needed locally: every pull request builds the image, scans it with Trivy and runs `scripts/image_smoke.sh`. AWS's RDS certificates are in `api/certs/`; to refresh them, download `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem` over the file and open a pull request.

### Run the API locally
Needs Node 24 (`nvm install 24 && nvm use`; the version is in `.nvmrc`).
```bash
npm ci                                 # install packages
make db-start                          # safe to run again; export the PG* variables it prints (VS Code terminals load them from .env)
make storage-start                     # local scan storage (SeaweedFS: brew install seaweedfs); safe to run again
make dev-db                            # rebuild practice_dev with dummy data
cp .env.example .env                   # local settings: APP_ENV=local, AUTH_MODE=dev
make api                               # API on http://127.0.0.1:3000
```
In a second terminal, `make web` starts the web app on http://127.0.0.1:5173 and forwards `/api` to the API. Choose a dummy user to sign in.

Or call the API directly: sign in as a dummy user with `POST /api/dev/login` and `{"userId": "<id from shared/src/devUsers.ts>"}`, then send the returned token as `Authorization: Bearer <token>`.
The development login only exists when `AUTH_MODE=dev`, and the API refuses to start with it unless `APP_ENV` is `local` or `test`.

With Docker instead: `docker compose up -d`, then `export PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=postgres`.

## Changing the form
Options are saved as codes, for example `{"code": "follow_up", "label_en": "Follow-up", "label_mr": "पुढील भेट"}`. Records hold the code, so labels can be reworded at any time. Codes never change.

1. Edit `config/form_config.json`. Make changes additive: new fields or options. To stop offering an option, add `"retired": true` to it; never remove it or change its code.
2. `make build` and commit the generated files, including `generated/versions/<version>/`.
3. Bump `version` in the config for any change that affects saved records. Register the new schema with the generated `seed_schema_version.sql`. Old visits keep the version they were saved under.
4. When a version is ready for real records, run `make release-form` and commit. A released version is frozen, and `make check` refuses any later config that removes or changes its sections, fields or option codes.

Number fields may say `"whole": true` (whole numbers only, such as the 0 to 10 complaint score). A `term` field holds codes from the shared vocabulary (the `terminology` table) and must sit where the database checks them: today only `assessment.diagnosis_codes`, with `"term_kind": "diagnosis"` (migration 015).

Version 2.0 is not released yet: its option lists and Marathi labels are drafts waiting for practitioner review.

## Changing the database
Add `db/migrations/00N_name.sql`. Every new table needs row-level security (enabled and forced), grants for `practice_app` that exclude DELETE, and tests in `tests/` showing practice A cannot read or write practice B's rows.
A rule meant only for the table owner (its own functions and triggers) must say `current_user = '<owner>'`, never "not `practice_app`"; see migration 009 for how to write the owner's name in. `tests/test_catalog.py` checks this.

## Known gaps to handle in later phases
- Editing a verified visit does not yet send it back to draft (Phase 3).
- Users and memberships are created by an administrator script; the invite flow is Phase 5.
- No logging of record views yet; the audit log covers inserts and updates (Phase 6).
- The migration role and `practice_app` need passwords and network rules set in AWS (Phase 7).
- Tests run on PostgreSQL 16. Confirm the RDS version is 15 or newer, because the eligibility view uses `security_invoker`.
