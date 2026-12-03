# The one-off database task (Phase 7.6): sets up the roles, runs the migrations, creates a practice.
# Runs only when started (by the deploy pipeline or a person, `aws ecs run-task`), in the private
# subnets, from its own image (db/Dockerfile, scripts/aws_db_task.py).
# - Its start-up role may pull this image, write its logs and read the three database secrets
#   (administrator, migrator, practice_app); nothing else. The running task makes no AWS calls.
# - Its firewall opens nothing inward; outward only PostgreSQL inside the VPC and HTTPS (to pull
#   its image and write logs).

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.74" }
  }
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

resource "aws_ecr_repository" "db_task" {
  #checkov:skip=CKV_AWS_136:Images hold SQL and scripts only, never patient data; AWS-managed encryption is enough.
  name                 = "${var.name}-db-task"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "db_task" {
  repository = aws_ecr_repository.db_task.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 30 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 30 }
      action       = { type = "expire" }
    }]
  })
}

resource "aws_cloudwatch_log_group" "db_task" {
  #checkov:skip=CKV_AWS_338:Production keeps these logs for a year (variable); staging asks for 30 days.
  name              = "/${var.name}/db-task"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.logs_kms_key_arn
}

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "startup" {
  name               = "${var.name}-db-task-startup"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

data "aws_iam_policy_document" "startup" {
  statement {
    sid       = "SignInToTheRegistry"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"] # this action has no resource of its own
  }
  statement {
    sid       = "PullThisImageOnly"
    actions   = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
    resources = [aws_ecr_repository.db_task.arn]
  }
  statement {
    sid       = "WriteItsLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.db_task.arn}:*"]
  }
  statement {
    sid       = "ReadTheThreeDatabaseSecrets"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.admin_secret_arn, var.migrator_secret_arn, var.app_secret_arn]
  }
  statement {
    sid       = "DecryptThemThroughSecretsManagerOnly"
    actions   = ["kms:Decrypt"]
    resources = [var.database_kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["secretsmanager.${data.aws_region.current.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "startup" {
  name   = "start-the-db-task"
  role   = aws_iam_role.startup.id
  policy = data.aws_iam_policy_document.startup.json
}

resource "aws_security_group" "db_task" {
  #checkov:skip=CKV2_AWS_5:Attached when the task is started (aws ecs run-task --network-configuration), not to a standing resource.
  name        = "${var.name}-db-task"
  description = "Database task: no inward access; PostgreSQL inside the VPC and HTTPS out"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.name}-db-task" }
}

data "aws_vpc" "this" {
  id = var.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "postgres" {
  security_group_id = aws_security_group.db_task.id
  description       = "PostgreSQL inside the VPC"
  ip_protocol       = "tcp"
  from_port         = 5432
  to_port           = 5432
  cidr_ipv4         = data.aws_vpc.this.cidr_block
}

resource "aws_vpc_security_group_egress_rule" "https" {
  security_group_id = aws_security_group.db_task.id
  description       = "HTTPS to AWS services (image registry, logs)"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_ecs_task_definition" "db_task" {
  family                   = "${var.name}-db-task"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.startup.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  container_definitions = jsonencode([{
    name                   = "db-task"
    image                  = "${aws_ecr_repository.db_task.repository_url}:${var.image_tag}"
    essential              = true
    readonlyRootFilesystem = true
    # The command (setup, migrate, create-practice ..., check) is given when the task is started.
    command = ["check"]
    environment = [
      { name = "DB_HOST", value = var.db_address },
      { name = "DB_PORT", value = "5432" },
      { name = "DB_NAME", value = var.db_name },
    ]
    # Whole secrets (JSON with username and password), fetched by ECS at start-up.
    secrets = [
      { name = "ADMIN_SECRET", valueFrom = var.admin_secret_arn },
      { name = "MIGRATOR_SECRET", valueFrom = var.migrator_secret_arn },
      { name = "APP_SECRET", valueFrom = var.app_secret_arn },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.db_task.name
        "awslogs-region"        = data.aws_region.current.region
        "awslogs-stream-prefix" = "db-task"
      }
    }
  }])
}
