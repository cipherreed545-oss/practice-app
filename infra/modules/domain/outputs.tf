output "site_name" {
  value = local.names.site
}

output "auth_name" {
  value = local.names.auth
}

output "origin_name" {
  value = local.names.origin
}

output "site_certificate_arn" {
  description = "Validated, in us-east-1 (CloudFront)."
  value       = aws_acm_certificate_validation.site.certificate_arn
}

output "auth_certificate_arn" {
  description = "Validated, in us-east-1 (Cognito's custom sign-in address)."
  value       = aws_acm_certificate_validation.auth.certificate_arn
}

output "origin_certificate_arn" {
  description = "Validated, in Mumbai (the internal load balancer)."
  value       = aws_acm_certificate_validation.origin.certificate_arn
}
