#!/usr/bin/env bash
# Prints the GitHub settings the staging deploy pipeline needs, from Terraform's outputs (Phase 7.6b).
# Run after `terraform apply` in infra/envs/staging, signed in to AWS; read the commands, then run them.
#   scripts/github_deploy_settings.sh            # prints the commands
#   scripts/github_deploy_settings.sh | bash     # runs them (needs `gh auth login`)
# These are ids and names, not secrets: the deploy pipeline has no stored keys or passwords.
set -euo pipefail
cd "$(dirname "$0")/../infra/envs/staging"
out() { terraform output -raw "$1"; }
json() { terraform output -json "$1"; }

subnets="$(json private_subnet_ids | python3 -c 'import json,sys; print(",".join(json.load(sys.stdin)))')"
web="$(out web_address)"

echo "# The deploy environment (protection rules, such as required reviewers, can be added on GitHub)."
echo "gh api -X PUT repos/{owner}/{repo}/environments/staging >/dev/null"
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
  printf 'gh variable set %s --body %q\n' "${pair%%=*}" "${pair#*=}"
done
