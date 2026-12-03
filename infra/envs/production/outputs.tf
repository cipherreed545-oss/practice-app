output "vpc_id" {
  value = module.network.vpc_id
}

output "public_subnet_ids" {
  value = module.network.public_subnet_ids
}

output "private_subnet_ids" {
  value = module.network.private_subnet_ids
}

output "isolated_subnet_ids" {
  value = module.network.isolated_subnet_ids
}

output "kms_key_arns" {
  value = module.kms.key_arns
}

output "database_address" {
  value = module.database.address
}

output "database_port" {
  value = module.database.port
}

output "database_name" {
  value = module.database.db_name
}

output "database_secret_arns" {
  description = "Secrets Manager entries: the administrator password (kept by RDS), migrator and practice_app."
  value       = merge({ admin = module.database.admin_secret_arn }, module.database.role_secret_arns)
}

output "scans_bucket" {
  value = module.scans.bucket
}

output "cognito_user_pool_id" {
  value = module.signin.user_pool_id
}

output "cognito_client_id" {
  value = module.signin.client_id
}

output "cognito_signin_domain" {
  value = module.signin.signin_domain
}

output "api_signin_policy_arn" {
  value = module.signin.api_policy_arn
}

output "api_ecr_repository_url" {
  value = module.api.ecr_repository_url
}

output "api_alb_arn" {
  value = module.api.alb_arn
}

output "api_cluster_name" {
  value = module.api.cluster_name
}

output "api_service_name" {
  value = module.api.service_name
}

output "web_address" {
  description = "The production site."
  value       = "https://${var.domain}"
}

output "web_bucket" {
  value = module.web.web_bucket
}

output "web_distribution_id" {
  value = module.web.distribution_id
}

output "db_task_family" {
  value = module.db_task.task_definition_family
}

output "db_task_security_group_id" {
  value = module.db_task.security_group_id
}

output "db_task_ecr_repository_url" {
  value = module.db_task.ecr_repository_url
}

output "deploy_role_arn" {
  description = "GitHub repository variable AWS_DEPLOY_ROLE_ARN (scripts/github_deploy_settings.sh prints them all)."
  value       = module.deploy.role_arn
}

output "api_task_family" {
  value = module.api.task_family
}

output "db_task_log_group" {
  value = module.db_task.log_group_name
}

output "database_instance_id" {
  description = "GitHub variable PROD_DB_INSTANCE: the database the release snapshots first."
  value       = module.database.instance_id
}
