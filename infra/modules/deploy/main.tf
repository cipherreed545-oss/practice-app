# The deploy pipeline's access to AWS (Phase 7.6b), without stored keys.
# - GitHub Actions signs in with a short-lived token (OpenID Connect). AWS accepts it only from this
#   repository's "staging" deploy environment (.github/workflows/deploy-staging.yml).
# - The deploy role can do exactly what a release needs: push the two images, register new task
#   versions, run the database task, update the API service, upload the web app and clear
#   CloudFront's cache. It cannot read Terraform's state, the database passwords, or patient data.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.74" }
  }
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  account = data.aws_caller_identity.current.account_id
  region  = data.aws_region.current.region
}

# One per AWS account. If the account already has it (for example from another project), import it.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    # Only this repository, and only its "staging" deploy environment.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:environment:${var.github_environment}"]
    }
  }
}

resource "aws_iam_role" "deploy" {
  name                 = "${var.name}-deploy"
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "SignInToTheRegistry"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"] # this action has no resource of its own
  }
  statement {
    sid = "PushTheTwoImages"
    actions = [
      "ecr:BatchCheckLayerAvailability", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload", "ecr:PutImage", "ecr:BatchGetImage", "ecr:DescribeImages",
    ]
    resources = var.ecr_repository_arns
  }
  statement {
    sid       = "ReadAndRegisterTaskVersions"
    actions   = ["ecs:DescribeTaskDefinition", "ecs:RegisterTaskDefinition"]
    resources = ["*"] # these actions do not support resource limits
  }
  statement {
    sid       = "UpdateTheApiService"
    actions   = ["ecs:UpdateService", "ecs:DescribeServices"]
    resources = ["arn:aws:ecs:${local.region}:${local.account}:service/${var.cluster_name}/${var.api_service_name}"]
  }
  statement {
    sid       = "RunTheDatabaseTask"
    actions   = ["ecs:RunTask"]
    resources = ["arn:aws:ecs:${local.region}:${local.account}:task-definition/${var.db_task_family}:*"]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = ["arn:aws:ecs:${local.region}:${local.account}:cluster/${var.cluster_name}"]
    }
  }
  statement {
    sid       = "FollowTheDatabaseTask"
    actions   = ["ecs:DescribeTasks"]
    resources = ["arn:aws:ecs:${local.region}:${local.account}:task/${var.cluster_name}/*"]
  }
  statement {
    sid       = "ReadTheDatabaseTaskLog"
    actions   = ["logs:GetLogEvents"]
    resources = ["arn:aws:logs:${local.region}:${local.account}:log-group:${var.db_task_log_group}:*"]
  }
  statement {
    sid       = "HandTheExistingRolesToEcsOnly"
    actions   = ["iam:PassRole"]
    resources = var.passable_role_arns
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
  statement {
    sid       = "CheckTheApiIsHealthy"
    actions   = ["elasticloadbalancing:DescribeTargetHealth", "elasticloadbalancing:DescribeTargetGroups"]
    resources = ["*"] # describe actions do not support resource limits
  }
  statement {
    sid       = "UploadTheWebApp"
    actions   = ["s3:ListBucket"]
    resources = [var.web_bucket_arn]
  }
  statement {
    sid       = "UploadTheWebAppFiles"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${var.web_bucket_arn}/*"]
  }
  statement {
    sid       = "ClearTheWebCache"
    actions   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
    resources = [var.distribution_arn]
  }
  # Production: a snapshot of the database before each release's migrations.
  dynamic "statement" {
    for_each = var.snapshot_db_instance_arn == null ? [] : [1]
    content {
      sid       = "SnapshotTheDatabaseBeforeARelease"
      actions   = ["rds:CreateDBSnapshot", "rds:AddTagsToResource"]
      resources = [var.snapshot_db_instance_arn, "arn:aws:rds:${local.region}:${local.account}:snapshot:${var.name}-release-*"]
    }
  }
  dynamic "statement" {
    for_each = var.snapshot_db_instance_arn == null ? [] : [1]
    content {
      sid       = "FollowTheSnapshot"
      actions   = ["rds:DescribeDBSnapshots"]
      resources = ["arn:aws:rds:${local.region}:${local.account}:snapshot:${var.name}-release-*"]
    }
  }
}

resource "aws_iam_role_policy" "deploy" {
  name   = "release"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}
