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
  description = "The Cognito sign-in address, added to the content security policy (the only other address the web app may call): Cognito's own (staging) or auth.<domain> (production)."
  type        = string
  validation {
    condition     = can(regex("^([a-z0-9-]+\\.auth\\.[a-z0-9-]+\\.amazoncognito\\.com|auth\\.([a-z0-9-]+\\.)+[a-z]{2,})$", var.cognito_domain))
    error_message = "Not a Cognito sign-in address (<prefix>.auth.<region>.amazoncognito.com or auth.<domain>)."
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

# ---- production: the company's own addresses (staging leaves these empty) ------------------------

variable "site_domain" {
  description = "The site's own address (production), for example records.<company>.in. Empty: CloudFront's own address."
  type        = string
  default     = null
}

variable "site_certificate_arn" {
  description = "Certificate for site_domain, in us-east-1 (from the domain module)."
  type        = string
  default     = null
}

variable "zone_id" {
  description = "Route 53 zone for site_domain; the module adds the site's and the origin's DNS records there."
  type        = string
  default     = null
}

variable "api_origin_domain" {
  description = "The name CloudFront uses for the API's load balancer over HTTPS (origin.<domain>). Empty: the load balancer's own name (staging, HTTP)."
  type        = string
  default     = null
}

variable "hsts_preload" {
  description = "Add \"preload\" to HSTS: asks browsers to always use HTTPS for the domain. Only for the company's own domain, and hard to undo."
  type        = bool
  default     = false
}
