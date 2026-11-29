# DPDP Act 2023 and DPDP Rules 2025: checklist

For the lawyer and the founder. The Rules were notified on 13 November 2025; most obligations are
believed to apply from 13 May 2027 (HANDOFF). **This is the author's reading, not legal advice.**
Every row marked **Lawyer** needs a decision; every requirement summary needs confirming against the
text of the Act and Rules.

Status: **Done** = built and tested. **Partly** = some of it built. **Planned** = designed, built in a
later phase. **Not yet** = no work yet. **Lawyer** = needs a legal decision first.

## 1. Roles: who is responsible for what

| Question | Current assumption | Status |
|---|---|---|
| Who is the Data Fiduciary for patient data? | Each practice, for its own patients; the platform company acts as their Data Processor | **Lawyer.** Decides who notifies breaches, who answers patients' requests, and what the contracts say |
| Pooled, de-identified data across practices (AI training) | Not used until a written data-sharing agreement and per-patient consent exist (HANDOFF) | **Lawyer** |
| Is the platform, or any practice, a Significant Data Fiduciary? | Believed unlikely at this size | **Lawyer** |
| Contracts with processors: AWS; Anthropic through Amazon Bedrock (later) | Not signed yet | **Not yet:** the platform's own processor terms, and its terms with each practice |

## 2. Consent and notice

| Requirement (summary) | What the system does | Status |
|---|---|---|
| Consent is free, specific, informed, unambiguous, per purpose | Consent recorded per purpose: care record, AI decision support, model training, pooled training. A practitioner records it; the database sets who and when | **Done** |
| Withdrawal as easy as giving; processing stops | A withdrawal is a new record; the latest record per purpose wins. AI eligibility views include only patients whose latest consent is "given" | **Done** (records). **Planned:** stop all AI use automatically (Phase 9 gateway) |
| A notice: what data, which purposes, how to withdraw, how to complain to the Board | The notice version shown is recorded with each consent. The only version is "draft-2026-11", marked as not approved | **Lawyer:** wording. Believed to be required in English or a language of the Eighth Schedule on request, so a **Marathi** version is likely needed |
| Consent records kept as evidence | Add-only, never changed or deleted | **Done** |
| Consent for care itself vs. for AI uses | "Keeping a care record" is one purpose; whether care records need consent or rest on another legal ground | **Lawyer** |
| Consent managers (registered third parties) | Not used | **Lawyer:** confirm not required |

## 3. Children and people who cannot consent

| Requirement (summary) | What the system does | Status |
|---|---|---|
| Verifiable consent of a parent or lawful guardian for anyone under 18 | Consent can be recorded as "given by a parent or guardian" | **Partly.** **Lawyer:** how to verify the guardian (Rules are believed to require checking identity and age) |
| Old records of patients who were minors at their first visit (HANDOFF) | Nothing special yet | **Lawyer:** whether their records may be reused, and when consent passes to them |
| No tracking, behavioural monitoring or targeted advertising of children | None of these exist | **Done** (by design); keep it so |

## 4. Rights of patients (Data Principals)

| Right (summary) | What exists | Status |
|---|---|---|
| A summary of their data and of how it is processed | Practitioners can see everything about a patient, but there is no export or summary | **Not yet.** Decision 2026-11-30: build after the lawyer advises what to include |
| Correction, completion, updating | Identity details and visits can be edited; edited verified visits go back to draft; all edits audited | **Done** for staff-made corrections. **Not yet:** a recorded request process |
| Erasure | Nothing is deleted (CLAUDE.md rule 10); records can be withdrawn (scans) or consent withdrawn | **Lawyer:** this conflicts with erasure unless an exemption or retention duty applies (medical record-keeping rules, below) |
| Grievance redressal, with a response within a set time (believed 90 days) | No contact or process | **Not yet:** a named grievance officer and contact on the notice; a request log |
| Nomination (someone to act if the patient dies or cannot act) | Nothing | **Not yet** |

## 5. Security safeguards (believed to be Rule 6)

| Requirement (summary) | What exists | Status |
|---|---|---|
| Encryption, masking or similar | Data in transit: HTTPS (Phase 7); database TLS (open finding F14). At rest: RDS and S3 with KMS (Phase 7). Identity details kept apart, in their own table | **Planned** (AWS) / **Done** (separation) |
| Access control | Forced row-level security; roles; practitioners-only verification; data entry cannot read identity details; multi-factor sign-in for everyone (Phase 7 setting) | **Done** in code; **Planned** MFA setting |
| Visibility of access: logs and monitoring to detect unauthorised access | Add-only access log of every view; audit log of every change; admin review screens | **Done.** **Planned:** alarms (Phase 7) |
| Keeping logs (believed: at least one year) | Logs are never deleted for now | **Done** (kept). **Lawyer:** the period |
| Backups and continuity | Designed in [backups-and-recovery.md](backups-and-recovery.md) | **Planned** (Phase 7, with a restore drill) |
| Contracts that bind processors to the same safeguards | | **Not yet** |

## 6. Breach notification

| Requirement (summary) | What exists | Status |
|---|---|---|
| Tell the Board and each affected person without delay; detailed report to the Board within 72 hours (believed) | [breach-response.md](breach-response.md), with queries to find affected patients | **Partly:** runbook written. **Lawyer:** confirm the duties, CERT-In's 6-hour reporting, and who notifies |

## 7. Keeping and erasing data

| Question | Current state | Status |
|---|---|---|
| How long are clinical records kept? | Forever (rule 10) | **Lawyer:** professional and clinical-establishment rules on keeping medical records may require a minimum period; DPDP requires erasure once the purpose is served unless the law requires keeping them |
| Notice before erasure (believed: 48 hours, for classes listed in the Rules) | Not applicable yet | **Lawyer** |
| Access and audit logs | Never deleted | **Lawyer:** the period (at least the minimum the Rules require) |
| Scans of paper records | Kept; withdrawn pages kept | **Lawyer** |

## 8. Where the data lives

| Question | Current state | Status |
|---|---|---|
| Processing in India | Planned: Mumbai, with Hyderabad for recovery; region guardrails | **Planned** (Phase 7) |
| AI model calls | Planned: Amazon Bedrock in Mumbai with the India inference profile, through a gateway that strips identity details | **Planned** (Phase 9). **Lawyer:** confirm no transfer issue |

## 9. Other laws to check (lawyer)

- Medical record-keeping duties for doctors and clinical establishments (including any state rules
  in Maharashtra), and how long Ayurvedic practitioners must keep records.
- Telemedicine guidelines, if remote consultations are ever recorded.
- Information Technology Act 2000 and its rules on reasonable security practices, as they apply
  alongside the DPDP Act.
- CERT-In directions (2022) on incident reporting and log retention (believed 180 days of certain
  logs, kept in India).

## 10. Before real patient data: summary

1. **Lawyer decisions:** Data Fiduciary or Processor roles; consent notice wording in English and
   Marathi; legal ground for care records; minors' records and guardian checks; retention periods;
   erasure vs. record-keeping; breach duties.
2. **To build:** grievance contact and request log; a patient data summary (after advice); a
   nomination record.
3. **Contracts:** with each practice; with AWS; later with the AI provider; the data-sharing
   agreement for pooled data.
4. **Phase 7:** the AWS safeguards and a passed restore drill.
