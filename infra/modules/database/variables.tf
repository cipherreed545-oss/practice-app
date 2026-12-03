variable "name" {
  description = "Prefix for resource names, for example practice-staging."
  type        = string
}

variable "vpc_id" {
  type = string
}

variable "isolated_subnet_ids" {
  description = "The network module's isolated subnets (no internet either way)."
  type        = list(string)
}

variable "allowed_security_group_ids" {
  description = "Security groups that may connect on port 5432 (the API's, from step 7.5). Empty: nobody."
  type        = list(string)
  default     = []
}

variable "database_kms_key_arn" {
  description = "The kms module's database key: storage, backups, snapshots and the passwords in Secrets Manager."
  type        = string
}

variable "logs_kms_key_arn" {
  description = "The kms module's logs key, for the database's CloudWatch log group."
  type        = string
}

variable "instance_class" {
  description = "Database size. Staging: db.t4g.micro."
  type        = string
  default     = "db.t4g.micro"
}

variable "allocated_storage_gb" {
  type    = number
  default = 20
}

variable "max_allocated_storage_gb" {
  description = "Storage grows automatically up to this size."
  type        = number
  default     = 50
}

variable "multi_az" {
  description = "A standby copy in the second availability zone, taking over automatically. Production: true."
  type        = bool
  default     = false
}

variable "backup_retention_days" {
  description = "Daily backups and point-in-time recovery are kept this many days."
  type        = number
  default     = 7
  validation {
    condition     = var.backup_retention_days >= 7
    error_message = "Keep at least 7 days of backups."
  }
}

variable "deletion_protection" {
  description = "RDS refuses to delete the database while this is on. Switch it off deliberately before tearing staging down."
  type        = bool
  default     = true
}

variable "log_retention_days" {
  description = "How long database logs are kept. One year by default; staging uses 30."
  type        = number
  default     = 365
}

variable "role_password_version" {
  description = "Raise this number to generate new passwords for migrator and practice_app (then update them in the database)."
  type        = number
  default     = 1
}

variable "replicate_backups_to_hyderabad" {
  description = "Copy the automated backups to Hyderabad, so the database can be restored there to any moment (production). Staging: AWS Backup's daily copies are enough."
  type        = bool
  default     = false
}
