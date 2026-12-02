output "key_arns" {
  description = "Key ARNs by purpose: database, storage, logs."
  value       = { for k, v in aws_kms_key.this : k => v.arn }
}
