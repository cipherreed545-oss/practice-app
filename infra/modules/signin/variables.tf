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
