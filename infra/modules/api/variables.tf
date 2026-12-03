variable "name" {
  description = "Prefix for resource names, for example practice-staging."
  type        = string
}

variable "app_env" {
  description = "The API's APP_ENV: staging or production."
  type        = string
  validation {
    condition     = contains(["staging", "production"], var.app_env)
    error_message = "app_env is staging or production."
  }
}

variable "vpc_id" {
  type = string
}

variable "private_subnet_ids" {
  description = "The network module's private subnets: the load balancer and the API containers run here."
  type        = list(string)
}

variable "private_subnet_cidrs" {
  description = "Their address ranges: the API trusts forwarded headers only from the load balancer there (F21)."
  type        = list(string)
}

variable "logs_kms_key_arn" {
  type = string
}

variable "storage_kms_key_arn" {
  description = "The key the scans bucket is encrypted with."
  type        = string
}

variable "database_kms_key_arn" {
  description = "The key the database passwords in Secrets Manager are encrypted with."
  type        = string
}

variable "db_address" {
  type = string
}

variable "db_name" {
  type = string
}

variable "app_db_secret_arn" {
  description = "Secrets Manager entry with the practice_app password (from the database module)."
  type        = string
}

variable "scans_bucket" {
  type = string
}

variable "scans_bucket_arn" {
  type = string
}

variable "cognito_user_pool_id" {
  type = string
}

variable "cognito_client_id" {
  type = string
}

variable "cognito_policy_arn" {
  description = "The signin module's policy: exactly what the API may do in the user pool."
  type        = string
}

variable "image_tag" {
  description = "Which API image to run (set by the deploy pipeline, step 7.6)."
  type        = string
  default     = "not-built-yet"
}

variable "desired_count" {
  description = "How many API containers run. 0 until step 7.6 has set up the database; 0 also pauses staging."
  type        = number
  default     = 0
}

variable "cpu" {
  description = "CPU units per container (256 = a quarter of a CPU)."
  type        = number
  default     = 256
}

variable "memory" {
  description = "Memory per container, in MB."
  type        = number
  default     = 512
}

variable "log_retention_days" {
  description = "How long the API's logs are kept. One year by default; staging uses 30."
  type        = number
  default     = 365
}

# ---- production options (staging leaves these at their defaults) ----------------------------------

variable "origin_certificate_arn" {
  description = "Certificate for origin.<domain> (production): the load balancer then listens on HTTPS (443) only. Empty: HTTP on 80 (staging)."
  type        = string
  default     = null
}

variable "autoscaling" {
  description = "Grow and shrink the number of API containers with CPU use (production). Null: a fixed number (desired_count)."
  type = object({
    min        = number
    max        = number
    cpu_target = number
  })
  default = null
}
