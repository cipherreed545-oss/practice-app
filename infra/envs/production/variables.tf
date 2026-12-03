variable "account_id" {
  description = "The production AWS account (12 digits). Terraform refuses to touch any other account."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "The account id is 12 digits."
  }
}

variable "owner" {
  description = "Who is responsible for these resources (shown as a tag)."
  type        = string
}

variable "domain" {
  description = "The site's address, for example records.<company>.in. Sign-in is at auth.<domain>, invitations come from no-reply@<domain>."
  type        = string
}

variable "zone_id" {
  description = "The Route 53 hosted zone that holds the domain (in the production account)."
  type        = string
}

variable "alert_emails" {
  description = "Who gets production alerts (each address must confirm AWS's first email)."
  type        = list(string)
  validation {
    condition     = length(var.alert_emails) > 0
    error_message = "Production needs at least one person to receive alerts."
  }
}

variable "api_count" {
  description = "0 before the first release has set up the database; then 2 (autoscaling between 2 and 4)."
  type        = number
  default     = 0
  validation {
    condition     = contains([0, 2], var.api_count)
    error_message = "api_count is 0 (not set up yet, or paused) or 2."
  }
}

variable "api_image_tag" {
  type    = string
  default = "not-built-yet"
}

variable "db_task_image_tag" {
  type    = string
  default = "not-built-yet"
}

variable "backup_lock_mode" {
  description = "Vault Lock: governance until the lawyer confirms retention, then compliance (can never be undone)."
  type        = string
  default     = "governance"
  validation {
    condition     = contains(["governance", "compliance"], var.backup_lock_mode)
    error_message = "Production backups are always locked: governance or compliance."
  }
}
