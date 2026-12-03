#!/usr/bin/env bash
# Prints the GitHub settings a deploy pipeline needs, from Terraform's outputs (Phase 7.6b, production).
# Run after `terraform apply` in infra/envs/<env>, signed in to that AWS account; read the commands,
# then run them.
#   scripts/github_deploy_settings.sh [staging|production]          # prints the commands
#   scripts/github_deploy_settings.sh production | bash              # runs them (needs `gh auth login`)
# Production variables are prefixed PROD_ (GitHub Free has no environment-only variables for private
# repositories). These are ids and names, not secrets: the pipelines have no stored keys or passwords.
set -euo pipefail
env_name="${1:-staging}"
case "$env_name" in
  staging) prefix="" ;;
  production) prefix="PROD_" ;;
  *) echo "usage: $0 [staging|production]" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/../infra/envs/$env_name"
out() { terraform output -raw "$1"; }
json() { terraform output -json "$1"; }

subnets="$(json private_subnet_ids | python3 -c 'import json,sys; print(",".join(json.load(sys.stdin)))')"
web="$(out web_address)"

echo "# The deploy environment AWS trusts for $env_name."
echo "gh api -X PUT repos/{owner}/{repo}/environments/$env_name >/dev/null"
for pair in \
  "AWS_DEPLOY_ROLE_ARN=$(out deploy_role_arn)" \
  "ECS_CLUSTER=$(out api_cluster_name)" \
  "API_SERVICE=$(out api_service_name)" \
  "API_TASK_FAMILY=$(out api_task_family)" \
  "API_ECR_REPOSITORY=$(out api_ecr_repository_url)" \
  "DB_TASK_FAMILY=$(out db_task_family)" \
  "DB_TASK_ECR_REPOSITORY=$(out db_task_ecr_repository_url)" \
  "DB_TASK_SECURITY_GROUP=$(out db_task_security_group_id)" \
  "DB_TASK_LOG_GROUP=$(out db_task_log_group)" \
  "PRIVATE_SUBNETS=$subnets" \
  "WEB_BUCKET=$(out web_bucket)" \
  "CF_DISTRIBUTION_ID=$(out web_distribution_id)" \
  "WEB_ADDRESS=$web" \
  "COGNITO_DOMAIN=$(out cognito_signin_domain)" \
  "COGNITO_CLIENT_ID=$(out cognito_client_id)"; do
  printf 'gh variable set %s --body %q\n' "$prefix${pair%%=*}" "${pair#*=}"
done
if [ "$env_name" = production ]; then
  printf 'gh variable set PROD_DB_INSTANCE --body %q\n' "$(out database_instance_id)"
fi
