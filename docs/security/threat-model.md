# Threat model

Status: November 2026, end of Phase 6. Covers the code in this repository and the AWS design in
DEPLOYMENT.md (not built yet).

## 1. What we protect

| Asset | Where it lives | Why it matters |
|---|---|---|
| Identity details: name, phone, address | `patient_identity` table | Identifies a person; linked to health records it is the most harmful data to leak |
| Clinical records: visits, complaints, prescriptions, original transcribed text | `visits` (form data in JSON) | Health information about identifiable people |
| Scanned pages | Private storage (S3), described in `scans` | Full paper records, including identity pages (page 1) |
| Consent records | `patient_consents` | Legal basis for using the data; must not be altered |
| Audit and access logs | `audit_log`, `access_log` | Evidence of who changed and who viewed what |
| Staff accounts and roles | Cognito, `users`, `memberships` | Control who can see everything above |
| Secrets: database passwords, storage keys, signing keys | AWS Secrets Manager (Phase 7); locally outside the project | Anyone holding them can bypass the app |
| Future AI datasets | `ml` account, only de-identified (Phase 9) | Must never contain identity data |

## 2. Who might cause harm

| Actor | What they might want | Likelihood |
|---|---|---|
| Staff of another practice | See or change patients of a practice that is not theirs | Medium: every practice is a separate customer |
| A curious or malicious member of staff | Look up a neighbour, a relative or a public figure | Medium: the most common real-world health data breach |
| A data entry operator | See names, phone numbers and addresses, which they are not meant to see | Medium |
| A former member of staff | Keep using their access after leaving | Medium |
| The next person at a shared clinic computer | Use a signed-in session left open | High in clinics |
| An outside attacker | Steal records for sale or ransom; take the service offline | Medium, rising once public |
| A compromised software package | Run code inside the API or the browser | Low to medium |
| A cloud configuration mistake by us | Leave a bucket, database or log open | Medium: the usual cause of large leaks |
| An AI provider or a person handling AI data | See identifiable data sent for AI use | Low (gateway and de-identification are planned, Phase 9) |

## 3. Where the trust boundaries are

```
Browser ── HTTPS ──> CloudFront + web firewall ──> load balancer ──> API (ECS) ──> PostgreSQL (RDS)
                                                                         ├──> Scan storage (S3)
                                                                         └──> Cognito (accounts)
Developer laptop ── Git ──> GitHub ── OIDC ──> AWS (deployments, Phase 7)
```

- The browser is never trusted. It holds only a short-lived access token, never database or storage
  credentials (CLAUDE.md rule 3).
- The API is trusted to say who is asking, and nothing more. The database itself decides what that
  person may see: row-level security is forced on every table, and the API connects as a role that
  cannot bypass it.
- Scan storage is reachable only by the API's own credentials; the browser never receives a link to
  it.

## 4. Threats and what stops them

"Where" shows the layer that enforces each protection. A protection in the database holds even if
the API has a bug.

| # | Threat | Protection | Where | Remaining risk |
|---|---|---|---|---|
| T1 | Practice A reads or changes practice B's data | Forced row-level security on every table, keyed by the signed-in person's active memberships; the API never chooses the practice from the request body; 404 for other practices' ids | Database, API | A bug in a future migration. Catalog tests fail if a table lacks forced RLS; every table has A-versus-B tests |
| T2 | Data entry reads identity details | Database policies on `patient_identity`; identity fields returned by two endpoints only; a test sweeps every endpoint as data entry | Database, API | Names typed into free text by mistake (T9) |
| T3 | Data entry or an admin verifies a visit | Trigger allows only practitioners; verifying needs the version read | Database | None known |
| T4 | Someone alters history (consent, verification, logs) | Add-only tables; no delete privilege anywhere for the app; who and when set by triggers | Database | The database owner role can change anything. Restricted to migrations; never used by the app |
| T5 | A former member keeps access | Removing a membership ends access on the next request, even with a valid token | Database | Their Cognito account stays until disabled (Phase 7 runbook step) |
| T6 | A shared computer left signed in | Automatic sign-out after 15 minutes without activity; token in session storage only (cleared when the tab closes) | Browser | The token stays valid server-side until it expires; Phase 7 must use short lifetimes and revoke tokens on sign-out |
| T7 | Stolen password | Multi-factor sign-in required for everyone; the API refuses to start unless Cognito enforces it | Cognito, API | Phishing of both factors; authenticator apps are preferred over SMS |
| T8 | Snooping by authorised staff | Every view recorded in the add-only access log; admins see "who has viewed this patient" | Database, API | Detection, not prevention: someone must look at the log |
| T9 | Names in free text (notes, original transcription) | Reminders beside the boxes ("write [name]"); practitioner verification; rule 12 | People | Real: the software cannot reliably detect names. De-identification before any AI use (Phase 9) |
| T10 | Malicious file upload | Content checked to be a real single-page image; re-saved without metadata; code-only storage names; at most two decoded at a time | API | A flaw in the image library itself; keep it updated (package audit) |
| T11 | Scraping or overload by a signed-in account | Per-person limit of 600 requests a minute | API | Limits are per API process; the web firewall adds per-address limits (Phase 7) |
| T12 | Injection (SQL, script) | Parameterised SQL everywhere; strict request schemas refuse unknown fields; strict response schemas; content security policy with no inline code | API, browser | None known |
| T13 | Cross-site attacks on the browser | Token sent as a header, not a cookie (no cross-site request forgery); framing refused; no referrer sent | Browser, API | A script injected into the page could read the token; the content security policy is the main defence |
| T14 | Secrets leak through Git or logs | Secret scan in `make check`; `.env` ignored; logs hold method and path only, never bodies or database error details | Repository, API | Developers' own machines |
| T15 | A compromised package | Lock file; package audit in `make check`; few runtime dependencies | Build | Audit finds only known problems |
| T16 | Cloud misconfiguration | Planned: infrastructure only through Terraform, private subnets, encryption, public access blocked, region guardrails, AWS Config and Security Hub (Phase 7) | AWS | Not built yet: the biggest open area |
| T17 | Data loss (deletion, ransomware, region outage) | Planned: point-in-time recovery, copies in Hyderabad, versioned and locked backups, restore drills ([backups-and-recovery.md](backups-and-recovery.md)) | AWS | Not built yet |
| T18 | Identity data reaching an AI model | Rules 13 to 15; eligibility views; planned gateway and de-identification (Phase 9) | Database, gateway | Not built yet |

## 5. What this model does not cover yet

- The AWS infrastructure itself, which does not exist yet. Revisit this model when Phase 7 is built.
- The AI gateway and training pipeline (Phase 9).
- Physical security of clinic computers and paper files, and staff training. These are practice
  processes; the founder should give each practice a one-page guide.
