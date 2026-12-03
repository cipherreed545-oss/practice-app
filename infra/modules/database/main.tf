# The PostgreSQL database (Amazon RDS), where patient records live.
# - Isolated subnets only: no internet in or out, never publicly reachable.
# - Port 5432 open only to the security groups passed in (the API's, from step 7.5).
# - Encrypted with our database key; refuses unencrypted connections (rds.force_ssl, security review F14).
# - Logs connections and errors only, never statements or row values (they could contain patient data).
# - Daily backups with point-in-time recovery, a final snapshot before deletion, deletion protection.
# - No password is ever stored in Terraform state or in Git: RDS keeps the administrator password in
#   Secrets Manager itself, and the migrator and practice_app passwords are written there with
#   write-only values. Creating those roles and running the migrations is a one-off task (step 7.6).

terraform {
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.74"
      configuration_aliases = [aws.hyderabad]
    }
    random = { source = "hashicorp/random", version = "~> 3.9" }
  }
}

locals {
  # The database the app uses; created empty here, filled by the migrations.
  db_name = "practice"
}

resource "aws_db_subnet_group" "this" {
  name        = var.name
  description = "Isolated subnets for ${var.name}"
  subnet_ids  = var.isolated_subnet_ids
}

resource "aws_security_group" "db" {
  name        = "${var.name}-db"
  description = "PostgreSQL, reachable only from the listed security groups"
  vpc_id      = var.vpc_id
  # No egress rules: the database never starts a connection.
  tags = { Name = "${var.name}-db" }
}

resource "aws_vpc_security_group_ingress_rule" "from_allowed" {
  for_each                     = toset(var.allowed_security_group_ids)
  security_group_id            = aws_security_group.db.id
  description                  = "PostgreSQL from ${each.value}"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = each.value
}

resource "aws_db_parameter_group" "this" {
  name        = "${var.name}-pg16"
  family      = "postgres16"
  description = "TLS required; logs without statements or row values"

  # F14: refuse connections without TLS, and old TLS versions.
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "ssl_min_protocol_version"
    value = "TLSv1.2"
  }
  # Log who connects and lock waits, for investigating incidents...
  parameter {
    name  = "log_connections"
    value = "1"
  }
  parameter {
    name  = "log_disconnections"
    value = "1"
  }
  parameter {
    name  = "log_lock_waits"
    value = "1"
  }
  # ...but never statements, their values, or the row details PostgreSQL adds to some errors
  # ("Failing row contains ..."), which could hold patient data.
  parameter {
    name  = "log_statement"
    value = "none"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "-1"
  }
  parameter {
    name  = "log_min_error_statement"
    value = "panic"
  }
  parameter {
    name  = "log_error_verbosity"
    value = "terse"
  }
  parameter {
    name  = "log_parameter_max_length_on_error"
    value = "0"
  }
}

# RDS writes its logs here; created first so they are encrypted and kept for a set time.
resource "aws_cloudwatch_log_group" "postgresql" {
  #checkov:skip=CKV_AWS_338:Production keeps database logs for a year (variable); staging asks for 30 days.
  name              = "/aws/rds/instance/${var.name}/postgresql"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.logs_kms_key_arn
}

resource "aws_db_instance" "this" {
  #checkov:skip=CKV_AWS_157:Multi-AZ is a variable: off in staging (dummy data, cost), on in production.
  #checkov:skip=CKV_AWS_118:Enhanced monitoring is decided with the alarms and dashboards in step 7.7.
  #checkov:skip=CKV_AWS_353:Performance monitoring is decided with the alarms and dashboards in step 7.7.
  #checkov:skip=CKV_AWS_354:Performance monitoring is decided with the alarms and dashboards in step 7.7.
  #checkov:skip=CKV2_AWS_30:Statement logging is off on purpose: statements and their values could contain patient data.
  identifier     = var.name
  engine         = "postgres"
  engine_version = "16"
  instance_class = var.instance_class
  db_name        = local.db_name

  allocated_storage     = var.allocated_storage_gb
  max_allocated_storage = var.max_allocated_storage_gb
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = var.database_kms_key_arn

  # The administrator password is created and kept by RDS in Secrets Manager; Terraform never sees it.
  username                      = "practice_admin"
  manage_master_user_password   = true
  master_user_secret_kms_key_id = var.database_kms_key_arn

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.db.id]
  publicly_accessible    = false
  multi_az               = var.multi_az
  parameter_group_name   = aws_db_parameter_group.this.name
  # Allows short-lived sign-in tokens instead of passwords later; no role uses it yet.
  iam_database_authentication_enabled = true

  # Times are UTC: backups at about 01:30 India time, maintenance on Sunday about 02:30 India time.
  backup_retention_period    = var.backup_retention_days
  backup_window              = "20:00-20:30"
  maintenance_window         = "sat:21:00-sat:22:00"
  auto_minor_version_upgrade = true
  copy_tags_to_snapshot      = true
  deletion_protection        = var.deletion_protection
  skip_final_snapshot        = false
  final_snapshot_identifier  = "${var.name}-final"

  enabled_cloudwatch_logs_exports = ["postgresql"]
  depends_on                      = [aws_cloudwatch_log_group.postgresql]
}

# ---- passwords for the two app roles: generated at apply time, never stored in state -----------

ephemeral "random_password" "role" {
  for_each = toset(["migrator", "practice_app"])
  length   = 40
  special  = false
}

resource "aws_secretsmanager_secret" "role" {
  #checkov:skip=CKV2_AWS_57:Rotation needs the database reachable from a rotation function; decided with step 7.6.
  for_each    = toset(["migrator", "practice_app"])
  name        = "${var.name}/db/${each.key}"
  description = "Database password for the ${each.key} role (${var.name})"
  kms_key_id  = var.database_kms_key_arn
}

resource "aws_secretsmanager_secret_version" "role" {
  for_each  = toset(["migrator", "practice_app"])
  secret_id = aws_secretsmanager_secret.role[each.key].id
  # Write-only: sent to Secrets Manager once and never saved in Terraform state.
  # Raise the version number to generate and store a new password.
  secret_string_wo = jsonencode({
    username = each.key
    password = ephemeral.random_password.role[each.key].result
    host     = aws_db_instance.this.address
    port     = aws_db_instance.this.port
    dbname   = local.db_name
  })
  secret_string_wo_version = var.role_password_version
}

# ---- production: the automated backups copied to Hyderabad (point-in-time recovery there too) -----

data "aws_caller_identity" "current" {}

resource "aws_kms_key" "hyderabad" {
  count                   = var.replicate_backups_to_hyderabad ? 1 : 0
  provider                = aws.hyderabad
  description             = "${var.name}: database backup copies in Hyderabad"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AccountAdministers"
      Effect    = "Allow"
      Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
      Action    = "kms:*"
      Resource  = "*"
    }]
  })
}

resource "aws_db_instance_automated_backups_replication" "hyderabad" {
  count                  = var.replicate_backups_to_hyderabad ? 1 : 0
  provider               = aws.hyderabad
  source_db_instance_arn = aws_db_instance.this.arn
  retention_period       = var.backup_retention_days
  kms_key_id             = aws_kms_key.hyderabad[0].arn
}
