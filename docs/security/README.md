# Security and compliance documents

Written in Phase 6 (November 2026) for the founder, the independent security reviewer and the lawyer.
Everything described here runs on a developer's computer with dummy data; nothing is deployed yet.

| Document | For | What it covers |
|---|---|---|
| [threat-model.md](threat-model.md) | Security reviewer, founder | What we protect, from whom, and what protects each part |
| [review.md](review.md) | Security reviewer | Findings of the Phase 6 review, with severity and outcome |
| [backups-and-recovery.md](backups-and-recovery.md) | Whoever runs AWS | Backups, recovery targets and the restore drill |
| [breach-response.md](breach-response.md) | Founder, lawyer, on-call person | What to do in the first hour and day of a suspected breach |
| [dpdp-checklist.md](dpdp-checklist.md) | Lawyer, founder | DPDP Act and Rules: what is done, what is missing, what a lawyer must decide |

## Important limits

- **The Phase 6 review was done by Claude (Opus 5.5), the same tool that wrote the code.** It is a
  structured self-review backed by automated tests, not an independent assessment. An experienced
  person must review the system and run a penetration test before any real patient data is entered
  (DEPLOYMENT.md, step 9).
- **Statements about Indian law are the author's understanding, not legal advice.** Each one that
  matters is marked **lawyer to confirm**.
- AWS-side protections (encryption at rest, network rules, backups, multi-factor sign-in settings,
  the web firewall) are described here but built in Phase 7. Until then they are plans, not facts.
