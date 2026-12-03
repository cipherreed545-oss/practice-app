# Production: real patient data. Its own AWS account; Mumbai (ap-south-1), with backup copies in
# Hyderabad (ap-south-2) and CloudFront's certificates and firewall in us-east-1 (AWS's design).
# Needs the company's domain: HTTPS everywhere, including the hop from CloudFront to the API.
# Apply only after reading the plan (infra/README.md). Terraform refuses any account but var.account_id.
# Releases never run on their own: .github/workflows/deploy-production.yml is started by hand.

terraform {
  required_version = "~> 1.17.0"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.74" }
    random = { source = "hashicorp/random", version = "~> 3.9" }
  }
  # The bucket name is given at `terraform init` (see infra/README.md), never written here.
  backend "s3" {
    key          = "production/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}

locals {
  name = "practice-prod"
  tags = {
    project    = "practice-app"
    env        = "production"
    owner      = var.owner
    data       = "patient-data"
    managed_by = "terraform"
  }
}

provider "aws" {
  region              = "ap-south-1"
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = local.tags
  }
}

# CloudFront's certificates and web firewall must live in us-east-1 (AWS's design). They hold no
# patient data; the region guardrail (AWS_SETUP.md step 6) makes an exception for them.
provider "aws" {
  alias               = "us_east_1"
  region              = "us-east-1"
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = local.tags
  }
}

# Hyderabad (ap-south-2): the disaster recovery region, for backup copies only.
provider "aws" {
  alias               = "hyderabad"
  region              = "ap-south-2"
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = local.tags
  }
}

module "kms" {
  source = "../../modules/kms"
  name   = local.name
}

module "domain" {
  source = "../../modules/domain"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
  domain  = var.domain
  zone_id = var.zone_id
}

# Resilient small (decision 2026-12-03): NAT and private endpoints in both zones.
module "network" {
  source              = "../../modules/network"
  name                = local.name
  cidr                = "10.30.0.0/16"
  enable_nat          = true
  one_nat_per_az      = true
  interface_endpoints = ["secretsmanager", "ecr.api", "ecr.dkr", "logs", "sts"]
  logs_kms_key_arn    = module.kms.key_arns["logs"]
}

module "database" {
  source = "../../modules/database"
  providers = {
    aws           = aws
    aws.hyderabad = aws.hyderabad
  }
  name                           = local.name
  vpc_id                         = module.network.vpc_id
  isolated_subnet_ids            = module.network.isolated_subnet_ids
  database_kms_key_arn           = module.kms.key_arns["database"]
  logs_kms_key_arn               = module.kms.key_arns["logs"]
  instance_class                 = "db.t4g.small"
  allocated_storage_gb           = 50
  max_allocated_storage_gb       = 200
  multi_az                       = true
  backup_retention_days          = 35
  replicate_backups_to_hyderabad = true
  allowed_security_group_ids     = [module.api.security_group_id, module.db_task.security_group_id]
}

module "scans" {
  source                  = "../../modules/scan_bucket"
  env                     = "prod"
  storage_kms_key_arn     = module.kms.key_arns["storage"]
  object_access_role_arns = [module.api.role_arn]
}

module "signin" {
  source        = "../../modules/signin"
  name          = local.name
  domain_prefix = local.name
  # Decision 2026-12-03: threat protection on (Cognito Plus). The company's sign-in address and email.
  threat_protection             = true
  custom_domain                 = module.domain.auth_name
  custom_domain_certificate_arn = module.domain.auth_certificate_arn
  email_domain                  = var.domain
  zone_id                       = var.zone_id
  # The site only: no localhost in production.
  callback_urls = ["https://${var.domain}/signed-in"]
  logout_urls   = ["https://${var.domain}/"]
  # Cognito accepts auth.<domain> only once the site's own address (<domain>) resolves. On the very
  # first apply it may stop here; run apply again (infra/README.md, production).
}

module "api" {
  source                 = "../../modules/api"
  name                   = local.name
  app_env                = "production"
  vpc_id                 = module.network.vpc_id
  private_subnet_ids     = module.network.private_subnet_ids
  private_subnet_cidrs   = module.network.private_subnet_cidrs
  logs_kms_key_arn       = module.kms.key_arns["logs"]
  storage_kms_key_arn    = module.kms.key_arns["storage"]
  database_kms_key_arn   = module.kms.key_arns["database"]
  db_address             = module.database.address
  db_name                = module.database.db_name
  app_db_secret_arn      = module.database.role_secret_arns["practice_app"]
  scans_bucket           = module.scans.bucket
  scans_bucket_arn       = module.scans.arn
  cognito_user_pool_id   = module.signin.user_pool_id
  cognito_client_id      = module.signin.client_id
  cognito_policy_arn     = module.signin.api_policy_arn
  origin_certificate_arn = module.domain.origin_certificate_arn
  # Two containers in two data centres, up to four when busy. 0 before the first release has set
  # up the database (api_count), then 2.
  desired_count = var.api_count
  autoscaling   = var.api_count == 0 ? null : { min = 2, max = 4, cpu_target = 60 }
  cpu           = 512
  memory        = 1024
  image_tag     = var.api_image_tag
}

module "web" {
  source = "../../modules/web"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
  name                 = local.name
  env                  = "production"
  alb_arn              = module.api.alb_arn
  cognito_domain       = "auth.${var.domain}"
  allowed_countries    = ["IN"]
  api_origin_protocol  = "https-only"
  api_origin_domain    = module.domain.origin_name
  site_domain          = module.domain.site_name
  site_certificate_arn = module.domain.site_certificate_arn
  zone_id              = var.zone_id
}

module "db_task" {
  source               = "../../modules/db_task"
  name                 = local.name
  vpc_id               = module.network.vpc_id
  logs_kms_key_arn     = module.kms.key_arns["logs"]
  database_kms_key_arn = module.kms.key_arns["database"]
  db_address           = module.database.address
  db_name              = module.database.db_name
  admin_secret_arn     = module.database.admin_secret_arn
  migrator_secret_arn  = module.database.role_secret_arns["migrator"]
  app_secret_arn       = module.database.role_secret_arns["practice_app"]
  image_tag            = var.db_task_image_tag
}

module "deploy" {
  source                   = "../../modules/deploy"
  name                     = local.name
  github_environment       = "production"
  ecr_repository_arns      = [module.api.ecr_repository_arn, module.db_task.ecr_repository_arn]
  cluster_name             = module.api.cluster_name
  api_service_name         = module.api.service_name
  db_task_family           = module.db_task.task_definition_family
  db_task_log_group        = module.db_task.log_group_name
  passable_role_arns       = concat(module.api.task_role_arns, [module.db_task.startup_role_arn])
  web_bucket_arn           = module.web.web_bucket_arn
  distribution_arn         = module.web.distribution_arn
  snapshot_db_instance_arn = module.database.arn
}

module "backups" {
  source = "../../modules/backups"
  providers = {
    aws           = aws
    aws.hyderabad = aws.hyderabad
  }
  name                = local.name
  storage_kms_key_arn = module.kms.key_arns["storage"]
  database_arn        = module.database.arn
  scans_bucket_arn    = module.scans.arn
  # Governance until the lawyer confirms how long records must be kept; then "compliance", which
  # can never be undone.
  lock_mode = var.backup_lock_mode
}

module "monitoring" {
  source                  = "../../modules/monitoring"
  name                    = local.name
  alert_emails            = var.alert_emails
  alb_arn_suffix          = module.api.alb_arn_suffix
  target_group_arn_suffix = module.api.target_group_arn_suffix
  db_instance_id          = module.database.instance_id
  monthly_budget_usd      = 400
}
