# Build plan

Work in Claude Code inside VS Code. Use **Sonnet 5.5** for normal building. Switch to **Opus 5.5** for the architecture step and for security reviews. In each phase: open plan mode, paste the prompt, review the plan, approve, then run the tests. Do not start the next phase until the "Done when" line is true.

## Phase 0: Setup (you, about 1 week)
- Legal first: a written data-sharing agreement among practices for pooled de-identified data, per-purpose consent notices, and lawyer review. Ask Anthropic in writing whether you may use Claude outputs to train your own model (see CLAUDE.md rule 17).
- AWS: follow AWS_SETUP.md (accounts, root MFA, IAM Identity Center, budgets, region restriction, logging) and DEPLOYMENT.md (target architecture). Book an experienced AWS reviewer for after week 1.
- GitHub repository with the starter files and CLAUDE.md.
- Claude Code in VS Code: start with the Max 5x plan if you will build daily, or Pro to try it. Keep real patient data out of the repository and every Claude session.
Done when: agreement drafted, AWS accounts exist, repository exists, CLAUDE.md is committed.

## Phase 1: Foundation (DONE: see README.md; remaining item: pick the frontend framework in Phase 2)
Prompt: "Read CLAUDE.md and the files here. Plan how to restructure this into a maintainable project: a build script that generates the JSON Schema and form from the config, a migrations folder for schema.sql, environment variable handling, and automated tests that prove practice isolation with two dummy practices. Propose the folder layout and framework choice (I prefer a static frontend, such as Vite with TypeScript), then wait for approval."
Target AWS (see DEPLOYMENT.md): replace the Supabase-specific parts. `auth.uid()` becomes a function reading a per-request setting that the API sets from the Cognito user id; add a users table keyed by that id; the API connects as a non-owner role with FORCE ROW LEVEL SECURITY; local development uses docker compose with Postgres.
Done when: one command rebuilds the schema and form; isolation tests pass against local Postgres.

## Phase 1b: AI-ready data foundation (do before any data entry)
Prompt: "Read AI_FOUNDATION.md and migrations_draft/002_ai_foundation.sql. Plan these changes: convert the form config options to stable codes with English and Marathi labels (schema version 2.0), add the draft migration with isolation tests, store verbatim source text and provenance with each visit, add per-purpose consent capture to the patient screen, and add the practice AI settings (changed only by the platform owner). Review the draft SQL critically and fix any problems."
Done when: consent purposes are captured, options are saved as codes, and tests prove the eligibility view returns only verified, consented, allowed records.

## Phase 2: Core app (BUILT: see README; the browser test in `e2e/` proves the "Done when")
Prompt: "Implement sign-in, practice selection, patient list by code, config-driven visit entry (first visit and follow-up), and a visit timeline per patient. Include the historical entry mode."
Done when: an operator can enter a patient's old visits in date order and see the timeline.

## Phase 3: Verification workflow (BUILT: see README; `e2e/verification.spec.ts` proves the "Done when")
Prompt: "Add a practitioner review queue of draft visits. A practitioner can edit and verify. Show who entered and who verified each visit. Data entry operators cannot verify."
Done when: tests prove operators cannot verify; the review queue works.

## Phase 4: Scans (BUILT: see README; images go through the API, not presigned links; `e2e/scans.spec.ts` proves the "Done when")
Prompt: "Add private scan upload to a private S3 bucket, with bucket policies and presigned URLs limiting access to the practice's own folder. Link scans to visits. Show the scan beside the form during historical entry, with zoom and rotate."
Done when: practice A cannot open practice B's files (tested).

## Phase 5: Admin (BUILT: see README; `e2e/admin.spec.ts` covers people, identity details and consent)
Prompt: "Add practice admin screens: invite users and set roles, manage the formulary, capture patient consent status, and manage the patient identity details (readable only by practitioners and admins)."

## Phase 6: Security and compliance (use Opus 5.5) (BUILT in code; documents in `docs/security/`; waiting on the lawyer's review)
Prompt: "Review the whole project for security. Check row-level security on every table and storage rule, add multi-factor login for practitioners, logging of record views, security headers, input validation, backups and point-in-time recovery settings, and a breach-response runbook. Produce a checklist against the DPDP Rules, noting what a lawyer must confirm."
Done when: review findings are fixed; a lawyer has reviewed consent and retention wording.

## Phase 7: AWS deployment, CI/CD and monitoring (WRITTEN for staging and production in `infra/` and `.github/workflows/`; nothing applied until the AWS accounts and the company domain exist; see `infra/README.md`)
Prompt: "Read DEPLOYMENT.md. Plan and implement the Terraform for the staging account first: VPC, RDS, Cognito, S3, ECR, ECS, load balancer, CloudFront, WAF, with GitHub Actions deploying via OIDC. Then add migrations, smoke tests, alarms and dashboards. Repeat for production behind a manual approval. Do not use any real data."
Done when: a merge to main deploys to staging automatically, production deploys after approval, alarms fire in a test, and a backup restore drill has passed.

## Phase 8: Pilot
Run with one practice using dummy then real data. Collect UI and field requests. Each request becomes a config change with a new schema version.

## Phase 9: AI tracks (start both on dummy or synthetic data; use Opus 5.5 for design and review)
Shared (9A): practitioner-written gold test cases (50 to 100), de-identification job, dataset snapshots, patient-level splits.

Track 1: in-house open-source model
- 9B-1 Synthetic data generator: rule-based, using rules the practitioners define (symptom patterns, prescriptions, follow-up outcomes). Label every record as synthetic. Never mix synthetic data into evaluation sets.
- 9B-2 Training pipeline in the `ml` account: dataset build, fine-tune a small open model on a narrow task (for example summarizing a visit timeline, or extracting fields from transcribed text), evaluate, register, serve behind the AI gateway.
- 9B-3 Swap in real de-identified data when volume allows. Synthetic data tests the pipeline; it does not teach clinical truth.

Track 2: RAG with a frontier model
- 9C-1 Knowledge base: ingest classical texts and references (check licenses of translations and commentaries), chunk, embed, store with pgvector.
- 9C-2 AI gateway on Bedrock in Mumbai: practice settings and consent checks, retrieval limited to the practice's own cases plus the shared library, run logging, practitioner feedback.
- 9C-3 Evaluate on the gold cases.

9D Decision gate: compare baseline, Track 1 and Track 2 per task on the gold cases, then choose or combine.

## Changing the form later
Edit the config, rebuild, add a new schema version, deploy. Old records stay valid.
