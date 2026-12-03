variable "name" {
  type = string
}

variable "alert_emails" {
  description = "Who gets alerts (each must confirm AWS's first email). Empty: alarms are recorded but nobody is emailed."
  type        = list(string)
  default     = []
}

variable "alb_arn_suffix" {
  type = string
}

variable "target_group_arn_suffix" {
  type = string
}

variable "db_instance_id" {
  type = string
}

variable "monthly_budget_usd" {
  description = "Monthly cost limit for resources tagged project=practice-app. The project tag must be activated as a cost allocation tag in Billing."
  type        = number
}
