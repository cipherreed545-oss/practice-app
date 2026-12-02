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
