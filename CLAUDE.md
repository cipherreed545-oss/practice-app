# Project: multi-practice Ayurveda visit records

First, read HANDOFF.md: it holds decisions and facts from the planning conversation that are not in the code. After each working session, append new decisions to its Decision log.

## What this is
A web app where independent Ayurvedic practices enter patient visit records (old records from paper scans, and new visits). Each practice's data must never be visible to another practice. Later phases add AI decision support (RAG with Claude), but not yet.

## Stack
- AWS Mumbai (ap-south-1): RDS PostgreSQL, Cognito, S3, ECS Fargate, CloudFront. See DEPLOYMENT.md. Row-level security is the isolation mechanism.
- Frontend: static web app that talks only to our API; it never holds database credentials.
- Form and validation come from one config: `config/form_config.json`. The JSON Schema (`generated/visit_schema.json`) and the kept copies in `generated/versions/` are generated from it. Never hand-edit generated files.

## Layout
`config/form_config.json` (source of truth) -> `scripts/build.py` -> `generated/` (never hand-edit). `db/bootstrap.sql` and `db/migrations/` (numbered, never edit an applied one). `tests/` must pass before every commit: `make check && make test`. `legacy/` is reference only.

## Rules (always follow)
1. Use plan mode first. Show the plan and wait for approval before editing.
2. Make small changes. One feature per branch, with tests.
3. Never put database credentials or AWS keys in frontend code or in Git. Secrets go in environment files that are git-ignored.
4. All schema changes go in numbered migration files. Never edit the live database by hand.
5. Every new table needs row-level security and a test proving that practice A cannot read or write practice B's rows.
6. No real patient data in development, tests or screenshots. Use dummy records only.
7. Do not store patients' names, phone numbers or addresses outside `patient_identity`. (Staff display names live in `practice_staff`; they are not patient data.)
8. Config changes must be additive (new fields or options). Old records keep the schema version they were saved under.
9. UI text is in English. Use plain wording and sentence case.
10. Do not delete records from the app. Use a status instead.

## Roles
admin, practitioner, visiting_practitioner, data_entry, front_desk, therapist, pharmacist. A person may hold several roles in a practice (`memberships.roles`) and may do whatever any of them allows. The groups are defined once in the database (`has_role`, migration 012) and mirrored in `shared/src/roles.ts` (`can(roles, ability)`): keep the two in step. Only practitioners and visiting practitioners can verify a visit, and only while their registration (`practitioner_registrations`, migration 014) has been checked by the platform owner and has not expired; nobody in a practice can mark a registration checked. Only admins, practitioners, visiting practitioners and front desk can read `patient_identity`. Front desk, therapists and pharmacists see no visits or scans; therapists and pharmacists see patient codes only until their own screens exist. Appointments (migration 016): admins, practitioners, visiting practitioners and front desk book, move, cancel and check in; therapists see the calendar; only admins, practitioners and visiting practitioners start a consultation (which opens a visit). Appointments hold no clinical text, so front desk never needs to see a visit. Pharmacy stock (migration 020) is seen by admins, pharmacists and practitioners and changed by admins and pharmacists; stock is an add-only ledger of movements (`stock_movements`), never edited. Admins, pharmacists and practitioners dispense from verified prescriptions (migration 022); pharmacists read prescription rows only through `prescriptions_to_dispense()`, which returns the rows and the patient code and nothing else from the visit. Expired stock is never dispensed. Panchakarma programmes (migration 040) are seen by admins, practitioners, visiting practitioners and therapists, planned, booked, stopped and given procedure consent by admins, practitioners and visiting practitioners, and their templates managed by admins and practitioners; front desk sees only the booked therapy appointments. Therapists start and finish their own therapy appointments and write session notes for them. No programme session starts without the latest procedure consent being given. Billing (migration 050): admins, practitioners, visiting practitioners, front desk and pharmacists issue and read invoices and record payments; only admins manage the price list, issue credit notes, record refunds and see the GST report. Issued invoices, credit notes and payments are never changed or deleted, and only the billing functions write them. GST rates in `gst_rates` are placeholders until the accountant confirms them.

## AI foundation rules (see AI_FOUNDATION.md)
11. Store option codes, not display labels. Labels live in the config in English and Marathi.
12. Keep the verbatim source text and the scan reference for every visit. Record provenance (`data_origin`). Never transcribe identity pages (such as page 1) into the source text, and replace any name in it with [name].
13. Data may leave the production database for AI use only through the `ai_eligible_*` views, after de-identification.
14. Call any AI model only from the server-side gateway, never from the browser. Never send identity fields.
15. Split training data by patient. The gold evaluation set is frozen and never used for training.
16. Consent is per purpose and append-only. A withdrawal is a new row, never an edit.
17. Synthetic data for training must not be generated with Claude unless Anthropic has confirmed in writing that this is allowed. Use rule-based generators defined with practitioners. Label synthetic data everywhere and never mix it into evaluation sets.
18. Keep real patient data out of this repository, CI logs and every AI coding session. Staging and development use dummy data only.
