# Deployment on AWS (Mumbai)

## Principles
- Everything with patient data stays in India: primary region ap-south-1 (Mumbai), backups and disaster recovery in ap-south-2 (Hyderabad). Restrict accounts to these regions with an organization policy.
- Separate AWS accounts: `prod`, `staging`, `ml`, `security-logs`, plus the management account. Staging holds dummy data only. The `ml` account receives only de-identified datasets.
- Everything is infrastructure as code (Terraform, or CDK if your developer prefers TypeScript). No console-only changes.

## Architecture (prod)
| Layer | Service |
|---|---|
| Edge | Route 53, CloudFront, AWS WAF, ACM certificates |
| Frontend | Static build in a private S3 bucket, served only via CloudFront |
| Login | Amazon Cognito user pool with MFA (required for practitioners and admins) |
| API | Containerised service on ECS Fargate behind an application load balancer, private subnets, autoscaling |
| Database | RDS for PostgreSQL, Multi-AZ, KMS encryption, automated backups with point-in-time recovery, private subnets only |
| Scans | Private S3 bucket, KMS encryption, versioning, per-practice prefix, short-lived presigned URLs |
| Secrets | Secrets Manager and Parameter Store |
| AI gateway | Separate private ECS service. Calls Amazon Bedrock in Mumbai through a VPC endpoint with the India inference profile. Enforces practice AI settings and consent, strips identifiers, logs runs |
| Network | VPC with public, private and isolated subnets; VPC endpoints for S3, Bedrock, Secrets Manager, ECR and logs |
| ML (separate account) | De-identified data bucket, training jobs (SageMaker or GPU instances), model registry, serving endpoint reached only through the AI gateway |

## Database access with row-level security (important change from the Supabase starter)
- Replace `auth.uid()` with a function that reads a per-request setting. The API sets `set_config('app.user_id', <Cognito sub>, true)` inside each transaction (use `SET LOCAL` semantics, safe with connection pooling).
- The API connects as a non-owner database role. Use `FORCE ROW LEVEL SECURITY` on every table, so no code path bypasses the rules.
- Keep the isolation tests: practice A can never read or write practice B's rows, for every table and for S3 prefixes.
- Keep the migration role separate from the application role.

## Hosting steps
The Terraform is in [`infra/`](infra/README.md) (staging baseline written; nothing applied yet).

1. Legal first: data-sharing agreement among practices, consent notices, lawyer review.
2. Create the AWS organization, accounts, root MFA, IAM Identity Center, budgets and alerts, region restriction.
3. Register the domain, issue certificates.
4. Terraform baseline: VPC, subnets, endpoints, KMS keys, log archive, CloudTrail in all accounts.
5. Database, Cognito, S3 buckets, ECR, ECS services, load balancer, CloudFront, WAF.
6. GitHub Actions to AWS with OIDC (no long-lived access keys).
7. Monitoring and alarms (below). Backup and restore drill.
8. Enable the Bedrock models in the Mumbai region and confirm the exact model ids you can use.
9. Security review and penetration test before any real data.
10. Pilot with one practice.

## CI/CD (GitHub Actions)
Pull request checks: lint, type check, unit tests, isolation tests against a temporary Postgres, check that the generated JSON Schema and form are up to date, code scanning, dependency audit, secret scanning, container image scan, Terraform validate and policy checks.
On merge to main: build image, push to ECR, run database migrations on staging, deploy to staging, run smoke and end-to-end tests with dummy data.
Production (written in `.github/workflows/deploy-production.yml`): started by hand only (GitHub Free cannot require an approver in a private repository), the commit must already be running in staging, snapshot the database, run migrations (backward-compatible: add first, remove later), rolling deploy with automatic rollback, health checks.
Frontend: build, sync to S3, invalidate CloudFront.
ML pipelines run separately in the `ml` account with a manual approval before any model is promoted.

## Monitoring and alerts
- Availability: Route 53 health checks and CloudWatch Synthetics sign-in canary.
- API: 5xx rate, p95 latency, task restarts.
- Database: CPU, connections, free storage, replication or failover events, slow queries (Performance Insights), backup failures.
- Security: CloudTrail, GuardDuty, Security Hub, AWS Config, failed-login spikes, WAF blocks, unusual download volume of scans.
- AI: Bedrock errors and throttling, latency, token usage and cost per practice, share of suggestions accepted or rejected.
- Cost: AWS Budgets and Cost Anomaly Detection.
- Alerts go to email and SMS through SNS, with a named on-call person and a written runbook. Never write patient data to logs.
- App-level audit log of record views, as well as changes.
