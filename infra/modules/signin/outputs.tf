output "user_pool_id" {
  description = "The API's COGNITO_USER_POOL_ID."
  value       = aws_cognito_user_pool.this.id
}

output "client_id" {
  description = "The API's COGNITO_CLIENT_ID and the web app's VITE_COGNITO_CLIENT_ID."
  value       = aws_cognito_user_pool_client.web.id
}

output "signin_domain" {
  description = "The web app's VITE_COGNITO_DOMAIN: Cognito's sign-in pages."
  value       = var.custom_domain != null ? var.custom_domain : "${aws_cognito_user_pool_domain.this.domain}.auth.${data.aws_region.current.region}.amazoncognito.com"
}

output "api_policy_arn" {
  description = "Attach to the API's role (step 7.5)."
  value       = aws_iam_policy.api.arn
}
