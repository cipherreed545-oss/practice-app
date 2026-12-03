# Phase 6 security review

Date: 30 November 2026. Reviewer: Claude (Opus 5.5) in Claude Code. Code: the `docs/security` branch
(all of Phases 1 to 6).

## Read this first

This is a **self-review by the tool that wrote the code**. It was done carefully and is backed by
automated tests, but it cannot replace an independent review. Before real patient data:

1. An experienced person reviews the code and the AWS setup.
2. A penetration test of the deployed staging system (DEPLOYMENT.md, step 9).

## Scope and method

- **Read:** every migration (001 to 008) and access rule; every API route; sign-in and token
  checks; storage; image handling; logging; the web app's handling of tokens, identity details and
  images; the build and test scripts.
- **Checked by tests:** 167 database tests, 168 API tests, 74 web app tests and 4 browser tests,
  all passing. The ones that matter most for security:
  - every table has forced row-level security (`tests/test_catalog.py`);
  - practice A cannot read or write practice B, for every table and every endpoint, through B's
    address and its own (every test file);
  - data entry never receives an identity field from any endpoint (`api/test/identity.test.ts`);
  - a production web build contains no development sign-in, no dummy users, and nothing the content
    security policy would block (`frontend/test/build.test.ts`);
  - local storage refuses requests without the API's keys (`api/test/scans.test.ts`).
- **Not done:** penetration testing, load testing, review of AWS (not built), review of third-party
  packages beyond the vulnerability audit.

## Summary

| Severity | Found | Fixed in Phase 6 | Accepted (with reason) | Open: Phase 7 or later |
|---|---|---|---|---|
| High | 6 | 2 | 0 | 4 |
| Medium | 12 | 6 | 2 | 4 |
| Low | 6 | 0 | 4 | 2 |

**High** would expose patient data or let the rules be broken. **Medium** weakens a protection or
leaves a gap that needs another mistake to cause harm. **Low** is a hardening improvement.

## Findings

| ID | Severity | Area | Finding | Outcome |
|---|---|---|---|---|
| F1 | High | Logging | Nobody's viewing of records was logged: identity details, name searches, scan images, visits | **Fixed** (migration 007 and API). Add-only access log, written in the same transaction as each read; search words never stored |
| F2 | High | Sign-in | Multi-factor sign-in cannot be checked per request: Cognito access tokens do not say whether a second factor was used | **Mitigated.** In Cognito mode the API refuses to start unless the user pool requires MFA (`assertMfaRequired`). **Written** (Phase 7.4, `infra/modules/signin`): MFA "ON" for everyone, authenticator apps only (no SMS); applied when the staging account exists. **Before real data:** decide on Cognito threat protection (leaked-password and unusual sign-in checks; paid tier) |
| F3 | High | Privacy | Free-text boxes (notes, complaints, original transcription) can contain patients' names typed by mistake; the software cannot detect them | **Partly mitigated** by reminders beside the boxes, practitioner verification, and (since December 2026) a warning to practitioners and admins when text contains the patient's recorded name or phone number: the places are marked and Verify asks first. Data entry is never told, so the warning cannot be used to guess names. It cannot find names in another script or relatives' names. **Open, Phase 9:** de-identification before any AI use |
| F4 | High | Operations | No backups, point-in-time recovery or restore drill exist yet | **Written** (Phase 7.7): AWS Backup daily and monthly with copies in Hyderabad, backup-failure alarms, and the restore drill script; see [backups-and-recovery.md](backups-and-recovery.md). **Open:** apply in staging and pass the drill |
| F5 | High | Assurance | No independent review or penetration test | **Open, before real data** |
| F6 | High | Logging | Changes to identity details and the medicine list were not in the audit log (`audit()` reads `new.id`, which those tables lack) | **Fixed** (migration 008, `audit_keyed()`) |
| F7 | Medium | Caching | Only scan images were marked "never cache"; other replies with patient data could be stored by the browser on a shared computer | **Fixed.** Every API reply: `Cache-Control: no-store, private` |
| F8 | Medium | Headers | No protective headers on the API; no content security policy for the web app | **Fixed** for the API. Web policy defined in `frontend/security-headers.ts` and tested. CloudFront sending it is **written** (Phase 7.5b, `infra/modules/web`); a test keeps the two identical. Applied when the staging account exists |
| F9 | Medium | Sessions | A signed-in tab stayed signed in until the token expired | **Fixed:** sign-out after 15 minutes without activity. Lifetimes **written** (Phase 7.4): access and ID tokens 15 minutes, refresh tokens 12 hours, revocation on. the web app (Phase 7.4b) revokes the refresh token and passes through Cognito's sign-out page on every sign-out, including the idle one; tested against a stand-in |
| F10 | Medium | Abuse | No limit on requests per person | **Fixed:** 600 a minute per person per API process. Per-address limit (2,000 API requests per 5 minutes) and AWS's managed rules in the web firewall **written** (Phase 7.5b). Applied when the staging account exists |
| F11 | Medium | Supply chain | No automatic check for known-vulnerable packages or committed secrets | **Fixed:** `make check` runs `npm audit` and `scripts/scan_secrets.py`, and GitHub Actions (`.github/workflows/ci.yml`) runs `make check`, `make test` and `make e2e` on every pull request and merge to `main` |
| F12 | Medium | Uploads | Decoding a very large photo can take about 300 MB; many uploads at once could exhaust memory | **Fixed:** at most two images processed at a time per API process |
| F13 | Medium | Browser | The access token in session storage can be read by any script running in the page | **Accepted** for now. The content security policy forbids scripts from anywhere but this site and forbids inline scripts. A later option is a server-side session with an `HttpOnly` cookie |
| F14 | Medium | Database | The API's database connection does not require TLS (encryption in transit) | **Code done** (December 2026): in staging and production the API refuses to start without `APP_DB_CA_FILE`, and connects with TLS checking the certificate and server name (the image carries AWS's RDS certificates); a test proves it refuses a server without TLS. Database side **written** (Phase 7.3): `rds.force_ssl = 1` and TLS 1.2 or newer in `infra/modules/database`; applied when the staging account exists |
| F15 | Medium | Storage | Scan uploads rely on the bucket's default encryption; nothing in code requires it | **Written** (Phase 7.3, `infra/modules/scan_bucket`): KMS encryption with our key, versioning, public access blocked, owner-enforced, policy denying non-HTTPS, TLS below 1.2 and any other encryption; tested in `tests/test_infra.py`. Images for the API's role only (and the administrator sign-in role) **written** in Phase 7.5a. Applied when the staging account exists |
| F16 | Medium | Database | Five owner-only policies (migrations 004, 006, 007) allowed "any role except `practice_app`", so a future role given grants (for example for AI datasets) would have passed them | **Fixed** (migration 009): they now allow only the table owner, whose name is read when the migration runs. `tests/test_owner_policies.py` proves a new role with grants sees and writes nothing; a catalog test stops the old pattern returning |
| F17 | Medium | Accounts | Removing a person ends access in the app, but their Cognito account stays active | **Code done** (December 2026, migration 010): when the person has no active practice left, removing them turns off their sign-in account and signs it out everywhere (which also ends refresh tokens); someone still working at another practice keeps it, and the database answers only yes or no about that. Re-inviting turns it back on. Tested with a stand-in. **Open, Phase 7.4:** check against real Cognito and give the API's role the needed permissions |
| F18 | Medium | Records | The audit and access logs grow forever; no retention period is set | **Accepted** until the lawyer advises (decision 2026-11-30). See [dpdp-checklist.md](dpdp-checklist.md) |
| F19 | Low | Development | The development sign-in exists in the code | **Fixed in code** (December 2026): the container image sets `NODE_ENV=production`, and such a process refuses to run unless APP_ENV is staging or production, so it can never offer the development sign-in; checked on every pull request against the built image |
| F20 | Low | Abuse | Limits are counted per API process, so the real limit grows with the number of processes | **Accepted:** the web firewall gives a shared limit |
| F21 | Low | Hosting | The API does not yet trust the load balancer's forwarded headers, so it cannot see real client addresses or HTTPS | **Code done** (December 2026): `TRUSTED_PROXIES` (the load balancer subnets, private ranges only) is required in staging and production; forwarded headers from anywhere else are ignored (tested). **Open, Phase 7.5:** pass the subnets to the service |
| F22 | Low | Logs | Anyone in a practice can add access-log rows in their own name (for example to make noise) | **Accepted:** limited by the request limit, and always attributed to them |
| F23 | Low | Admin data | Admins see every practice member's email and the whole practice access log | **Accepted** by design: admins manage people and oversight |
| F24 | Low | Tests | A browser test failed once in five runs during the review and could not be reproduced | **Open:** CI now keeps the Playwright traces for 7 days whenever a run fails (download `e2e-traces` from the run's page); investigate if it recurs |

## What is working well

- Isolation is enforced by the database itself, forced even for the table owner, and tested both
  ways for every table and endpoint.
- Every rule that matters is in the database:
  - no deletion anywhere;
  - consent and logs only ever added to;
  - who did it and when, always set by the database;
  - verification only by practitioners, on exactly the content checked;
  - a removed person sees nothing.
- The browser never holds database or storage credentials. Scan images never leave through direct
  links.
- Requests and responses are strictly checked; unknown fields are refused rather than ignored.
- Logs contain no request bodies, tokens or database error details.

## Before real patient data (summary of open items)

1. Phase 7 items above, written and waiting to be applied: F2, F8, F9, F10, F14, F15 (apply), F17 (live Cognito check), F21 (service setting); and F4 (backups, with a passed
   restore drill).
2. Independent review and penetration test (F5).
3. The lawyer's decisions in [dpdp-checklist.md](dpdp-checklist.md), including the consent notice
   wording.
