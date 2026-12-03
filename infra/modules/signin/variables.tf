variable "name" {
  description = "Prefix for resource names, for example practice-staging."
  type        = string
}

variable "domain_prefix" {
  description = "Cognito's sign-in pages are served at <prefix>.auth.ap-south-1.amazoncognito.com. Must be unique in the region."
  type        = string
}

variable "callback_urls" {
  description = "Where Cognito may send people back after signing in (the web app's /signed-in page). HTTPS only, except localhost."
  type        = list(string)
  validation {
    condition     = length(var.callback_urls) > 0 && alltrue([for u in var.callback_urls : can(regex("^(https://|http://localhost:[0-9]+/)", u))])
    error_message = "Return addresses must use HTTPS (or be http://localhost:<port>/ for local testing)."
  }
}

variable "logout_urls" {
  description = "Where Cognito may send people after signing out."
  type        = list(string)
  validation {
    condition     = length(var.logout_urls) > 0 && alltrue([for u in var.logout_urls : can(regex("^(https://|http://localhost:[0-9]+/)", u))])
    error_message = "Sign-out addresses must use HTTPS (or be http://localhost:<port>/ for local testing)."
  }
}

# ---- production options (staging leaves these at their defaults) ----------------------------------

variable "threat_protection" {
  description = "Cognito Plus with threat protection enforced: blocks sign-ins with known leaked passwords or from unusual places (decision 2026-12-03: on in production). Off: the free Essentials tier."
  type        = bool
  default     = false
}

variable "custom_domain" {
  description = "The company's sign-in address, auth.<domain> (production). Empty: Cognito's own address from domain_prefix."
  type        = string
  default     = null
}

variable "custom_domain_certificate_arn" {
  description = "Certificate for custom_domain, in us-east-1 (from the domain module)."
  type        = string
  default     = null
}

variable "zone_id" {
  description = "Route 53 zone for custom_domain and the email records."
  type        = string
  default     = null
}

variable "email_domain" {
  description = "Send invitations from no-reply@<this> through Amazon SES (production). Empty: Cognito's built-in sender (about 50 a day)."
  type        = string
  default     = null
}
