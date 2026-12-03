variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "logs_kms_key_arn" {
  type = string
}

variable "database_kms_key_arn" {
  description = "The key the database secrets are encrypted with."
  type        = string
}

variable "db_address" {
  type = string
}

variable "db_name" {
  type = string
}

variable "admin_secret_arn" {
  description = "The RDS-managed administrator secret (used only by `setup`)."
  type        = string
}

variable "migrator_secret_arn" {
  type = string
}

variable "app_secret_arn" {
  type = string
}

variable "image_tag" {
  description = "Which database task image to run (set by the deploy pipeline)."
  type        = string
  default     = "not-built-yet"
}

variable "log_retention_days" {
  type    = number
  default = 365
}
