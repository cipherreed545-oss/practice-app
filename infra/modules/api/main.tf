# The API's hosting: where its image is kept, the containers that run it, the internal load
# balancer in front of them, and exactly what each part may do.
# - Everything sits in the private subnets: no public address anywhere. CloudFront reaches the load
#   balancer through a private connection inside AWS (a "VPC origin", step 7.5b).
# - Firewalls: load balancer <- CloudFront only; API <- load balancer only; database <- API only
#   (the database module's allowed list).
# - Two roles: the start-up role (pull this image, write its logs, read the practice_app password)
#   and the API role (scan images in the scans bucket, the storage key, the seven Cognito actions).
# - Starts with 0 containers: step 7.6 sets up the database first, then the service is scaled to 1.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.74" }
  }
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

# CloudFront's addresses, kept up to date by AWS.
data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

locals {
  port = 3000
  # Staging: HTTP on 80 inside AWS. Production: HTTPS on 443 with the origin certificate.
  https         = var.origin_certificate_arn != null
  listener_port = local.https ? 443 : 80
}

# ---- container registry ----------------------------------------------------------------------

resource "aws_ecr_repository" "api" {
  #checkov:skip=CKV_AWS_136:Images hold code only, never patient data; AWS-managed encryption is enough.
  name                 = "${var.name}-api"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "api" {
  repository = aws_ecr_repository.api.name
  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Remove untagged images after 7 days"
        selection    = { tagStatus = "untagged", countType = "sinceImagePushed", countUnit = "days", countNumber = 7 }
        action       = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Keep the last 30 tagged images"
        selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 30 }
        action       = { type = "expire" }
      },
    ]
  })
}

# ---- logs ------------------------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "api" {
  #checkov:skip=CKV_AWS_338:Production keeps API logs for a year (variable); staging asks for 30 days.
  name              = "/${var.name}/api"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.logs_kms_key_arn
}

# ---- roles -----------------------------------------------------------------------------------

data "aws_iam_policy_document" "ecs_tasks_assume" {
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

# The start-up role: used by ECS (not by the API) to start a container.
resource "aws_iam_role" "startup" {
  name               = "${var.name}-api-startup"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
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
    resources = [aws_ecr_repository.api.arn]
  }
  statement {
    sid       = "WriteItsLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.api.arn}:*"]
  }
  statement {
    sid       = "ReadTheAppDatabasePassword"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.app_db_secret_arn]
  }
  statement {
    sid       = "DecryptThatPasswordThroughSecretsManagerOnly"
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
  name   = "start-the-api"
  role   = aws_iam_role.startup.id
  policy = data.aws_iam_policy_document.startup.json
}

# The API role: what the running API may do.
resource "aws_iam_role" "api" {
  name               = "${var.name}-api"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

data "aws_iam_policy_document" "api" {
  statement {
    sid       = "ScanImagesInTheScansBucketOnly"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${var.scans_bucket_arn}/org/*"]
  }
  statement {
    sid       = "UseTheStorageKeyThroughS3Only"
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [var.storage_kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["s3.${data.aws_region.current.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "scans"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

resource "aws_iam_role_policy_attachment" "api_cognito" {
  role       = aws_iam_role.api.name
  policy_arn = var.cognito_policy_arn
}

# ---- firewalls -------------------------------------------------------------------------------

resource "aws_security_group" "alb" {
  name        = "${var.name}-alb"
  description = "Internal load balancer: reachable from CloudFront only"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.name}-alb" }
}

resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront" {
  #checkov:skip=CKV_AWS_260:Not open to the internet: the source is CloudFront's managed address list only, and the load balancer is internal.
  security_group_id = aws_security_group.alb.id
  description       = local.https ? "HTTPS from CloudFront's private connection (VPC origin)" : "HTTP from CloudFront's private connection (VPC origin)"
  ip_protocol       = "tcp"
  from_port         = local.listener_port
  to_port           = local.listener_port
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
}

resource "aws_vpc_security_group_egress_rule" "alb_to_api" {
  security_group_id            = aws_security_group.alb.id
  description                  = "To the API containers only"
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
  referenced_security_group_id = aws_security_group.api.id
}

resource "aws_security_group" "api" {
  name        = "${var.name}-api"
  description = "API containers: reachable from the internal load balancer only"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.name}-api" }
}

resource "aws_vpc_security_group_ingress_rule" "api_from_alb" {
  security_group_id            = aws_security_group.api.id
  description                  = "From the internal load balancer"
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
  referenced_security_group_id = aws_security_group.alb.id
}

# Out: the database, and HTTPS to AWS services (image registry, Secrets Manager, logs, S3, Cognito).
resource "aws_vpc_security_group_egress_rule" "api_https" {
  security_group_id = aws_security_group.api.id
  description       = "HTTPS to AWS services"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "api_db" {
  security_group_id = aws_security_group.api.id
  description       = "PostgreSQL inside the VPC"
  ip_protocol       = "tcp"
  from_port         = 5432
  to_port           = 5432
  cidr_ipv4         = data.aws_vpc.this.cidr_block
}

data "aws_vpc" "this" {
  id = var.vpc_id
}

# ---- internal load balancer ------------------------------------------------------------------

resource "aws_lb" "api" {
  #checkov:skip=CKV_AWS_91:Access logs are decided with the monitoring in step 7.7.
  #checkov:skip=CKV2_AWS_28:The web firewall sits on CloudFront in front of this internal load balancer (step 7.5b).
  #checkov:skip=CKV2_AWS_20:Internal only, reached from CloudFront over AWS's private network; HTTPS on this hop needs the company's domain and is required before production.
  name                       = "${var.name}-api"
  internal                   = true
  load_balancer_type         = "application"
  subnets                    = var.private_subnet_ids
  security_groups            = [aws_security_group.alb.id]
  drop_invalid_header_fields = true
  desync_mitigation_mode     = "strictest"
  enable_deletion_protection = true
  idle_timeout               = 60
}

resource "aws_lb_target_group" "api" {
  #checkov:skip=CKV_AWS_378:Load balancer to container stays inside the private subnets; TLS ends at the load balancer (from 7.5b, once the domain exists).
  name        = "${var.name}-api"
  port        = local.port
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id
  health_check {
    path                = "/api/health"
    matcher             = "200"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
  deregistration_delay = 20
}

resource "aws_lb_listener" "http" {
  count = local.https ? 0 : 1
  #checkov:skip=CKV_AWS_2:Internal only, reached from CloudFront over AWS's private network; HTTPS on this hop needs the company's domain and is required before production (step 7.5b refuses production without it).
  #checkov:skip=CKV_AWS_103:As above: no TLS on this internal hop until the domain exists.
  #checkov:skip=CKV2_AWS_20:As above: no redirect to HTTPS on this internal hop until the domain exists.
  load_balancer_arn = aws_lb.api.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

moved {
  from = aws_lb_listener.http
  to   = aws_lb_listener.http[0]
}

# Production: HTTPS only, TLS 1.2 or newer, with the certificate for origin.<domain>.
resource "aws_lb_listener" "https" {
  count             = local.https ? 1 : 0
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.origin_certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# ---- the containers ----------------------------------------------------------------------------

resource "aws_ecs_cluster" "this" {
  #checkov:skip=CKV_AWS_65:Container Insights (extra cost) is decided with the monitoring in step 7.7.
  name = var.name
}

resource "aws_ecs_task_definition" "api" {
  family                   = "${var.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.cpu
  memory                   = var.memory
  execution_role_arn       = aws_iam_role.startup.arn
  task_role_arn            = aws_iam_role.api.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume {
    name = "tmp"
  }
  container_definitions = jsonencode([{
    name                   = "api"
    image                  = "${aws_ecr_repository.api.repository_url}:${var.image_tag}"
    essential              = true
    readonlyRootFilesystem = true
    portMappings           = [{ containerPort = local.port, protocol = "tcp" }]
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }]
    # Settings the API checks at start-up (api/src/config.ts). The image already sets NODE_ENV,
    # API_HOST, API_PORT and APP_DB_CA_FILE.
    environment = [
      { name = "APP_ENV", value = var.app_env },
      { name = "AUTH_MODE", value = "cognito" },
      { name = "COGNITO_REGION", value = data.aws_region.current.region },
      { name = "COGNITO_USER_POOL_ID", value = var.cognito_user_pool_id },
      { name = "COGNITO_CLIENT_ID", value = var.cognito_client_id },
      { name = "APP_DB_HOST", value = var.db_address },
      { name = "APP_DB_PORT", value = "5432" },
      { name = "APP_DB_NAME", value = var.db_name },
      { name = "APP_DB_USER", value = "practice_app" },
      { name = "S3_BUCKET", value = var.scans_bucket },
      { name = "S3_REGION", value = data.aws_region.current.region },
      { name = "TRUSTED_PROXIES", value = join(",", var.private_subnet_cidrs) },
    ]
    # The password is fetched by ECS at start-up and never written into these settings.
    secrets = [{ name = "APP_DB_PASSWORD", valueFrom = "${var.app_db_secret_arn}:password::" }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.api.name
        "awslogs-region"        = data.aws_region.current.region
        "awslogs-stream-prefix" = "api"
      }
    }
  }])
}

resource "aws_ecs_service" "api" {
  name                   = "api"
  cluster                = aws_ecs_cluster.this.id
  task_definition        = aws_ecs_task_definition.api.arn
  desired_count          = var.desired_count
  launch_type            = "FARGATE"
  platform_version       = "LATEST"
  propagate_tags         = "SERVICE"
  enable_execute_command = false
  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.api.id]
    assign_public_ip = false
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = local.port
  }
  # A release that never becomes healthy is rolled back automatically.
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  # The deploy pipeline (step 7.6b) registers each release as a new version of this task, based on
  # the latest one, and points the service at it; Terraform must not roll that back. A settings
  # change made here takes effect with the next release.
  lifecycle {
    ignore_changes = [task_definition]
  }
  depends_on = [aws_lb_listener.http, aws_lb_listener.https]
}

# Production: between min and max containers, adding more when average CPU passes the target.
resource "aws_appautoscaling_target" "api" {
  count              = var.autoscaling == null ? 0 : 1
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.this.name}/${aws_ecs_service.api.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.autoscaling.min
  max_capacity       = var.autoscaling.max
}

resource "aws_appautoscaling_policy" "api_cpu" {
  count              = var.autoscaling == null ? 0 : 1
  name               = "${var.name}-api-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.api[0].service_namespace
  resource_id        = aws_appautoscaling_target.api[0].resource_id
  scalable_dimension = aws_appautoscaling_target.api[0].scalable_dimension
  target_tracking_scaling_policy_configuration {
    target_value       = var.autoscaling.cpu_target
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}
