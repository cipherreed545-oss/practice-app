output "vault_name" {
  value = aws_backup_vault.mumbai.name
}

output "copy_vault_arn" {
  value = aws_backup_vault.hyderabad.arn
}

output "plan_id" {
  value = aws_backup_plan.this.id
}
