variable "env" {
  description = "Environment name, part of the bucket name: staging or prod."
  type        = string
}

variable "storage_kms_key_arn" {
  description = "The kms module's storage key."
  type        = string
}

variable "noncurrent_version_days" {
  description = "How long replaced versions of an image are kept, so a mistake can be undone."
  type        = number
  default     = 365
}
