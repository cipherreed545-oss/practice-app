variable "domain" {
  description = "The site's address, for example records.<company>.in. Must be in the Route 53 zone below."
  type        = string
  validation {
    condition     = can(regex("^([a-z0-9-]+\\.)+[a-z]{2,}$", var.domain))
    error_message = "A domain name in lower case, for example records.example.in."
  }
}

variable "zone_id" {
  description = "The Route 53 hosted zone that holds the domain."
  type        = string
}
