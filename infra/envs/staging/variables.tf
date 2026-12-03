variable "account_id" {
  description = "The staging AWS account (12 digits). Terraform refuses to touch any other account."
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

variable "enable_nat" {
  description = "Switch the NAT gateway on only while the app is running in staging (it costs money every hour)."
  type        = bool
  default     = false
}

variable "api_count" {
  description = "How many API containers run: 0 (paused, or before the database is set up) or 1."
  type        = number
  default     = 0
}

variable "api_image_tag" {
  description = "Which API image runs; the deploy pipeline sets it (step 7.6)."
  type        = string
  default     = "not-built-yet"
}

variable "db_task_image_tag" {
  description = "Which database task image to run; the deploy pipeline sets it."
  type        = string
  default     = "not-built-yet"
}

variable "alert_emails" {
  description = "Who gets staging alerts (each address must confirm AWS's first email)."
  type        = list(string)
  default     = []
}
