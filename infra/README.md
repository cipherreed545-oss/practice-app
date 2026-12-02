# Infrastructure (Terraform)

This folder describes the AWS setup as code. Nothing here has been applied yet: the AWS accounts do not exist. Until they do, the code is only checked (`make infra-check`, also run by GitHub on every pull request), which never contacts AWS.

Staging holds **dummy data only**. Everything is in Mumbai (`ap-south-1`).

## What is here

| Folder | What it is |
|---|---|
| `bootstrap/` | The private, encrypted, versioned S3 bucket where Terraform records what it has built (its "state"). Created once per account. |
| `modules/kms/` | Three encryption keys we control, rotated every year: one for the database, one for scans and backups, one for logs. |
| `modules/network/` | The private network (VPC) in two availability zones (two separate data centres): public subnets for the load balancer, private subnets for the API, isolated subnets for the database. |
| `envs/staging/` | Staging: puts the modules together, tags everything, refuses any account but staging. |

Later steps add the database, sign-in (Cognito), the API containers, the web app and the deploy pipeline (see PLAN.md, Phase 7).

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

## The NAT gateway switch

The API containers sit in private subnets. To reach AWS services such as Cognito they need a NAT gateway, which costs money every hour it exists (about $1.40 a day in Mumbai; check current prices). Staging keeps it **off** (`enable_nat = false`) and turns it on only while the app is running:

```bash
terraform apply -var-file=staging.tfvars -var enable_nat=true    # before using staging
terraform apply -var-file=staging.tfvars -var enable_nat=false   # when finished
```

## Estimated monthly cost (staging baseline, estimates to confirm in the AWS Pricing Calculator)

| Item | Estimate |
|---|---|
| VPC, subnets, internet gateway, S3 gateway endpoint | free |
| State bucket and its key | about $1–2 |
| Three encryption keys | about $3 |
| Network flow logs (light traffic, 30 days) | about $1–3 |
| NAT gateway, only while switched on | about $1.40 a day, plus data |
| **Total with NAT off** | **about $5–8 a month** |

Interface endpoints (private access to Secrets Manager, ECR and logs) are off in staging; each would add about $8 per zone per month. Production turns them on.

## Checking the code

```bash
make infra-check    # format, validate and security checks; no AWS access
```

Checkov (the security checker) findings are either fixed or skipped in the code with a written reason (`#checkov:skip=...`).

## Taking staging down

`terraform destroy -var-file=staging.tfvars` in `envs/staging` removes everything staging built. The state bucket in `bootstrap/` is protected against deletion on purpose.
