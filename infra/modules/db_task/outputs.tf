output "task_definition_family" {
  description = "Start with: aws ecs run-task --task-definition <this> (see infra/README.md)."
  value       = aws_ecs_task_definition.db_task.family
}

output "security_group_id" {
  description = "The database allows this one as well as the API's."
  value       = aws_security_group.db_task.id
}

output "ecr_repository_url" {
  value = aws_ecr_repository.db_task.repository_url
}

output "startup_role_arn" {
  value = aws_iam_role.startup.arn
}

output "ecr_repository_arn" {
  value = aws_ecr_repository.db_task.arn
}

output "log_group_name" {
  value = aws_cloudwatch_log_group.db_task.name
}
