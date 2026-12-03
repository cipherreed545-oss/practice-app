# Staging: dummy data only. Mumbai (ap-south-1) only.
# Apply only after reading the plan (infra/README.md). Terraform refuses any account but var.account_id.

terraform {
  required_version = "~> 1.17.0"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.74" }
    random = { source = "hashicorp/random", version = "~> 3.9" }
  }
  # The bucket name is given at `terraform init` (see infra/README.md), never written here.
  backend "s3" {
    key          = "staging/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region              = "ap-south-1"
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = {
      project    = "practice-app"
      env        = "staging"
      owner      = var.owner
      data       = "dummy-only"
      managed_by = "terraform"
    }
  }
}

# CloudFront's web firewall must live in us-east-1 (AWS's design). It holds no patient data;
# AWS_SETUP.md's region guardrail makes an exception for it.
provider "aws" {
  alias               = "us_east_1"
  region              = "us-east-1"
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = {
      project    = "practice-app"
      env        = "staging"
      owner      = var.owner
      data       = "dummy-only"
      managed_by = "terraform"
    }
  }
}

# Hyderabad (ap-south-2): the disaster recovery region, for backup copies only.
provider "aws" {
  alias               = "hyderabad"
  region              = "ap-south-2"
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = {
      project    = "practice-app"
      env        = "staging"
      owner      = var.owner
      data       = "dummy-only"
      managed_by = "terraform"
    }
  }
}

locals {
  name = "practice-staging"
  # Known in advance (prefix and region), so the web app's security headers and Cognito's return
  # addresses can refer to each other without a loop.
  cognito_domain = "practice-staging.auth.ap-south-1.amazoncognito.com"
}

module "kms" {
  source = "../../modules/kms"
  name   = local.name
}

module "network" {
  source           = "../../modules/network"
  name             = local.name
  enable_nat       = var.enable_nat
  logs_kms_key_arn = module.kms.key_arns["logs"]
  # Dummy data only: keep network logs for 30 days instead of the one-year production default.
  flow_log_retention_days = 30
  # Interface endpoints are left off in staging to save money; production turns them on.
}

module "database" {
  source = "../../modules/database"
  providers = {
    aws           = aws
    aws.hyderabad = aws.hyderabad
  }
  name                 = local.name
  vpc_id               = module.network.vpc_id
  isolated_subnet_ids  = module.network.isolated_subnet_ids
  database_kms_key_arn = module.kms.key_arns["database"]
  logs_kms_key_arn     = module.kms.key_arns["logs"]
  # Dummy data only: the smallest size, one zone, logs kept 30 days. Only the API and the one-off
  # database task may connect.
  log_retention_days         = 30
  allowed_security_group_ids = [module.api.security_group_id, module.db_task.security_group_id]
}

module "scans" {
  source              = "../../modules/scan_bucket"
  env                 = "staging"
  storage_kms_key_arn = module.kms.key_arns["storage"]
  # Scan images: the API (and administrators) only.
  object_access_role_arns = [module.api.role_arn]
}

module "signin" {
  source        = "../../modules/signin"
  name          = local.name
  domain_prefix = "practice-staging"
  # The web app on CloudFront, and (staging only) a web app running on this computer for testing.
  callback_urls = ["https://${module.web.domain_name}/signed-in", "http://localhost:5173/signed-in"]
  logout_urls   = ["https://${module.web.domain_name}/", "http://localhost:5173/"]
}

module "api" {
  source               = "../../modules/api"
  name                 = local.name
  app_env              = "staging"
  vpc_id               = module.network.vpc_id
  private_subnet_ids   = module.network.private_subnet_ids
  private_subnet_cidrs = module.network.private_subnet_cidrs
  logs_kms_key_arn     = module.kms.key_arns["logs"]
  storage_kms_key_arn  = module.kms.key_arns["storage"]
  database_kms_key_arn = module.kms.key_arns["database"]
  db_address           = module.database.address
  db_name              = module.database.db_name
  app_db_secret_arn    = module.database.role_secret_arns["practice_app"]
  scans_bucket         = module.scans.bucket
  scans_bucket_arn     = module.scans.arn
  cognito_user_pool_id = module.signin.user_pool_id
  cognito_client_id    = module.signin.client_id
  cognito_policy_arn   = module.signin.api_policy_arn
  # 0 until step 7.6 has set up the database; then 1. Set to 0 again to pause staging.
  desired_count      = var.api_count
  image_tag          = var.api_image_tag
  log_retention_days = 30
}

module "web" {
  source = "../../modules/web"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
  name           = local.name
  env            = "staging"
  alb_arn        = module.api.alb_arn
  cognito_domain = local.cognito_domain
  # Decision 2026-12-03: India only. Until the company domain exists, the hop to the internal load
  # balancer is HTTP inside AWS (staging only; production refuses it).
  allowed_countries   = ["IN"]
  api_origin_protocol = "http-only"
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
  log_retention_days   = 30
}

module "deploy" {
  source              = "../../modules/deploy"
  name                = local.name
  github_environment  = "staging"
  ecr_repository_arns = [module.api.ecr_repository_arn, module.db_task.ecr_repository_arn]
  cluster_name        = module.api.cluster_name
  api_service_name    = module.api.service_name
  db_task_family      = module.db_task.task_definition_family
  db_task_log_group   = module.db_task.log_group_name
  passable_role_arns  = concat(module.api.task_role_arns, [module.db_task.startup_role_arn])
  web_bucket_arn      = module.web.web_bucket_arn
  distribution_arn    = module.web.distribution_arn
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
  # Dummy data: no Vault Lock (a compliance lock can never be removed). Production: compliance,
  # once the lawyer has confirmed how long records must be kept.
  lock_mode = "none"
}

module "monitoring" {
  source                  = "../../modules/monitoring"
  name                    = local.name
  alert_emails            = var.alert_emails
  alb_arn_suffix          = module.api.alb_arn_suffix
  target_group_arn_suffix = module.api.target_group_arn_suffix
  db_instance_id          = module.database.instance_id
  monthly_budget_usd      = 100
}
