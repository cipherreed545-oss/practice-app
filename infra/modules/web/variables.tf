variable "name" {
  description = "Prefix for resource names, for example practice-staging."
  type        = string
}

variable "env" {
  description = "staging or production. Production refuses to run without HTTPS to the API (see api_origin_protocol)."
  type        = string
  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "env is staging or production."
  }
}

variable "alb_arn" {
  description = "The API module's internal load balancer, reached privately (CloudFront VPC origin)."
  type        = string
}

variable "api_origin_protocol" {
  description = "How CloudFront reaches the internal load balancer: http-only until the company domain and a certificate exist (staging only), then https-only."
  type        = string
  default     = "http-only"
  validation {
    condition     = contains(["http-only", "https-only"], var.api_origin_protocol)
    error_message = "api_origin_protocol is http-only or https-only."
  }
}

variable "cognito_domain" {
  description = "The Cognito sign-in address, added to the content security policy (the only other address the web app may call)."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9-]+\\.auth\\.[a-z0-9-]+\\.amazoncognito\\.com$", var.cognito_domain))
    error_message = "Not a Cognito sign-in address."
  }
}

variable "allowed_countries" {
  description = "Countries that may reach the site (ISO codes). Decision 2026-12-03: India only."
  type        = list(string)
  default     = ["IN"]
  validation {
    condition     = length(var.allowed_countries) > 0
    error_message = "List at least one country."
  }
}

variable "api_rate_limit" {
  description = "Most requests to /api/ one address may make in 5 minutes before the web firewall blocks it for a while."
  type        = number
  default     = 2000
}
