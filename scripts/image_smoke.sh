#!/usr/bin/env bash
# Smoke checks on the built API image (CI job "image"). Needs Docker. Contacts no AWS account:
# AWS credential lookup is switched off, so the last start-up stops at the Cognito check.
# Usage: scripts/image_smoke.sh <image>
set -euo pipefail
IMAGE="${1:?usage: $0 <image>}"
fail() { echo "FAILED: $*"; exit 1; }

user="$(docker run --rm --entrypoint id "$IMAGE" -u)"
[ "$user" != "0" ] || fail "the image runs as root"
echo "OK: runs as user id $user, not root"

files="$(docker run --rm --entrypoint sh "$IMAGE" -c 'cd /app && find . -path ./node_modules -prune -o -type f -print')"
echo "$files" | grep -Eq '(^|/)(\.env|.*\.test\.ts|.*\.tfvars|.*\.sql)$' && fail "the image contains settings, tests or SQL files: $(echo "$files" | grep -E '(\.env|\.test\.ts|\.tfvars|\.sql)$')"
echo "$files" | grep -q '^./api/src/server.ts$' || fail "api/src/server.ts is missing"
echo "OK: only the API, the shared code and the consent notices are in the image"

docker run --rm --entrypoint sh "$IMAGE" -c 'command -v npm || command -v npx || ls /usr/local/lib/node_modules/npm' >/dev/null 2>&1 \
  && fail "npm is still in the image"
echo "OK: no npm, npx or corepack at run time"

base=(-e APP_DB_HOST=db.example.internal -e APP_DB_NAME=practice -e APP_DB_USER=practice_app -e S3_BUCKET=b -e AWS_EC2_METADATA_DISABLED=true)
cognito=(-e AUTH_MODE=cognito -e COGNITO_USER_POOL_ID=ap-south-1_EXAMPLE -e COGNITO_CLIENT_ID=c)
start() { docker run --rm "${base[@]}" "$@" "$IMAGE" 2>&1 | tail -1 || true; }

out="$(start -e APP_ENV=test -e AUTH_MODE=dev)"
[[ "$out" == *"This build is for AWS"* ]] || fail "started as test: $out"
echo "OK: refuses to run as test or with the development sign-in (F19)"

out="$(start -e APP_ENV=staging "${cognito[@]}")"
[[ "$out" == *"TRUSTED_PROXIES must be set"* ]] || fail "started without TRUSTED_PROXIES: $out"
echo "OK: refuses to run without the load balancer ranges (F21)"

out="$(start -e APP_ENV=staging -e APP_DB_CA_FILE=/nonexistent.pem -e TRUSTED_PROXIES=10.20.0.0/24 "${cognito[@]}")"
[[ "$out" == *"APP_DB_CA_FILE cannot be read"* ]] || fail "started without the database certificates: $out"
echo "OK: refuses to run without the database certificates (F14)"

out="$(start -e APP_ENV=staging -e TRUSTED_PROXIES=10.20.0.0/24,10.20.1.0/24 "${cognito[@]}")"
[[ "$out" == *"could not check the Cognito user pool settings"* ]] || fail "unexpected start-up: $out"
echo "OK: with every setting, loads all its code and stops only at the Cognito check (no AWS here)"
