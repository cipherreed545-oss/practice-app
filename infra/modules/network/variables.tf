variable "name" {
  description = "Prefix for resource names, for example practice-staging."
  type        = string
}

variable "cidr" {
  description = "Address range of the VPC."
  type        = string
  default     = "10.20.0.0/16"
}

variable "azs" {
  description = "Availability zones (separate data centres). Two are needed for the load balancer and a Multi-AZ database."
  type        = list(string)
  default     = ["ap-south-1a", "ap-south-1b"]
  validation {
    condition     = length(var.azs) >= 2
    error_message = "Use at least two availability zones."
  }
}

variable "enable_nat" {
  description = "NAT gateway for outbound traffic from the private subnets. Costs money while it exists; staging switches it on only while the app runs."
  type        = bool
  default     = false
}

variable "one_nat_per_az" {
  description = "One NAT gateway in each zone (production) instead of one shared (staging)."
  type        = bool
  default     = false
}

variable "interface_endpoints" {
  description = "AWS services reached privately through interface endpoints, for example [\"secretsmanager\", \"ecr.api\", \"ecr.dkr\", \"logs\"]. Each costs money per hour per zone."
  type        = list(string)
  default     = []
}

variable "flow_log_retention_days" {
  description = "How long flow logs are kept, in days. One year by default (production); staging uses 30."
  type        = number
  default     = 365
}

variable "logs_kms_key_arn" {
  description = "Key that encrypts the flow log group (from the kms module)."
  type        = string
}
