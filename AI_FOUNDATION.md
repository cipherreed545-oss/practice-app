# AI foundation: two tracks on one data base

Track A: RAG with a frontier model API. Track B: in-house open-source model. Both read from the same governed data. Which one answers a given task is decided by evaluation, not by architecture.

## Decide now (hard to retrofit)
1. Consent by purpose, per patient, append-only (`patient_consents`).
2. Practice-level AI settings (`organizations.allow_*`). Pooling across practices needs legal agreements.
3. Option codes, not labels. Config options become `{code, label_en, label_mr}`; schema version 2.0. Medicines map to canonical terminology codes.
4. Keep verbatim source text and the scan reference for every visit.
5. Provenance: `data_origin`, `extraction_meta`, and the verified gate (`status='verified'`).
6. Identity separation (already in place) and stable patient and visit ids.

## Add later (additive)
Embeddings and vector search (per-practice indexes plus a shared classical-text library), the AI gateway, de-identification and dataset jobs, `ai_runs` and `ai_feedback` tables, training environment, model registry.

## Shared pipeline
1. Eligibility: only rows in `ai_eligible_*` views (verified, practice allows, latest consent given).
2. De-identify: drop identity, shift dates per patient but keep intervals, generalize ages to bands, scrub names from free text, review small groups for re-identification risk.
3. Snapshot: immutable dataset versions with a manifest (visit ids, schema version, filters, hash).
4. Split by patient, never by visit. Freeze a gold evaluation set reviewed by practitioners. Never train on it.
5. Ongoing: nightly incremental snapshots of newly verified, consented records. Backfill uses the same path.

## Track A: RAG with frontier API (server-side gateway)
Gateway checks the practice setting and consent, removes identifiers, retrieves only that practice's cases plus the shared library, calls the model, logs the run (model, retrieved ids, output, cost), and records practitioner feedback (accepted, edited, rejected).

## Track B: in-house model
Separate environment that only receives de-identified snapshots, never the production database. Fine-tune an open model, evaluate on the gold set, register the model, serve it behind the same gateway. Start with narrow tasks (extraction, classification, summaries) because early volume is small.

## Decision gate
Compare on the gold set, per task: baseline, RAG with frontier model, in-house model. Measure agreement with practitioners, contraindication flags, unsafe suggestions, cost and latency. Choose per task. A hybrid is allowed.
