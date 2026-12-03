#!/usr/bin/env bash
# Checks the Terraform in infra/ without touching any AWS account: formatting, validity, and
# Checkov's security checks. Needs Terraform (see .terraform-version) and Checkov (requirements-infra.txt).
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"

terraform fmt -recursive -check -diff infra
for dir in infra/bootstrap infra/envs/staging infra/envs/production; do
  echo "== $dir"
  # No backend: nothing is read from or written to AWS. Plugins come from the lock file.
  terraform -chdir="$dir" init -backend=false -input=false -lockfile=readonly >/dev/null
  terraform -chdir="$dir" validate -no-color
done
"$PY" -m checkov.main -d infra --framework terraform --quiet --compact
echo "OK: infrastructure code is formatted, valid and passes the security checks."
