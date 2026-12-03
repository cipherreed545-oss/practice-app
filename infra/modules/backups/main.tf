# Backups (security review F4; docs/security/backups-and-recovery.md), with AWS Backup:
# - a vault in Mumbai and one in Hyderabad (ap-south-2), each encrypted with its own key;
# - every day (kept 35 days) and every month (kept a year): the database and the scans bucket,
#   each copied to Hyderabad, so a whole-region failure or a mistake still leaves a copy;
# - optional Vault Lock: "compliance" makes backups impossible to delete early, even by an
#   administrator. It can never be undone, so it waits for production and the lawyer's retention
#   advice; staging (dummy data) runs without it.
# The database's own point-in-time recovery (7 days in staging) stays on as well.

terraform {
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.74"
      configuration_aliases = [aws.hyderabad]
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  account_root = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"
  key_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AccountAdministers"
      Effect    = "Allow"
      Principal = { AWS = local.account_root }
      Action    = "kms:*"
      Resource  = "*"
    }]
  })
}

resource "aws_backup_vault" "mumbai" {
  name          = "${var.name}-backups"
  kms_key_arn   = var.storage_kms_key_arn
  force_destroy = var.lock_mode == "none" # staging only; a locked vault can never be emptied early
}

resource "aws_kms_key" "hyderabad" {
  provider                = aws.hyderabad
  description             = "${var.name}: backup copies in Hyderabad"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy                  = local.key_policy
}

resource "aws_kms_alias" "hyderabad" {
  provider      = aws.hyderabad
  name          = "alias/${var.name}-backups"
  target_key_id = aws_kms_key.hyderabad.key_id
}

resource "aws_backup_vault" "hyderabad" {
  provider      = aws.hyderabad
  name          = "${var.name}-backups-copy"
  kms_key_arn   = aws_kms_key.hyderabad.arn
  force_destroy = var.lock_mode == "none"
}

resource "aws_backup_vault_lock_configuration" "mumbai" {
  count               = var.lock_mode == "none" ? 0 : 1
  backup_vault_name   = aws_backup_vault.mumbai.name
  min_retention_days  = 7
  max_retention_days  = 400
  changeable_for_days = var.lock_mode == "compliance" ? 3 : null
}

resource "aws_backup_vault_lock_configuration" "hyderabad" {
  count               = var.lock_mode == "none" ? 0 : 1
  provider            = aws.hyderabad
  backup_vault_name   = aws_backup_vault.hyderabad.name
  min_retention_days  = 7
  max_retention_days  = 400
  changeable_for_days = var.lock_mode == "compliance" ? 3 : null
}

resource "aws_backup_plan" "this" {
  name = "${var.name}-daily-and-monthly"

  # Times are UTC: about 03:30 India time, after the database's own nightly backup.
  rule {
    rule_name         = "daily"
    target_vault_name = aws_backup_vault.mumbai.name
    schedule          = "cron(0 22 * * ? *)"
    start_window      = 60
    completion_window = 360
    lifecycle {
      delete_after = 35
    }
    copy_action {
      destination_vault_arn = aws_backup_vault.hyderabad.arn
      lifecycle {
        delete_after = 35
      }
    }
  }

  rule {
    rule_name         = "monthly"
    target_vault_name = aws_backup_vault.mumbai.name
    schedule          = "cron(0 23 1 * ? *)"
    start_window      = 60
    completion_window = 720
    lifecycle {
      delete_after = var.monthly_retention_days
    }
    copy_action {
      destination_vault_arn = aws_backup_vault.hyderabad.arn
      lifecycle {
        delete_after = var.monthly_retention_days
      }
    }
  }
}

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["backup.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "backup" {
  name               = "${var.name}-backup"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy_attachment" "backup" {
  for_each = toset([
    "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup",
    "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores",
    "arn:aws:iam::aws:policy/AWSBackupServiceRolePolicyForS3Backup",
    "arn:aws:iam::aws:policy/AWSBackupServiceRolePolicyForS3Restore",
  ])
  role       = aws_iam_role.backup.name
  policy_arn = each.value
}

resource "aws_backup_selection" "this" {
  name         = "${var.name}-database-and-scans"
  plan_id      = aws_backup_plan.this.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [var.database_arn, var.scans_bucket_arn]
}
