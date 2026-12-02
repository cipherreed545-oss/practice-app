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

locals {
  name = "practice-staging"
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
  source               = "../../modules/database"
  name                 = local.name
  vpc_id               = module.network.vpc_id
  isolated_subnet_ids  = module.network.isolated_subnet_ids
  database_kms_key_arn = module.kms.key_arns["database"]
  logs_kms_key_arn     = module.kms.key_arns["logs"]
  # Dummy data only: the smallest size, one zone, logs kept 30 days. Only the API may connect.
  log_retention_days         = 30
  allowed_security_group_ids = [module.api.security_group_id]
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
  # The web app's address on CloudFront is added in step 7.5. Until then, only a web app running on
  # this computer (npm run dev) can sign in against staging, for testing.
  callback_urls = ["http://localhost:5173/signed-in"]
  logout_urls   = ["http://localhost:5173/"]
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
