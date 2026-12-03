# Alarms (DEPLOYMENT.md "Monitoring and alerts"; security review F4): an email when something needs a
# person. Alerts go through an encrypted SNS topic to the addresses in alert_emails (each address
# must confirm the email AWS sends it once).
# - API: server errors, slow replies, unhealthy containers (behind the load balancer).
# - Database: CPU, free storage, free memory, connections.
# - Backups: any AWS Backup job that fails, is aborted or expires.
# - Cost: a monthly budget, alerting at 80% of actual spend and 100% of forecast.
# Alarms never carry patient data: they hold metric names and numbers only.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.74" }
  }
}

data "aws_caller_identity" "current" {}

resource "aws_kms_key" "alerts" {
  description             = "${var.name}: alert topic"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountAdministers"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "AlarmsAndEventsMayPublish"
        Effect    = "Allow"
        Principal = { Service = ["cloudwatch.amazonaws.com", "events.amazonaws.com", "budgets.amazonaws.com"] }
        Action    = ["kms:Decrypt", "kms:GenerateDataKey*"]
        Resource  = "*"
      },
    ]
  })
}

resource "aws_sns_topic" "alerts" {
  name              = "${var.name}-alerts"
  kms_master_key_id = aws_kms_key.alerts.arn
}

data "aws_iam_policy_document" "alerts" {
  statement {
    sid       = "AlarmsEventsAndBudgetsPublish"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alerts.arn]
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com", "events.amazonaws.com", "budgets.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts.json
}

resource "aws_sns_topic_subscription" "email" {
  for_each  = toset(var.alert_emails)
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = each.value
}

locals {
  alarms = {
    "api-server-errors" = {
      description = "The API answered with server errors (5xx) more than 5 times in 5 minutes."
      namespace   = "AWS/ApplicationELB", metric = "HTTPCode_Target_5XX_Count", statistic = "Sum", extended = null
      dimensions  = { LoadBalancer = var.alb_arn_suffix }, threshold = 5, comparison = "GreaterThanThreshold", period = 300, periods = 1, missing = "notBreaching"
    }
    "api-slow" = {
      description = "Most API replies (p95) took longer than 2 seconds for 15 minutes."
      namespace   = "AWS/ApplicationELB", metric = "TargetResponseTime", statistic = null, extended = "p95"
      dimensions  = { LoadBalancer = var.alb_arn_suffix }, threshold = 2, comparison = "GreaterThanThreshold", period = 300, periods = 3, missing = "notBreaching"
    }
    "api-unhealthy" = {
      description = "An API container failed its health check for 5 minutes."
      namespace   = "AWS/ApplicationELB", metric = "UnHealthyHostCount", statistic = "Maximum", extended = null
      dimensions  = { LoadBalancer = var.alb_arn_suffix, TargetGroup = var.target_group_arn_suffix }, threshold = 0, comparison = "GreaterThanThreshold", period = 60, periods = 5, missing = "notBreaching"
    }
    "database-cpu" = {
      description = "Database CPU above 80% for 15 minutes."
      namespace   = "AWS/RDS", metric = "CPUUtilization", statistic = "Average", extended = null
      dimensions  = { DBInstanceIdentifier = var.db_instance_id }, threshold = 80, comparison = "GreaterThanThreshold", period = 300, periods = 3, missing = "missing"
    }
    "database-storage" = {
      description = "Database free storage below 2 GB."
      namespace   = "AWS/RDS", metric = "FreeStorageSpace", statistic = "Minimum", extended = null
      dimensions  = { DBInstanceIdentifier = var.db_instance_id }, threshold = 2000000000, comparison = "LessThanThreshold", period = 300, periods = 1, missing = "missing"
    }
    "database-memory" = {
      description = "Database free memory below 64 MB for 15 minutes."
      namespace   = "AWS/RDS", metric = "FreeableMemory", statistic = "Minimum", extended = null
      dimensions  = { DBInstanceIdentifier = var.db_instance_id }, threshold = 64000000, comparison = "LessThanThreshold", period = 300, periods = 3, missing = "missing"
    }
    "database-connections" = {
      description = "More than 60 database connections for 10 minutes (the API pool uses 10 per container)."
      namespace   = "AWS/RDS", metric = "DatabaseConnections", statistic = "Maximum", extended = null
      dimensions  = { DBInstanceIdentifier = var.db_instance_id }, threshold = 60, comparison = "GreaterThanThreshold", period = 300, periods = 2, missing = "missing"
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "this" {
  for_each            = local.alarms
  alarm_name          = "${var.name}-${each.key}"
  alarm_description   = each.value.description
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  statistic           = each.value.statistic
  extended_statistic  = each.value.extended
  dimensions          = each.value.dimensions
  threshold           = each.value.threshold
  comparison_operator = each.value.comparison
  period              = each.value.period
  evaluation_periods  = each.value.periods
  treat_missing_data  = each.value.missing
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

# Any backup or copy job that fails, is aborted or expires.
resource "aws_cloudwatch_event_rule" "backup_failed" {
  name        = "${var.name}-backup-failed"
  description = "AWS Backup jobs that did not complete"
  event_pattern = jsonencode({
    source        = ["aws.backup"]
    "detail-type" = ["Backup Job State Change", "Copy Job State Change", "Restore Job State Change"]
    detail        = { state = ["FAILED", "ABORTED", "EXPIRED"] }
  })
}

resource "aws_cloudwatch_event_target" "backup_failed" {
  rule      = aws_cloudwatch_event_rule.backup_failed.name
  target_id = "alerts"
  arn       = aws_sns_topic.alerts.arn
}

resource "aws_budgets_budget" "monthly" {
  name         = "${var.name}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
  cost_filter {
    name   = "TagKeyValue"
    values = ["user:project$practice-app"]
  }
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 80
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    notification_type         = "FORECASTED"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }
}
