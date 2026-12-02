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
