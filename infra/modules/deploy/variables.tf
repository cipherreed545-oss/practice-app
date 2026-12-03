variable "name" {
  type = string
}

variable "github_repository" {
  description = "owner/name of the GitHub repository allowed to deploy."
  type        = string
  default     = "cipherreed545-oss/practice-app"
}

variable "github_environment" {
  description = "The GitHub deploy environment allowed to sign in (protection rules can be added there)."
  type        = string
}

variable "ecr_repository_arns" {
  description = "The API and database task image registries."
  type        = list(string)
}

variable "cluster_name" {
  type = string
}

variable "api_service_name" {
  type = string
}

variable "db_task_family" {
  type = string
}

variable "db_task_log_group" {
  type = string
}

variable "passable_role_arns" {
  description = "The roles new task versions use (API start-up and API roles, database task start-up role)."
  type        = list(string)
}

variable "web_bucket_arn" {
  type = string
}

variable "distribution_arn" {
  type = string
}

variable "snapshot_db_instance_arn" {
  description = "Production: the database the release snapshots before migrating. Empty: no snapshot permission (staging)."
  type        = string
  default     = null
}
