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
Claude plan prices and limits, Bedrock model ids and availability in the account, AWS costs, entity registration steps and timelines, and every clinical option list in `config/form_config.json` (drafted from a few sample pages, needs practitioner review).

## Open items waiting on the founder
1. The practitioner's medicine list (formulary), even as a photo of the dispensary price list.
2. Practitioner review of the form option lists and the shorthand glossary.
3. Company registration, domain, business email, AWS accounts.
4. Lawyer: data-sharing agreement, consent notice wording, minors' records.
5. Question to Anthropic about using Claude outputs for training.

## Known technical gaps
Editing a verified visit does not return it to draft (Phase 3). Users and memberships are created by script until Phase 5. Record views are not logged yet (Phase 6).

## Decision log (append new entries, newest last)
- Phase 1 completed: schema, migrations for plain PostgreSQL, build script, 60 passing tests.
