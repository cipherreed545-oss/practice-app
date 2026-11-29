# AWS setup for beginners: step by step

AWS screens and service names change over time. Treat the console steps as a guide and check AWS documentation when something looks different. I could not test any of this in your account.

## Before you start (decide these first)
- **Who owns the account.** Use the company or legal entity that will own the product, not a personal identity. Moving it later is painful.
- **A domain name** you control (for example yourproduct.in) and a way to create several email addresses on it (aws-root@, aws-staging@, aws-prod@, aws-security@).
- **A payment card** and, if you are a registered business, your GST details.
- **An authenticator app or a passkey device** for multi-factor login.

## Week 1: account foundation (no application work yet)
1. **Create the first AWS account** with aws-root@yourdomain. Use a long unique password stored in a password manager. This becomes the management account. Keep it empty of applications.
2. **Turn on MFA for the root user immediately.** Add a second MFA device if possible. After this, almost never sign in as root. Write down the recovery steps and keep them offline.
3. **Set budgets before anything else.** In Billing, create a monthly budget with email alerts at small amounts, plus Cost Anomaly Detection. A forgotten NAT gateway or database can cost real money.
4. **Enable AWS Organizations** from this account. Create member accounts: `staging`, `security-logs`, and later `prod` and `ml`. Each needs its own email address (aws-staging@, and so on).
5. **Enable IAM Identity Center.** Create your own user with MFA and give it an administrator permission set on the staging account. From now on sign in through the Identity Center portal. Do not create IAM users with long-lived access keys.
6. **Add a region guardrail** (a service control policy) that blocks activity outside Mumbai (ap-south-1) and Hyderabad (ap-south-2). It must still allow global services. Known gotcha: CloudFront certificates and the web firewall that sits on CloudFront live in us-east-1, so the policy needs an exception for those, and they must never hold patient data. Ask Claude Code to draft the policy and have an experienced person review it before you attach it.
7. **Turn on logging and threat detection:** an organization CloudTrail that writes to the `security-logs` account, plus GuardDuty, AWS Config and Security Hub. Start with staging if cost is a concern.
8. **Check Bedrock** in the Mumbai region of the staging account: find the Claude models offered there and note the exact model ids and the India inference profile. Test with dummy text only.

Done when: root has MFA, budgets alert you, you sign in through Identity Center, and the staging account exists with logging on.

## Week 2: learn the tools on staging, using dummy data
1. Install: AWS CLI v2, Terraform, Docker, Node.js, Git. Run `aws configure sso` and sign in to staging.
2. Make a Terraform state bucket (encrypted, versioned, with locking) by hand once. Everything after that goes through Terraform.
3. Build in this order, one small piece at a time, reviewing every plan before you apply:
   1. Network: VPC with public, private and isolated subnets, VPC endpoints.
   2. Database: RDS PostgreSQL, single zone and small in staging, private only, encrypted.
   3. Login: Cognito user pool with MFA.
   4. Storage: private S3 buckets with encryption and versioning.
   5. App hosting: ECR, ECS Fargate service, load balancer.
   6. Front: S3 and CloudFront, then the web firewall.
4. Tag every resource (`env`, `project`, `owner`) so costs are visible.
5. Destroy what you are not using (`terraform destroy`). Staging does not need to run overnight.
6. Learn the basics alongside: IAM, VPC and security groups, KMS, and the shared responsibility model. AWS offers free introductory training on its Skill Builder site.

## Working safely with Claude Code on AWS
- Give Claude Code only a **limited staging role**, never administrator access and never anything in production.
- **You run `terraform apply`**, after reading the plan. Claude Code can write and explain the Terraform and run `plan`.
- Never paste access keys or secrets into a chat or into the repository.
- No real patient data in staging, in logs, or in any Claude session.

## Get an experienced pair of eyes
Hire a freelance or consulting AWS engineer for two short reviews: once after Week 1 (account structure, guardrails, logging) and once before any real patient data goes in (network, database access, backups, IAM, penetration test). This is a few days of work and worth it, since mistakes here affect patient data.

## Cost cautions
Some services charge while idle: NAT gateways, load balancers, Multi-AZ databases, and VPC endpoints. Use the AWS Pricing Calculator to estimate staging and production before you build, and keep the budget alerts on. Free-tier terms for new accounts change, so check what applies to yours.

## First Claude Code prompt (Phase 7, staging only)
"Read DEPLOYMENT.md and AWS_SETUP.md. Plan the Terraform baseline for the staging account only: remote state, VPC with subnets and endpoints, KMS keys, and tagging. Do not apply anything. Explain each resource in plain words, estimate monthly cost, and wait for my approval."
