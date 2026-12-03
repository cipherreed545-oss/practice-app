output "security_group_id" {
  description = "The API containers' security group: the database allows this one only."
  value       = aws_security_group.api.id
}

output "role_arn" {
  description = "The API role: the scans bucket allows this one (and administrators) only."
  value       = aws_iam_role.api.arn
}

output "alb_arn" {
  description = "The internal load balancer, for CloudFront's private connection (step 7.5b)."
  value       = aws_lb.api.arn
}

output "alb_dns_name" {
  value = aws_lb.api.dns_name
}

output "ecr_repository_url" {
  description = "Where the deploy pipeline pushes API images (step 7.6)."
  value       = aws_ecr_repository.api.repository_url
}

output "cluster_name" {
  value = aws_ecs_cluster.this.name
}

output "service_name" {
  value = aws_ecs_service.api.name
}

output "ecr_repository_arn" {
  value = aws_ecr_repository.api.arn
}

output "task_family" {
  value = aws_ecs_task_definition.api.family
}

output "task_role_arns" {
  description = "The roles each API task version uses (the deploy role may hand these to ECS only)."
  value       = [aws_iam_role.startup.arn, aws_iam_role.api.arn]
}

output "alb_arn_suffix" {
  value = aws_lb.api.arn_suffix
}

output "target_group_arn_suffix" {
  value = aws_lb_target_group.api.arn_suffix
}
