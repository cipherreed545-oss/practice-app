# Backups and recovery

Status: **written for staging, not applied** (Phase 7.7, December 2026). Nothing exists until the
AWS staging account does. Phase 7's "Done when" includes a passed restore drill.

What is written (see `infra/README.md`):
- the database's own point-in-time recovery (7 days in staging; 35 days proposed for production);
- AWS Backup (`infra/modules/backups`): daily (35 days) and monthly (one year) backups of the database
  and the scans bucket, each copied to a vault in Hyderabad with its own key. Vault Lock is a setting:
  off in staging, "compliance" for production once the lawyer confirms retention;
- alarms by email (`infra/modules/monitoring`), including any backup or copy job that fails;
- the restore drill as a script: `scripts/restore_drill.py` (section 3 below), which restores to a new
  instance, runs the database task's read-only `drill` and `check` against it, prints what to record and
  deletes the copy.

Not yet written: S3 replication of scans to Hyderabad (AWS Backup copies cover it for now), Secrets
Manager replicas, ECR replication, the Cognito rebuild procedure, and the region-failure runbook.

## 1. Recovery targets (founder to confirm)

| Situation | How much data may be lost (RPO) | How long until working again (RTO) |
|---|---|---|
| A bad change or deletion inside the database | Up to 5 minutes | 4 hours |
| Loss of one data centre in Mumbai | None (Multi-AZ fail-over) | Minutes, automatic |
| Loss of the whole Mumbai region | Up to 24 hours | 2 working days |
| Ransomware or a compromised AWS account | Up to 24 hours (locked backups) | 2 working days |

These are proposals for a small number of clinics. Tighter targets cost more.

## 2. What is backed up, and how

| What | How | Kept for | Copy in Hyderabad (ap-south-2) |
|---|---|---|---|
| Database (RDS PostgreSQL) | Automated backups with point-in-time recovery; Multi-AZ | 35 days (the RDS maximum) | Cross-region automated backup replication |
| Database before every migration | Manual snapshot (DEPLOYMENT.md, production deploys) | 90 days | Copied |
| Database, long term | AWS Backup plan: daily and monthly, in a vault with **Vault Lock** (cannot be deleted early, even by an administrator) | Daily 35 days, monthly 1 year (to confirm with the lawyer) | Copied to a locked vault there |
| Scan images (S3) | Versioning on (deleted or overwritten files can be recovered); replication | All versions, with lifecycle rules after a period to be decided | Bucket replication to a Hyderabad bucket |
| Secrets (Secrets Manager) | Replicated secrets | Current | Replica |
| Infrastructure | Terraform code in Git; Terraform state in a versioned, encrypted bucket | Git history | State bucket replicated |
| Application code and images | GitHub; container images in ECR | Git history; recent images | ECR replication |

All backups are encrypted with KMS keys held in the same AWS organisation. The Hyderabad copies use
their own keys in that region.

### Sign-in accounts (Cognito)

Cognito does not back up user pools, and **an account restored by import gets a new id**. Our
database identifies people by that id. Therefore:

- keep each person's email in `users` (already the case), so accounts can be matched by email
  after a rebuild;
- document a "rebuild sign-in accounts" procedure in Phase 7: recreate the user pool from Terraform,
  import users by email, then update `users.id` to the new ids in one migration-style script, tested
  on staging first.

## 3. Restore drill (do it in staging first, then in production every quarter)

The drill restores a **copy**. The live database is never touched.

1. Note the time and the latest recovery point AWS reports.
2. Restore the database to a **new** instance, at a point in time 15 minutes ago, in a private
   subnet with no access from outside.
3. Connect as the migration role from the operations machine (never as the application role).
4. Check:
   - every migration is applied (`schema_migrations`);
   - row counts of the main tables are close to the live ones;
   - the latest `audit_log` entry is older than the chosen point by no more than 5 minutes.
5. Run the isolation tests against the copy, read-only, with dummy test users only (staging), or
   the catalog checks only (production: no test users exist there).
6. Restore one scan image from a previous version in S3 to a new key, and open it through a
   temporary API pointed at the copy (staging).
7. Record:
   - the time taken (compare with the RTO);
   - the data loss window (compare with the RPO);
   - any problem.

   Keep the record with the security documents.
8. Delete the restored copy. Never copy restored production data out of the production account, and
   never into staging, development or a Claude session (CLAUDE.md rule 18).

## 4. Region failure (summary; full runbook in Phase 7)

1. Declare the incident ([breach-response.md](breach-response.md) roles apply).
2. Restore the database in Hyderabad from the replicated backup; start the API there from the same
   Terraform with the Hyderabad settings.
3. Point the domain at the Hyderabad CloudFront origin.
4. Tell the practices what happened and how much data, if any, was lost.
5. When Mumbai returns, plan the move back as a normal change, with a fresh snapshot first.

## 5. Monitoring that backups work

- Alarm when an RDS backup or an AWS Backup job fails (DEPLOYMENT.md, monitoring).
- Alarm when S3 replication falls behind.
- AWS Config rules: backups on, versioning on, encryption on, public access blocked.
- A quarterly restore drill is the only real proof: an untested backup is a hope.
