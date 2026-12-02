# Customer-managed encryption keys, one per kind of data, each rotated automatically every year.
# Separate keys mean that access to one kind of data does not unlock another, and every use of a
# key is recorded in CloudTrail.
#   database: the RDS database and its snapshots
#   storage:  scan images and backups in S3
#   logs:     CloudWatch log groups (flow logs, application logs)

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.74" }
  }
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_partition" "current" {}

locals {
  account_root = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root"
  admin = {
    Sid       = "AccountAdministers"
    Effect    = "Allow"
    Principal = { AWS = local.account_root }
    Action    = "kms:*"
    Resource  = "*"
  }
  # CloudWatch Logs may use the logs key only for log groups in this account and region.
  logs_service = {
    Sid       = "CloudWatchLogsUse"
    Effect    = "Allow"
    Principal = { Service = "logs.${data.aws_region.current.region}.amazonaws.com" }
    Action    = ["kms:Encrypt*", "kms:Decrypt*", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"]
    Resource  = "*"
    Condition = {
      ArnLike = {
        "kms:EncryptionContext:aws:logs:arn" = "arn:${data.aws_partition.current.partition}:logs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:log-group:*"
      }
    }
  }
  keys = {
    database = { description = "RDS database and snapshots", statements = [local.admin] }
    storage  = { description = "Scan images and backups in S3", statements = [local.admin] }
    logs     = { description = "CloudWatch log groups", statements = [local.admin, local.logs_service] }
  }
}

resource "aws_kms_key" "this" {
  for_each                = local.keys
  description             = "${var.name}: ${each.value.description}"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy                  = jsonencode({ Version = "2012-10-17", Statement = each.value.statements })
}

resource "aws_kms_alias" "this" {
  for_each      = local.keys
  name          = "alias/${var.name}-${each.key}"
  target_key_id = aws_kms_key.this[each.key].key_id
}
