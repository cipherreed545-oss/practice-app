# The front door: CloudFront serves the web app and passes /api/ to the API.
#   browser --HTTPS--> CloudFront (India only, web firewall, security headers)
#     /api/*      --> internal load balancer, through a private connection inside AWS (VPC origin)
#     everything  --> the web app's private bucket (only this distribution may read it)
# - Security headers (security review F8): the same content security policy as
#   frontend/security-headers.ts, with the one Cognito sign-in address. A web app test compares them.
# - Web firewall (F10): AWS's managed rules and a per-address limit on /api/. By AWS's design a
#   CloudFront firewall lives in us-east-1; it holds no patient data.
# - Until the company has a domain, the site uses CloudFront's own address (*.cloudfront.net) and the
#   hop to the internal load balancer is HTTP inside AWS's private network. Production refuses that.

terraform {
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.74"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  # Must equal contentSecurityPolicy(cognitoDomain) in frontend/security-headers.ts (tested).
  content_security_policy = join("; ", [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' blob:",
    "connect-src 'self' https://${var.cognito_domain}",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ])
}

# ---- the web app's files -------------------------------------------------------------------------

resource "aws_s3_bucket" "web" {
  #checkov:skip=CKV_AWS_145:The built web app is public code, never patient data; S3-managed encryption is enough and lets CloudFront read it simply.
  #checkov:skip=CKV_AWS_18:Requests are recorded by CloudFront; logging is decided in step 7.7.
  #checkov:skip=CKV_AWS_144:The web app is rebuilt from Git by the deploy pipeline; no copy elsewhere is needed.
  #checkov:skip=CKV2_AWS_62:No event notifications are needed.
  #checkov:skip=CKV2_AWS_61:Old versions are few and small; versioning is kept for quick rollback.
  bucket        = "practice-web-${var.env}-${data.aws_caller_identity.current.account_id}"
  force_destroy = true # only rebuildable web app files live here
}

resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "web" {
  bucket = aws_s3_bucket.web.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "web" {
  bucket = aws_s3_bucket.web.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "web" {
  bucket = aws_s3_bucket.web.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# Only this CloudFront distribution may read the files, and only over HTTPS.
data "aws_iam_policy_document" "web" {
  statement {
    sid       = "CloudFrontReadsTheWebApp"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.web.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.this.arn]
    }
  }
  statement {
    sid       = "HttpsOnly"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.web.arn, "${aws_s3_bucket.web.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "web" {
  bucket     = aws_s3_bucket.web.id
  policy     = data.aws_iam_policy_document.web.json
  depends_on = [aws_s3_bucket_public_access_block.web]
}

resource "aws_cloudfront_origin_access_control" "web" {
  name                              = "${var.name}-web"
  description                       = "CloudFront signs every request to the web app bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# ---- the private connection to the API's internal load balancer --------------------------------

resource "aws_cloudfront_vpc_origin" "api" {
  vpc_origin_endpoint_config {
    name                   = "${var.name}-api"
    arn                    = var.alb_arn
    http_port              = 80
    https_port             = 443
    origin_protocol_policy = var.api_origin_protocol
    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }
}

# ---- headers, page addresses, caching --------------------------------------------------------------

resource "aws_cloudfront_response_headers_policy" "web" {
  #checkov:skip=CKV_AWS_259:HSTS is on for a year with subdomains; "preload" (a browser-wide promise) only makes sense for the company's own domain, decided when it exists.
  name    = "${var.name}-web-security"
  comment = "Security headers for the web app (security review F8); same as frontend/security-headers.ts"
  security_headers_config {
    content_security_policy {
      content_security_policy = local.content_security_policy
      override                = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = var.hsts_preload
      override                   = true
    }
  }
  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = "camera=(), microphone=(), geolocation=()"
      override = true
    }
    items {
      header   = "Cross-Origin-Opener-Policy"
      value    = "same-origin"
      override = true
    }
  }
}

# The web app has its own page addresses (/practices/...); the bucket only has index.html and
# files. Addresses without a file extension get index.html. /api/ never comes here, so API
# "Not found" replies are never replaced by the web page.
resource "aws_cloudfront_function" "pages" {
  name    = "${var.name}-pages"
  runtime = "cloudfront-js-2.0"
  comment = "Serve index.html for the web app's own page addresses"
  publish = true
  code    = <<-JS
    function handler(event) {
      var request = event.request;
      var last = request.uri.split('/').pop();
      if (last.indexOf('.') === -1) request.uri = '/index.html';
      return request;
    }
  JS
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_but_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

# ---- the distribution ------------------------------------------------------------------------

resource "aws_cloudfront_distribution" "this" {
  #checkov:skip=CKV_AWS_174:CloudFront's own *.cloudfront.net address cannot have its TLS settings tightened; a custom domain (waiting on the company) allows TLS 1.2+ only.
  #checkov:skip=CKV2_AWS_42:As above: a custom certificate needs the company's domain.
  #checkov:skip=CKV_AWS_86:Access logging is decided with the monitoring in step 7.7.
  #checkov:skip=CKV_AWS_310:A second origin for failover is not needed for staging; decided for production in step 7.7.
  #checkov:skip=CKV2_AWS_47:The web firewall includes AWS's known-bad-inputs rules (Log4j and similar).
  comment             = "${var.name}: web app and API"
  aliases             = var.site_domain == null ? [] : [var.site_domain]
  enabled             = true
  is_ipv6_enabled     = true
  default_root_object = "index.html"
  http_version        = "http2and3"
  price_class         = "PriceClass_200" # includes India
  web_acl_id          = aws_wafv2_web_acl.this.arn

  origin {
    origin_id                = "web"
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  origin {
    origin_id   = "api"
    domain_name = coalesce(var.api_origin_domain, data.aws_lb.api.dns_name)
    vpc_origin_config {
      vpc_origin_id = aws_cloudfront_vpc_origin.api.id
    }
  }

  default_cache_behavior {
    target_origin_id           = "web"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.web.id
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.pages.arn
    }
  }

  # The API: never cached; every method; the API sends its own protective headers.
  ordered_cache_behavior {
    path_pattern             = "/api/*"
    target_origin_id         = "api"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_but_host.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "whitelist"
      locations        = var.allowed_countries
    }
  }

  # Staging: CloudFront's own *.cloudfront.net certificate. Production: the company's, TLS 1.2 or newer only.
  viewer_certificate {
    cloudfront_default_certificate = var.site_certificate_arn == null
    acm_certificate_arn            = var.site_certificate_arn
    ssl_support_method             = var.site_certificate_arn == null ? null : "sni-only"
    minimum_protocol_version       = var.site_certificate_arn == null ? null : "TLSv1.2_2021"
  }

  lifecycle {
    precondition {
      condition     = var.env != "production" || var.api_origin_protocol == "https-only"
      error_message = "Production needs HTTPS between CloudFront and the API: get the company domain and a certificate, then set api_origin_protocol = \"https-only\"."
    }
    precondition {
      condition     = var.env != "production" || (var.site_domain != null && var.site_certificate_arn != null && var.api_origin_domain != null)
      error_message = "Production needs the company domain: site_domain, site_certificate_arn and api_origin_domain."
    }
    precondition {
      condition     = (var.site_domain == null) == (var.site_certificate_arn == null)
      error_message = "site_domain and site_certificate_arn go together."
    }
  }
}

data "aws_lb" "api" {
  arn = var.alb_arn
}

# ---- web firewall (us-east-1, by AWS's design for CloudFront) -------------------------------------

resource "aws_wafv2_web_acl" "this" {
  #checkov:skip=CKV2_AWS_31:Firewall logging is decided with the monitoring in step 7.7.
  provider    = aws.us_east_1
  name        = "${var.name}-web"
  description = "Web firewall for ${var.name} (security review F10)"
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  # Common attacks. Its 8 KB request-body rule only counts: scan uploads and large visits are
  # legitimately bigger, and the API already limits sizes (1 MB requests, image checks).
  rule {
    name     = "common-attacks"
    priority = 10
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesCommonRuleSet"
        rule_action_override {
          name = "SizeRestrictions_BODY"
          action_to_use {
            count {}
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "common-attacks"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "known-bad-inputs"
    priority = 20
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "known-bad-inputs"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "bad-reputation-addresses"
    priority = 30
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesAmazonIpReputationList"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "bad-reputation-addresses"
      sampled_requests_enabled   = true
    }
  }

  # Per-address limit on the API (F10). Each API process also limits each person (600 a minute).
  rule {
    name     = "api-rate-per-address"
    priority = 40
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit                 = var.api_rate_limit
        aggregate_key_type    = "IP"
        evaluation_window_sec = 300
        scope_down_statement {
          byte_match_statement {
            search_string         = "/api/"
            positional_constraint = "STARTS_WITH"
            field_to_match {
              uri_path {}
            }
            text_transformation {
              priority = 0
              type     = "NONE"
            }
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "api-rate-per-address"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name}-web"
    sampled_requests_enabled   = true
  }
}

# ---- production: DNS records for the site and the API origin ---------------------------------------

resource "aws_route53_record" "site" {
  for_each = var.zone_id != null && var.site_domain != null ? toset(["A", "AAAA"]) : toset([])
  zone_id  = var.zone_id
  name     = var.site_domain
  type     = each.value
  alias {
    name                   = aws_cloudfront_distribution.this.domain_name
    zone_id                = aws_cloudfront_distribution.this.hosted_zone_id
    evaluate_target_health = false
  }
}

# The origin name points at the internal load balancer; it resolves only to private addresses, so
# nothing outside AWS can reach the API through it.
resource "aws_route53_record" "origin" {
  count   = var.zone_id != null && var.api_origin_domain != null ? 1 : 0
  zone_id = var.zone_id
  name    = var.api_origin_domain
  type    = "CNAME"
  ttl     = 300
  records = [data.aws_lb.api.dns_name]
}
