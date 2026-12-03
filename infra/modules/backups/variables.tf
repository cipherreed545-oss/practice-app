variable "name" {
  type = string
}

variable "storage_kms_key_arn" {
  description = "The kms module's storage key (scans and backups), for the Mumbai vault."
  type        = string
}

variable "database_arn" {
  type = string
}

variable "scans_bucket_arn" {
  type = string
}

variable "monthly_retention_days" {
  description = "How long monthly backups are kept (one year proposed; to confirm with the lawyer)."
  type        = number
  default     = 365
}

variable "lock_mode" {
  description = "Vault Lock: none (staging), governance (removable by privileged administrators) or compliance (can never be removed; production, after the lawyer's retention advice)."
  type        = string
  default     = "none"
  validation {
    condition     = contains(["none", "governance", "compliance"], var.lock_mode)
    error_message = "lock_mode is none, governance or compliance."
  }
}
