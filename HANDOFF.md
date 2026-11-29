# Handoff: context from the planning conversation

Claude Code starts each session with no memory of the planning chat. This file carries the decisions and facts that are not obvious from the code. Read it together with CLAUDE.md, PLAN.md, README.md, AI_FOUNDATION.md and DEPLOYMENT.md. At the end of every working session, add new decisions to the Decision log below.

## The project in one paragraph
A web app for independent Ayurvedic practices to record patient visits (old paper records and new ongoing visits), stored in a database, with later AI decision support for practitioners. The AI is support only: the practitioner decides, and the system never gives diagnoses or advice directly to patients.

## Who is building it
A non-developer founder who is new to AWS and wants plain-language explanations, small steps, and a plan to approve before any code is written. Explain commands and AWS terms briefly. Do not assume prior cloud knowledge. Do not run anything that costs money or touches AWS without asking.

## Decisions made
- Practices are independent. One practice must never see another's data. Isolation is enforced in the database (row-level security), not only in the app.
- Practitioners have agreed in principle to pool de-identified data across practices for AI training. This still needs a written data-sharing agreement and per-patient consent by purpose. Until it exists, nothing pooled is used.
- Hosting: AWS Mumbai (ap-south-1), disaster recovery in Hyderabad (ap-south-2). The company, domain and real AWS accounts do not exist yet. Phase 2 to 6 run locally with dummy data.
- Roles: admin, practitioner, data_entry. Only practitioners verify visits. Data entry cannot read names, phone numbers or addresses. Only practitioners and admins record consent.
- Two AI tracks start after the data foundation: (1) RAG with Claude on Amazon Bedrock (India region) behind a server-side gateway; (2) an in-house open-source model trained on de-identified data. Choose per task by evaluating on a practitioner-written gold test set.
- Synthetic training data must be rule-based, defined with practitioners. Do not generate training data for the in-house model with Claude unless Anthropic has confirmed in writing that this is allowed (Commercial Terms restrict training competing models). Never mix synthetic data into evaluation sets.
- Form options will become stable codes with English and Marathi labels (schema version 2.0) in Phase 1b, before any data entry.

## Facts about the source data
- About 500 patients. Each file is a scanned paper record of roughly 30 pages, mostly Marathi handwriting mixed with English and Sanskrit formulation names. Camera-scanner OCR text layers are garbage; work from the page images.
- Structure: an intake form, baseline pages (symptoms, diet, routine, mental profile, examination), then dated follow-up visits over several years.
- Clinic shorthand seen: VP (probably Vata-Pitta, unconfirmed), "do" meaning same as last visit, "1-1-1" dose frequency, "7 दि" a seven-day course, O/E and P/A examination notes, Adv for advice. A practitioner must confirm the glossary.
- Formulation names were the least reliable part of transcription. A closed list of each practice's medicines (formulary) is needed. Practitioners must verify drug names, doses and dates.
- Fee arithmetic is scribbled between clinical notes and must be excluded. Page 1 holds identifiers and must be redacted before any AI processing.
- Some patients were minors at first visit, so consent for reuse needs legal advice.

## Compliance notes (verify with a lawyer)
- India's DPDP Rules were notified on 13 November 2025; the main obligations take effect on 13 May 2027. Build to them now.
- Never send identifying data to any AI model. De-identify first. All model calls go through the server-side gateway.

## Unverified items, check before relying on them
Claude plan prices and limits, Bedrock model ids and availability in the account, AWS costs, entity registration steps and timelines, and every clinical option list in `config/form_config.json` (drafted from a few sample pages, needs practitioner review), and every Marathi label in it (drafted by Claude in Phase 1b, needs practitioner review before `make release-form`).

## Open items waiting on the founder
1. The practitioner's medicine list (formulary), even as a photo of the dispensary price list.
2. Practitioner review of the form option lists and the shorthand glossary.
3. Company registration, domain, business email, AWS accounts.
4. Lawyer: data-sharing agreement, consent notice wording, minors' records.
5. Question to Anthropic about using Claude outputs for training.

## Known technical gaps
Users, memberships and staff names (`practice_staff`) are created by script until Phase 5. Record views are not logged yet (Phase 6).

## Decision log (append new entries, newest last)
- Phase 1 completed: schema, migrations for plain PostgreSQL, build script, 60 passing tests.
- 2026-11-29: The project is its own Git repository in `practice-app` (branch `main`). It was previously untracked inside a repository covering the whole home folder; that home-folder `.git` was left untouched. No GitHub remote yet: `repository1` is an unrelated 2021 placeholder, so the founder will choose or create the GitHub repository.
- 2026-11-29: Local development on macOS uses Homebrew `postgresql@16` (needs `LC_ALL`, set by `pg_local.sh`) and a project `.venv` for pytest. Node 24 LTS via nvm (`.nvmrc`); Node 20 is past end of life.
- 2026-11-29: Phase 2 stack: TypeScript end to end. API on Fastify with plain SQL through `pg`, tokens checked with `jose`; frontend will be Vite + React. npm workspaces: `api/`, `shared/` (later `frontend/`). Node runs the TypeScript directly (type stripping), so there is no API build step for now.
- 2026-11-29: Sign-in design: the API accepts only Cognito access tokens (issuer, client id, `token_use=access`, expiry, RS256 signature) and the user must exist in `users`. Local development uses `AUTH_MODE=dev`: the API signs dummy-user tokens with a key made in memory at start-up, and they pass through the same check. Dev mode is refused unless `APP_ENV` is local or test. The API must connect as `practice_app`.
- 2026-11-29: All database work goes through `db.withUser()`: one transaction, `set_config('app.user_id', $1, true)`, commit or rollback. A test forbids `pg` imports and `set_config` elsewhere. Logs record method and path only; errors drop the database `detail` field, which can contain row values.
- 2026-11-29: Open before the visit screens: Phase 1b (option codes and Marathi labels), the source of truth for consent (`patients.consent_status` versus `patient_consents`), and whether verbatim source text may contain names.
- 2026-11-29: Phase 1b decisions (founder approved): options are stored as codes with `label_en` and draft `label_mr` (config version 2.0, not yet released). `patient_consents` is the only source of truth for consent; `patients.consent_status` was removed in migration 003 and replaced by the `patient_consent_current` view. Operators never transcribe identity pages, and replace names in source text with [name] (CLAUDE.md rule 12).
- 2026-11-29: Migration 003 fixes found reviewing 002: consent order uses a `seq` identity column (rows saved in one transaction shared `recorded_at`, so a withdrawal could lose); `recorded_by` and `recorded_at` are set by a trigger (they could be spoofed or backdated); consent inserts are audited. `visit_type` stores `first_visit` / `follow_up`.
- 2026-11-29: Form versions: `generated/versions/<version>/` keeps each version's config and schema. `make release-form` freezes a version; after that the build refuses changes to it and any later config that removes or changes its sections, fields or option codes (retire options with `"retired": true`). Version 1.0 was never released or used, so it is not kept.
- 2026-11-29: GitHub repository: `cipherreed545-oss/practice-app` (private), remote `origin`. The founder signed in with `gh auth login`. Pushing from Claude Code needs the founder's permission for this session.
- 2026-11-29: Patients API. URLs carry the practice (`/api/practices/:orgId/...`); the API looks up the caller's role there inside the transaction and answers 404 "Not found." when there is none, also for another practice's patient ids. Patient codes are stored upper case and must contain at least one digit, so a name typed into the code box is refused. Responses are filtered by strict response schemas, so identity fields cannot leak. SQL dates are returned as `YYYY-MM-DD` text.
- 2026-11-29: Known gap: consent and (later) visit records show who recorded them only as a user id, because row-level security lets each person read only their own row in `users`. Showing colleagues' names needs a policy or view that exposes names of people in the same practice (Phase 3, "show who entered and who verified").
- 2026-11-29: Visits API. Form data is checked with Ajv (strict mode) against the schema registered in `schema_versions` for the visit's version, and a visit keeps that version when edited. The API copies `schema_version`, `patient_id` (the code), `visit_date` and `visit_type` into the form data from the visit's own columns and refuses a save where they disagree. Dates may not be in the future (India time) or before 1900. Edits must send back the `version` they read (409 otherwise). Out-of-order or duplicate first visits give warnings, not errors. `make dev-db` and the API tests register the current form version from `generated/seed_schema_version.sql`.
- 2026-11-29: The generated schema now refuses first-visit-only sections on a follow-up (`if visit_type is follow_up then those sections are false`). Written this way because Ajv's strict mode rejects `required` without matching `properties`; the Python jsonschema tests would not have caught it, the API tests do.
- 2026-11-29: Web app shell: Vite 8, React 19, React Router, TanStack Query, in `frontend/`. In development Vite forwards `/api` to the API, so browser and API share one address (CloudFront will do the same in AWS). The access token is kept in sessionStorage (cleared when the tab closes). The dummy-user sign-in exists only in development builds (`import.meta.env.DEV`); a test builds the production bundle and proves it contains no dummy users, no dev sign-in and no database or AWS settings. Production sign-in (Cognito) is Phase 7.
- 2026-11-29: npm 11 blocks package install scripts by default; esbuild and fsevents were left blocked and the build works without them.
- 2026-11-29: Local setup fix: the VS Code terminal loads `.env` (`python.terminal.useEnvFile`), and `.env.example` had `PGUSER=migrator`, so `make dev-db` ran as `migrator` and could not create the database. `.env.example` now uses `PGUSER=postgres` (local superuser); `dev_db.sh` always runs setup as the superuser (`PG_SUPERUSER`, default postgres); `make db-start` reports "already running" instead of failing.
- 2026-11-29: Visit screens. The web app bundles every kept form version (`generated/versions/*/form_config.json`) and opens each visit with the config of its own version; new visits use the current version. Before saving, empty answers, rows and sections are dropped, and first-visit sections are dropped on follow-ups. Field checks happen on the server only (its messages are shown); browser-side checking can be added later with the same generated schema. "Copy from previous visit" copies the latest earlier visit's form data without date, type or first-visit sections. Colleagues show as "a colleague" until names are visible (Phase 3).
- 2026-11-29: Phase 2 "Done when" is proven by `e2e/done-when.spec.ts` (Playwright, Chromium headless): enter three old visits out of order, timeline shows date order with day gaps, Practice B sees nothing. `make e2e` uses its own database `practice_e2e` and ports 3100/5174 so it never touches the development setup.
- 2026-11-29: Known gap carried to Phase 3: a practitioner or admin editing a verified visit leaves it verified (should return it to draft or require re-verification).
- 2026-11-29: Phase 3 plan approved with the recommended answers: practitioners may verify visits they entered themselves; "Send back with a note" is included; staff names are shown within a practice; admins see the review queue but can never verify.
- 2026-11-29: Migration 004. Any change to a visit's content (date, type, form data, original text, page reference, entry mode) returns it to draft and clears the verifier; verifying is always a separate step, so a verification applies to exactly the content checked. Only a practitioner verifies; a verified visit returns to draft only by being changed; the form version can no longer change. `visit_reviews` is an add-only history (verified, reopened, sent_back with a note); verified and reopened rows are written by a database trigger only, sent_back rows by practitioners only, on drafts only.
- 2026-11-29: Deviation from the approved plan, same visible result: staff names are in a new table `practice_staff` (display name per practice) instead of `users.display_name` plus a function. A policy letting colleagues read each other's memberships would query `memberships` from its own policy, which PostgreSQL rejects as infinite recursion, and forced row-level security also applies to the owner, so a privileged function cannot get around it. Emails stay private in `users` unchanged.
