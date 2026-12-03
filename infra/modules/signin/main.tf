# Sign-in for the web app: an Amazon Cognito user pool and the web app's registration with it.
# - Email addresses as user names; only admins add people (no self sign-up).
# - Multi-factor sign-in required for everyone, with an authenticator app only (security review F2;
#   the API refuses to start unless the pool says MFA "ON").
# - Short sign-in lifetimes and real sign-out: access and ID tokens last 15 minutes, refresh tokens
#   12 hours, and revoking a refresh token ends it (F9).
# - Cognito's own sign-in pages ("managed login") handle temporary passwords, setting up the
#   authenticator app, 6-digit codes and forgotten passwords.
# Also: the exact permissions the API needs on this pool (inviting, turning accounts off: F17).

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.74" }
  }
}

data "aws_region" "current" {}

resource "aws_cognito_user_pool" "this" {
  name           = var.name
  user_pool_tier = var.threat_protection ? "PLUS" : "ESSENTIALS"

  # Production: block sign-ins with known leaked passwords or from unusual places.
  dynamic "user_pool_add_ons" {
    for_each = var.threat_protection ? [1] : []
    content {
      advanced_security_mode = "ENFORCED"
    }
  }

  username_attributes = ["email"]
  username_configuration {
    case_sensitive = false
  }
  auto_verified_attributes = ["email"]
  user_attribute_update_settings {
    attributes_require_verification_before_update = ["email"]
  }

  # Only admins add people, through the app; Cognito then emails a temporary password.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  # F2: a second factor for everyone, from an authenticator app (no SMS).
  mfa_configuration = "ON"
  software_token_mfa_configuration {
    enabled = true
  }

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = false
    temporary_password_validity_days = 3
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  # Staging: Cognito's built-in sender (about 50 emails a day). Production: Amazon SES with the
  # company's domain.
  email_configuration {
    email_sending_account = var.email_domain == null ? "COGNITO_DEFAULT" : "DEVELOPER"
    source_arn            = var.email_domain == null ? null : aws_sesv2_email_identity.mail[0].arn
    from_email_address    = var.email_domain == null ? null : "Practice records <no-reply@${var.email_domain}>"
  }

  deletion_protection = "ACTIVE"
}

# The web app: a browser app with no secret, signing in through the authorization code flow with PKCE.
resource "aws_cognito_user_pool_client" "web" {
  name            = "${var.name}-web"
  user_pool_id    = aws_cognito_user_pool.this.id
  generate_secret = false

  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = var.callback_urls
  logout_urls                          = var.logout_urls
  # Sign-in itself happens on Cognito's pages; the app only refreshes its tokens.
  explicit_auth_flows = ["ALLOW_REFRESH_TOKEN_AUTH"]

  # F9: short lifetimes; signing out revokes the refresh token.
  access_token_validity  = 15
  id_token_validity      = 15
  refresh_token_validity = 12
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "hours"
  }
  enable_token_revocation = true
  auth_session_validity   = 5
  # Never reveal whether an email address has an account.
  prevent_user_existence_errors = "ENABLED"
}

# Cognito's own sign-in pages, at <prefix>.auth.ap-south-1.amazoncognito.com. A custom domain waits
# on the company's domain.
resource "aws_cognito_user_pool_domain" "this" {
  domain                = coalesce(var.custom_domain, var.domain_prefix)
  certificate_arn       = var.custom_domain_certificate_arn
  user_pool_id          = aws_cognito_user_pool.this.id
  managed_login_version = 2
  lifecycle {
    precondition {
      condition     = (var.custom_domain == null) == (var.custom_domain_certificate_arn == null)
      error_message = "custom_domain and custom_domain_certificate_arn go together."
    }
  }
}

# Production: auth.<domain> points at the CloudFront distribution Cognito runs for its pages.
resource "aws_route53_record" "custom_domain" {
  count   = var.custom_domain != null && var.zone_id != null ? 1 : 0
  zone_id = var.zone_id
  name    = var.custom_domain
  type    = "A"
  alias {
    name                   = aws_cognito_user_pool_domain.this.cloudfront_distribution
    zone_id                = aws_cognito_user_pool_domain.this.cloudfront_distribution_zone_id
    evaluate_target_health = false
  }
}

# ---- production: invitations sent from the company's domain through Amazon SES --------------------

resource "aws_sesv2_email_identity" "mail" {
  count          = var.email_domain == null ? 0 : 1
  email_identity = var.email_domain
}

# DKIM: lets receiving mail servers check the invitations really come from the company's domain.
resource "aws_route53_record" "dkim" {
  count   = var.email_domain != null && var.zone_id != null ? 3 : 0
  zone_id = var.zone_id
  name    = "${aws_sesv2_email_identity.mail[0].dkim_signing_attributes[0].tokens[count.index]}._domainkey.${var.email_domain}"
  type    = "CNAME"
  ttl     = 1800
  records = ["${aws_sesv2_email_identity.mail[0].dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"]
}

resource "aws_cognito_managed_login_branding" "web" {
  user_pool_id                = aws_cognito_user_pool.this.id
  client_id                   = aws_cognito_user_pool_client.web.id
  use_cognito_provided_values = true
}

# What the API may do in this pool, and nothing else (attached to the API's role in step 7.5).
data "aws_iam_policy_document" "api" {
  statement {
    sid = "ManagePeopleInThisPoolOnly"
    actions = [
      "cognito-idp:AdminCreateUser",
      "cognito-idp:AdminGetUser",
      "cognito-idp:ListUsers",
      "cognito-idp:AdminDisableUser",
      "cognito-idp:AdminEnableUser",
      "cognito-idp:AdminUserGlobalSignOut",
      "cognito-idp:DescribeUserPool",
    ]
    resources = [aws_cognito_user_pool.this.arn]
  }
}

resource "aws_iam_policy" "api" {
  name        = "${var.name}-api-signin"
  description = "The API's permissions on the ${var.name} user pool: invite, look up, turn off and on, sign out, check MFA."
  policy      = data.aws_iam_policy_document.api.json
}
