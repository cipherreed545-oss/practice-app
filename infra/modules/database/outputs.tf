output "address" {
  description = "The database's host name (use with TLS and the RDS certificates)."
  value       = aws_db_instance.this.address
}

output "port" {
  value = aws_db_instance.this.port
}

output "db_name" {
  value = local.db_name
}

output "security_group_id" {
  value = aws_security_group.db.id
}

output "admin_secret_arn" {
  description = "Secrets Manager entry with the administrator password (kept by RDS)."
  value       = aws_db_instance.this.master_user_secret[0].secret_arn
}

output "role_secret_arns" {
  description = "Secrets Manager entries with the migrator and practice_app passwords."
  value       = { for k, v in aws_secretsmanager_secret.role : k => v.arn }
}

output "instance_id" {
  value = aws_db_instance.this.identifier
}

output "arn" {
  value = aws_db_instance.this.arn
}
