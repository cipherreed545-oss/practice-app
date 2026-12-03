# Infrastructure (Terraform)

This folder describes the AWS setup as code. Nothing here has been applied yet: the AWS accounts do not exist. Until they do, the code is only checked (`make infra-check`, also run by GitHub on every pull request), which never contacts AWS.

Staging holds **dummy data only**. Everything is in Mumbai (`ap-south-1`).

## What is here

| Folder | What it is |
|---|---|
| `bootstrap/` | The private, encrypted, versioned S3 bucket where Terraform records what it has built (its "state"). Created once per account. |
| `modules/kms/` | Three encryption keys we control, rotated every year: one for the database, one for scans and backups, one for logs. |
| `modules/network/` | The private network (VPC) in two availability zones (two separate data centres): public subnets for the load balancer, private subnets for the API, isolated subnets for the database. |
| `modules/database/` | PostgreSQL 16 (RDS) in the isolated subnets: encrypted, refuses unencrypted connections, logs no statements or row values, daily backups with 7 days of point-in-time recovery, deletion protection. Passwords live only in Secrets Manager. |
| `modules/scan_bucket/` | The private, encrypted, versioned S3 bucket for scanned pages; HTTPS only and our key only. (Not named `scans/`: `.gitignore` keeps folders of that name out of Git so real scans can never be committed.) |
| `modules/signin/` | Amazon Cognito: who can sign in. Email addresses, no self sign-up, an authenticator app required for everyone, 15-minute sign-ins renewed for up to 12 hours, Cognito's own sign-in pages, and the exact permissions the API needs. |
| `modules/api/` | The API's hosting: its image registry, the containers that run it (ECS Fargate), an internal load balancer, and two narrow roles. Nothing has a public address; the database accepts the API only; scan images are for the API only. |
| `modules/web/` | The front door: CloudFront (India only, HTTPS, the web app's security headers), the web app's private bucket, the private connection to the API's load balancer, and the web firewall (in us-east-1, as AWS requires for CloudFront). |
| `modules/db_task/` | The one-off database task: its image registry and task definition. It sets up the database roles, runs the migrations and creates practices. It runs only when started, and can read only the three database passwords. |
| `modules/deploy/` | The deploy pipeline's access: GitHub signs in without stored keys, only from this repository's "staging" environment, and may only push images, start new versions, run the database task, upload the web app and clear CloudFront's cache. |
| `modules/backups/` | AWS Backup: the database and the scans bucket, daily (35 days) and monthly (a year), each copied to Hyderabad (ap-south-2) with its own key. Vault Lock is off in staging. |
| `modules/monitoring/` | Email alarms for the API, the database and failed backups, and a monthly budget. |
| `envs/staging/` | Staging: puts the modules together, tags everything, refuses any account but staging. |
| `envs/production/` | Production: its own account, real patient data, the company domain, resilient small, threat protection, locked backups. Released only by hand. |
| `modules/domain/` | Production only: the company domain's certificates (site, sign-in, API origin), checked through DNS. |

Phase 7 is now written for staging; production repeats it behind a manual approval (see PLAN.md).

## Production

Production is written but needs, first:
1. **The company's domain** in a Route 53 hosted zone in the production account (for example `records.<company>.in`). The site is at `<domain>`, sign-in at `auth.<domain>`, and invitations come from `no-reply@<domain>`.
2. **The production AWS account** (AWS_SETUP.md), with the region guardrail allowing Mumbai, Hyderabad, and us-east-1 for CloudFront's certificates and firewall only.
3. **The lawyer's advice on retention** before switching backups from Vault Lock "governance" to "compliance" (which can never be undone).

First time:
1. `infra/bootstrap` with `env = "prod"` and the production account id: the production state bucket.
2. `cd infra/envs/production`, `cp production.tfvars.example production.tfvars` (git-ignored), fill in, then `terraform init -backend-config="bucket=<state bucket>"`, `terraform plan -var-file=production.tfvars` (read it), `terraform apply -var-file=production.tfvars`.
   - Certificates are checked through DNS; the apply waits for them (minutes).
   - If it stops at the Cognito sign-in address because `<domain>` does not resolve yet, run apply again.
3. **Amazon SES** starts in a "sandbox" that only emails verified addresses: request production access for SES in the console (once; AWS replies within a day or so). Until then, invitations reach only verified addresses.
4. Set the GitHub settings: `scripts/github_deploy_settings.sh production` (prints `gh` commands).
5. First release (see "Releasing to production"); create the first admin in Cognito and run `create-practice`; then apply with `-var api_count=2`.

| Part | Production | Staging |
|---|---|---|
| Database | `db.t4g.small`, standby in a second data centre (Multi-AZ), 50 GB growing to 200, 35 days of backups, copies to Hyderabad | micro, one zone, 7 days |
| API | 2 containers (0.5 CPU, 1 GB), 2 to 4 with CPU | 0 or 1 |
| Network | NAT in each zone; private endpoints for Secrets Manager, ECR, logs, STS | NAT switch, no endpoints |
| Sign-in | Plus with threat protection, `auth.<domain>`, email from the company | Essentials, Cognito's address and email |
| HTTPS | everywhere, including CloudFront to the API (TLS 1.2+) | CloudFront's address; HTTP inside AWS to the API |
| Backups | Vault Lock governance (then compliance) | no lock |
| Logs | a year | 30 days |
| Budget alert | $400 a month | $100 |

Estimated production cost: about $330–380 a month (Mumbai; confirm in the AWS Pricing Calculator). The private endpoints are about $65 of it.

## Rules

- **Read the plan before every apply.** `terraform plan` shows exactly what will be created, changed or destroyed. Only a person runs `terraform apply`, never Claude Code.
- **Never commit settings files** (`*.tfvars`), state files or `.terraform/`. Git ignores them, and `make check` refuses them.
- **Terraform refuses the wrong account.** Each stack only works in the account id you give it.
- **Tags:** everything carries `project`, `env`, `owner`, `data` and `managed_by`, so costs show by project and environment.

## First time, once the staging account exists

You need: Terraform (`brew install hashicorp/tap/terraform`; the version is in `.terraform-version`), the AWS CLI, and an AWS sign-in through IAM Identity Center (`aws configure sso`, then `aws sso login`). See AWS_SETUP.md.

1. **Create the state bucket** (once):
   ```bash
   cd infra/bootstrap
   cp bootstrap.tfvars.example bootstrap.tfvars     # fill in the staging account id and your name
   terraform init
   terraform plan -var-file=bootstrap.tfvars        # read it
   terraform apply -var-file=bootstrap.tfvars       # creates the bucket and its key
   ```
   It prints `state_bucket`. Keep `bootstrap/terraform.tfstate` safe (a password manager or a private, encrypted place); it is not in Git.

2. **Build the staging baseline:**
   ```bash
   cd ../envs/staging
   cp staging.tfvars.example staging.tfvars          # fill in the account id and your name
   terraform init -backend-config="bucket=<state_bucket from step 1>"
   terraform plan -var-file=staging.tfvars           # read it
   terraform apply -var-file=staging.tfvars
   ```

## The database

- **Nobody can connect yet.** Port 5432 is open only to the security groups listed in `allowed_security_group_ids`, and the API's group arrives in step 7.5.
- **Passwords:** RDS creates and keeps the administrator password in Secrets Manager. The `migrator` and `practice_app` passwords are generated when you apply and written straight into Secrets Manager; Terraform never stores them. Creating those two roles in the database and running the migrations is a one-off task in step 7.6.
- **Stopping it when staging is idle:** `aws rds stop-db-instance --db-instance-identifier practice-staging` saves the hourly charge (storage is still charged). AWS starts it again by itself after 7 days.
- **Deletion protection is on.** To tear staging down, first set `deletion_protection = false` in the database module call, apply, then destroy. A final snapshot is kept.

## Alarms, backups and the restore drill (step 7.7)

- **Alarms** are emailed to `alert_emails` in `staging.tfvars`; each address must confirm AWS's first email. They cover API server errors, slow replies and unhealthy containers; database CPU, storage, memory and connections; any failed backup or copy job; and a monthly budget ($100 for staging, at 80% of actual and 100% of forecast spend). For the budget to see the project, activate the `project` tag as a cost allocation tag in Billing (once).
- **Backups:** AWS Backup takes the database and the scans bucket every day (kept 35 days) and on the 1st of each month (kept a year), and copies each to Hyderabad. The region guardrail (AWS_SETUP.md step 6) must allow ap-south-2 (it is the planned disaster recovery region).
- **The restore drill** (do it once staging runs, then every quarter in production): with the NAT on and the settings from `scripts/github_deploy_settings.sh` in your shell, plus `DB_INSTANCE=practice-staging DB_SECURITY_GROUP=<the database's security group> DB_SUBNET_GROUP=practice-staging DB_PARAMETER_GROUP=practice-staging-pg16 DB_TASK_IMAGE=<the latest db-task image>`, run `python3 scripts/restore_drill.py`. It restores a copy as of 15 minutes ago, checks it read-only, prints what to record, and deletes the copy. Keep the record with the security documents.

## Releasing to production

Production releases never run on their own (decision 2026-12-03; GitHub's Free plan cannot require an approver for a private repository). To release:

1. Check the commit is running well in staging.
2. On GitHub: Actions > **Deploy to production** > Run workflow. Give the **full commit id** and type **release to production**.
3. The workflow first checks, without touching AWS, that the commit is on `main`, passed CI and was released to staging successfully. Then it builds both images from that commit, **takes a database snapshot** (`practice-prod-release-<commit>-<time>`), runs the database task (`setup`, `migrate`, `check`), updates the API (waiting until it is healthy) and uploads the web app.

Release snapshots are kept until deleted by hand (the deploy role cannot delete them); review them now and then and remove ones older than 90 days. Settings come from repository variables prefixed `PROD_` (`scripts/github_deploy_settings.sh production`).

## Releasing to staging (step 7.6b)

After the checks pass on `main`, `.github/workflows/deploy-staging.yml` releases the commit to staging: it builds and pushes both images, runs the database task (`setup`, `migrate`, `check`), points the API at the new image and waits until the load balancer reports it healthy, then builds the web app with the Cognito settings, uploads it and clears CloudFront's copy of `index.html`. It can also be started by hand (Actions > Deploy to staging > Run workflow).

- **It does nothing until AWS exists.** After the first `terraform apply`, run `scripts/github_deploy_settings.sh`: it prints the `gh` commands that create the "staging" deploy environment and the repository variables (ids and names only; no keys or passwords). Read them, then run them.
- **No stored keys:** GitHub gives the job a short-lived token, and AWS accepts it only from this repository's "staging" environment. On GitHub you can add protection rules to that environment (for example, a required reviewer before each release).
- **Releases and Terraform:** each release registers a new version of the API and database tasks with only the image changed. Terraform no longer rolls the API service back; a setting changed in Terraform takes effect with the next release.
- **The health check is behind the load balancer,** not through the website: GitHub's machines are outside India, and CloudFront serves India only.

## The database task (step 7.6a)

The database starts empty. A one-off task (`scripts/aws_db_task.py`, image `db/Dockerfile`) prepares it from inside the private network. The deploy pipeline (step 7.6b) runs `setup` and `migrate` on every release; `create-practice` is run by a person, once per practice. To start it by hand (the NAT gateway must be on):

```bash
aws ecs run-task --cluster practice-staging --launch-type FARGATE \
  --task-definition practice-staging-db-task \
  --network-configuration "awsvpcConfiguration={subnets=[<private subnet ids>],securityGroups=[<db_task_security_group_id>],assignPublicIp=DISABLED}" \
  --overrides '{"containerOverrides":[{"name":"db-task","command":["migrate"]}]}'
```

| Command | Runs as | Does |
|---|---|---|
| `setup` | the RDS administrator | creates `migrator` and `practice_app` with the passwords in Secrets Manager, makes `migrator` own the database, runs `db/bootstrap.sql`, and checks neither role can bypass row-level security |
| `migrate` | `migrator` | applies the numbered migrations, registers the current form version |
| `create-practice NAME ADMIN_ID ADMIN_EMAIL ADMIN_NAME` | `migrator` | a new practice; `ADMIN_ID` is the first admin's Cognito account id ("sub"), created by hand in Cognito first |
| `check` | `practice_app` | signs in over TLS the way the API will |

Each command is safe to run again. The task's output goes to the CloudWatch log group `/practice-staging/db-task`; passwords are never printed.

**First time in staging:** apply with the NAT on, then run `setup`, `migrate`, create the first admin in Cognito (`aws cognito-idp admin-create-user --user-pool-id <id> --username <email>`), run `create-practice` with their "sub", run `check`, then apply with `-var api_count=1`.

## The front door (step 7.5b)

- **The staging address** is CloudFront's own, printed as `web_address` after apply (`https://<something>.cloudfront.net`). A proper address waits on the company domain.
- **India only:** visits from other countries get an error page (decision 2026-12-03). To allow more countries, change `allowed_countries` in `envs/staging/main.tf`.
- **Security headers (F8):** the same as `frontend/security-headers.ts`; a web app test fails if they ever differ.
- **Web firewall (F10):** AWS's rules for common attacks, known bad inputs and bad-reputation addresses, and a limit of 2,000 API requests per address per 5 minutes. It lives in `us-east-1` because AWS requires that for CloudFront; it holds no patient data, and the region guardrail (AWS_SETUP.md step 6) must allow it.
- **Until the company domain exists,** the hop from CloudFront to the API is HTTP inside AWS's private network. Production refuses to apply until it is HTTPS.

## The API (step 7.5a)

- **No public address anywhere.** The load balancer is internal; CloudFront will reach it through a private connection inside AWS (step 7.5b). The API containers accept the load balancer only, and the database accepts the API only.
- **Until the company has a domain,** that last hop from CloudFront to the internal load balancer is plain HTTP inside AWS's private network (the browser's connection is always HTTPS). Fine for staging with dummy data; production must have the domain and HTTPS there.
- **It starts with 0 containers.** Step 7.6 sets up the database (roles and migrations) first; then run with `-var api_count=1`. The NAT gateway must be on while the API runs (it pulls its image and reaches Cognito through it).
- **Pausing staging:** `terraform apply -var-file=staging.tfvars -var api_count=0 -var enable_nat=false`. The load balancer still costs about $18 a month while it exists.
- **The two roles:** the start-up role may pull this image, write its logs and read the `practice_app` password, nothing else. The API role may read and write scan images in the scans bucket, use the storage key for that, and do the seven Cognito actions.

## Sign-in (Cognito)

- **Sign-in pages:** `https://practice-staging.auth.ap-south-1.amazoncognito.com` (Cognito's own pages; a custom address waits on the company domain). Until step 7.5 gives the web app its AWS address, only a web app running on this computer can use them.
- **Everyone sets up an authenticator app** (for example Google Authenticator or Microsoft Authenticator) at their first sign-in, after choosing a new password. Text-message codes are not offered.
- **Emails:** in staging, Cognito sends invitations itself (about 50 a day). Production needs Amazon SES with the company's domain.
- **The very first admin** of a practice is created once by hand, because the app only lets an existing admin add people: create the person in the Cognito console (or `aws cognito-idp admin-create-user`), then give their account id ("sub") an admin membership with the practice set-up script (step 7.6). From then on, admins add everyone else in the app.
- **Before real data:** decide on Cognito's paid "threat protection" (blocks sign-ins with known leaked passwords or from unusual places). See `docs/security/review.md`.

## The NAT gateway switch

The API containers sit in private subnets. To reach AWS services such as Cognito they need a NAT gateway, which costs money every hour it exists (about $1.40 a day in Mumbai; check current prices). Staging keeps it **off** (`enable_nat = false`) and turns it on only while the app is running:

```bash
terraform apply -var-file=staging.tfvars -var enable_nat=true    # before using staging
terraform apply -var-file=staging.tfvars -var enable_nat=false   # when finished
```

## Estimated monthly cost (staging so far, estimates to confirm in the AWS Pricing Calculator)

| Item | Estimate |
|---|---|
| VPC, subnets, internet gateway, S3 gateway endpoint | free |
| State bucket and its key | about $1–2 |
| Three encryption keys | about $3 |
| Network flow logs (light traffic, 30 days) | about $1–3 |
| NAT gateway, only while switched on | about $1.40 a day, plus data |
| Database `db.t4g.micro`, one zone, 20 GB | about $18 (less while stopped) |
| Secrets Manager (3 passwords) | about $1.20 |
| Cognito, Essentials tier, a handful of people | about $0 (free for the first 10,000 monthly active users; confirm current pricing) |
| Scans bucket and database logs (dummy data) | about $1–2 |
| Internal load balancer | about $18 |
| API container (0.25 CPU, 0.5 GB), only while running | about $10 |
| Web firewall (1 web ACL, a few rule groups, light traffic) | about $10 |
| CloudFront and the web app bucket (dummy traffic) | about $1–3 |
| **Total with NAT off** | **about $60–75 a month** |

Interface endpoints (private access to Secrets Manager, ECR and logs) are off in staging; each would add about $8 per zone per month. Production turns them on.

## Checking the code

```bash
make infra-check    # format, validate and security checks; no AWS access
```

Checkov (the security checker) findings are either fixed or skipped in the code with a written reason (`#checkov:skip=...`).

## Taking staging down

`terraform destroy -var-file=staging.tfvars` in `envs/staging` removes everything staging built. The state bucket in `bootstrap/` is protected against deletion on purpose.
