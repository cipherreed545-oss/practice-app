# The company's domain for production (for example records.<company>.in) and its certificates,
# checked automatically through DNS records in its Route 53 zone:
#   <domain>          the site (CloudFront; certificate in us-east-1, as AWS requires)
#   auth.<domain>     Cognito's sign-in pages (certificate in us-east-1, as AWS requires)
#   origin.<domain>   the API's internal load balancer, so CloudFront reaches it over HTTPS
#                     (certificate in Mumbai)
# Staging does not use this module: it runs on CloudFront's and Cognito's own addresses.

terraform {
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.74"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

locals {
  names = {
    site   = var.domain
    auth   = "auth.${var.domain}"
    origin = "origin.${var.domain}"
  }
}

resource "aws_acm_certificate" "site" {
  provider          = aws.us_east_1
  domain_name       = local.names.site
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate" "auth" {
  provider          = aws.us_east_1
  domain_name       = local.names.auth
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate" "origin" {
  domain_name       = local.names.origin
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

locals {
  validations = merge(
    { for o in aws_acm_certificate.site.domain_validation_options : "site" => o },
    { for o in aws_acm_certificate.auth.domain_validation_options : "auth" => o },
    { for o in aws_acm_certificate.origin.domain_validation_options : "origin" => o },
  )
}

resource "aws_route53_record" "validation" {
  for_each        = local.validations
  zone_id         = var.zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "site" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [aws_route53_record.validation["site"].fqdn]
}

resource "aws_acm_certificate_validation" "auth" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.auth.arn
  validation_record_fqdns = [aws_route53_record.validation["auth"].fqdn]
}

resource "aws_acm_certificate_validation" "origin" {
  certificate_arn         = aws_acm_certificate.origin.arn
  validation_record_fqdns = [aws_route53_record.validation["origin"].fqdn]
}
