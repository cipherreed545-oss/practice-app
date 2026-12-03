"""Infrastructure code (infra/) must name no real AWS account and hold no settings files.

Account ids, owners and the state bucket name are given at run time from git-ignored files
(see infra/README.md). Example files hold placeholders only.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INFRA = ROOT / "infra"
TEXT = [p for p in INFRA.rglob("*") if p.is_file() and ".terraform" not in p.parts
        and p.suffix in {".tf", ".hcl", ".example", ".md", ".json"}]


def test_infra_files_found():
    assert any(p.suffix == ".tf" for p in TEXT)


def test_no_account_id_is_written_into_the_code():
    for p in TEXT:
        if p.name == ".terraform.lock.hcl":
            continue   # plugin checksums only; long digit runs inside them are not account ids
        for n in re.findall(r"(?<!\d)\d{12}(?!\d)", p.read_text(encoding="utf-8")):
            assert n == "000000000000", f"{p.relative_to(ROOT)} contains what looks like an AWS account id: {n}"


def test_the_state_bucket_name_is_not_written_into_the_code():
    for p in TEXT:
        assert not re.search(r"practice-tfstate-\w+-\d", p.read_text(encoding="utf-8")), p.relative_to(ROOT)


def test_every_root_pins_terraform_and_the_aws_plugin():
    for root in [INFRA / "bootstrap", INFRA / "envs" / "staging", INFRA / "envs" / "production"]:
        main = (root / "main.tf").read_text(encoding="utf-8")
        assert 'required_version = "~> 1.17.0"' in main, root
        assert "allowed_account_ids" in main, f"{root}: Terraform must refuse any other account"
        assert (root / ".terraform.lock.hcl").exists(), f"{root}: commit the plugin lock file"


def test_the_rds_certificate_bundle_holds_public_certificates_only():
    """api/certs/rds-global-bundle.pem is AWS's public RDS certificates (security review F14)."""
    pem = (ROOT / "api" / "certs" / "rds-global-bundle.pem").read_text(encoding="ascii")
    blocks = re.findall(r"-----BEGIN ([A-Z ]+)-----", pem)
    assert len(blocks) > 10
    assert set(blocks) == {"CERTIFICATE"}, set(blocks)


def test_no_infrastructure_file_is_hidden_from_git():
    """A folder named like an ignored pattern (for example scans/) would silently leave code out."""
    import subprocess
    files = [str(p.relative_to(ROOT)) for p in INFRA.rglob("*.tf") if ".terraform" not in p.parts]
    r = subprocess.run(["git", "check-ignore", *files], cwd=ROOT, capture_output=True, text=True)
    assert r.stdout.strip() == "", f"ignored by .gitignore: {r.stdout}"


# ---- the database (step 7.3) ----------------------------------------------------------------------

DB = (INFRA / "modules" / "database" / "main.tf").read_text(encoding="utf-8")


def _param(name):
    m = re.search(r'parameter \{\s*name\s*=\s*"' + re.escape(name) + r'"\s*value\s*=\s*"([^"]*)"', DB)
    return m.group(1) if m else None


def test_the_database_is_never_public_and_sits_in_the_isolated_subnets():
    assert re.search(r"publicly_accessible\s*=\s*false", DB)
    staging = (INFRA / "envs" / "staging" / "main.tf").read_text(encoding="utf-8")
    assert re.search(r"isolated_subnet_ids\s*=\s*module\.network\.isolated_subnet_ids", staging)


def test_the_database_refuses_unencrypted_connections():
    assert _param("rds.force_ssl") == "1"
    assert _param("ssl_min_protocol_version") == "TLSv1.2"


def test_the_database_never_logs_statements_or_row_values():
    assert _param("log_statement") == "none"
    assert _param("log_min_duration_statement") == "-1"
    assert _param("log_min_error_statement") == "panic"
    assert _param("log_error_verbosity") == "terse"


def test_the_database_is_encrypted_backed_up_and_protected():
    assert re.search(r"storage_encrypted\s*=\s*true", DB)
    assert re.search(r"skip_final_snapshot\s*=\s*false", DB)
    assert re.search(r"deletion_protection\s*=\s*var\.deletion_protection", DB)
    variables = (INFRA / "modules" / "database" / "variables.tf").read_text(encoding="utf-8")
    assert re.search(r'variable "deletion_protection" \{[^}]*default\s*=\s*true', variables, re.S)
    assert re.search(r'variable "backup_retention_days" \{.*?default\s*=\s*7', variables, re.S)


def test_no_password_is_written_as_a_plain_value():
    """Only RDS-managed or write-only passwords: nothing a password could leak from into state or Git."""
    assert re.search(r"manage_master_user_password\s*=\s*true", DB)
    assert "secret_string_wo" in DB
    for p in INFRA.rglob("*.tf"):
        text = p.read_text(encoding="utf-8")
        # The only password value allowed is the ephemeral one, written into a write-only secret.
        assert not re.search(r"^\s*(password|master_password)\s*=(?!\s*ephemeral\.random_password\.)", text, re.M), p
        assert not re.search(r"^\s*secret_string\s*=", text, re.M), f"{p}: use secret_string_wo"
        assert 'resource "random_password"' not in text, f"{p}: use the ephemeral random_password"


# ---- the scans bucket (step 7.3, security review F15) ---------------------------------------------

SCANS = (INFRA / "modules" / "scan_bucket" / "main.tf").read_text(encoding="utf-8")


def test_the_scans_bucket_is_private_encrypted_with_our_key_and_versioned():
    for setting in ("block_public_acls", "block_public_policy", "ignore_public_acls", "restrict_public_buckets"):
        assert re.search(setting + r"\s*=\s*true", SCANS), setting
    assert 'object_ownership = "BucketOwnerEnforced"' in SCANS
    assert re.search(r'sse_algorithm\s*=\s*"aws:kms"', SCANS)
    assert re.search(r"kms_master_key_id\s*=\s*var\.storage_kms_key_arn", SCANS)
    assert re.search(r'status\s*=\s*"Enabled"\s*\n\s*\}\s*\n\}', SCANS)   # versioning


def test_the_scans_bucket_refuses_anything_but_https_and_our_encryption():
    assert re.search(r'variable\s*=\s*"aws:SecureTransport"\s*\n\s*values\s*=\s*\["false"\]', SCANS)
    assert re.search(r'variable\s*=\s*"s3:TlsVersion"', SCANS)
    assert '"s3:x-amz-server-side-encryption-aws-kms-key-id"' in SCANS


# ---- sign-in (step 7.4, security review F2, F9, F17) ----------------------------------------------

SIGNIN = (INFRA / "modules" / "signin" / "main.tf").read_text(encoding="utf-8")


def _block(text, header):
    """The body of the first block starting with this header, braces balanced."""
    start = text.index(header)
    i = text.index("{", start)
    depth = 0
    for j in range(i, len(text)):
        depth += {"{": 1, "}": -1}.get(text[j], 0)
        if depth == 0:
            return text[i:j + 1]
    raise AssertionError(f"unbalanced block: {header}")


POOL = _block(SIGNIN, 'resource "aws_cognito_user_pool" "this"')
CLIENT = _block(SIGNIN, 'resource "aws_cognito_user_pool_client" "web"')


def test_everyone_needs_an_authenticator_app_and_nobody_signs_themselves_up():
    assert re.search(r'mfa_configuration\s*=\s*"ON"', POOL)          # what the API checks at start-up
    assert re.search(r"software_token_mfa_configuration\s*\{\s*enabled\s*=\s*true", POOL)
    assert "sms_configuration" not in POOL and "sms_authentication_message" not in POOL
    assert re.search(r"allow_admin_create_user_only\s*=\s*true", POOL)
    assert re.search(r'deletion_protection\s*=\s*"ACTIVE"', POOL)


def test_sign_ins_are_short_and_can_be_revoked():
    assert re.search(r"access_token_validity\s*=\s*15\b", CLIENT)
    assert re.search(r"id_token_validity\s*=\s*15\b", CLIENT)
    assert re.search(r"refresh_token_validity\s*=\s*12\b", CLIENT)
    assert re.search(r'access_token\s*=\s*"minutes"', CLIENT)
    assert re.search(r'refresh_token\s*=\s*"hours"', CLIENT)
    assert re.search(r"enable_token_revocation\s*=\s*true", CLIENT)
    assert re.search(r'prevent_user_existence_errors\s*=\s*"ENABLED"', CLIENT)


def test_the_web_app_has_no_secret_and_signs_in_only_with_the_code_flow():
    assert re.search(r"generate_secret\s*=\s*false", CLIENT)
    assert re.search(r'allowed_oauth_flows\s*=\s*\["code"\]', CLIENT)
    assert re.search(r'explicit_auth_flows\s*=\s*\["ALLOW_REFRESH_TOKEN_AUTH"\]', CLIENT)


def test_the_api_may_only_manage_people_in_this_pool():
    doc = _block(SIGNIN, 'data "aws_iam_policy_document" "api"')
    actions = set(re.findall(r'"(cognito-idp:[A-Za-z]+)"', doc))
    assert actions == {f"cognito-idp:{a}" for a in (
        "AdminCreateUser", "AdminGetUser", "ListUsers", "AdminDisableUser", "AdminEnableUser",
        "AdminUserGlobalSignOut", "DescribeUserPool")}, actions
    assert re.search(r"resources\s*=\s*\[aws_cognito_user_pool\.this\.arn\]", doc)
    assert "*" not in re.sub(r'"cognito-idp:[A-Za-z]+"', "", doc)


# ---- the API's hosting (step 7.5a) ----------------------------------------------------------------

API = (INFRA / "modules" / "api" / "main.tf").read_text(encoding="utf-8")
STAGING = (INFRA / "envs" / "staging" / "main.tf").read_text(encoding="utf-8")


def test_nothing_of_the_api_has_a_public_address():
    lb = _block(API, 'resource "aws_lb" "api"')
    assert re.search(r"internal\s*=\s*true", lb)
    assert re.search(r"subnets\s*=\s*var\.private_subnet_ids", lb)
    service = _block(API, 'resource "aws_ecs_service" "api"')
    assert re.search(r"assign_public_ip\s*=\s*false", service)
    assert re.search(r"enable_execute_command\s*=\s*false", service)


def test_each_firewall_opens_to_the_layer_in_front_only():
    alb_in = _block(API, 'resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront"')
    assert "data.aws_ec2_managed_prefix_list.cloudfront.id" in alb_in and "cidr_ipv4" not in alb_in
    api_in = _block(API, 'resource "aws_vpc_security_group_ingress_rule" "api_from_alb"')
    assert "referenced_security_group_id = aws_security_group.alb.id" in api_in
    assert len(re.findall(r'resource "aws_vpc_security_group_ingress_rule"', API)) == 2
    database = _block(STAGING, 'module "database"')
    # The API and the one-off database task (step 7.6a), nothing else.
    assert re.search(r"allowed_security_group_ids\s*=\s*\[module\.api\.security_group_id, module\.db_task\.security_group_id\]", database)


def test_the_startup_role_reads_only_the_app_database_password():
    doc = _block(API, 'data "aws_iam_policy_document" "startup"')
    assert re.findall(r'"(secretsmanager:[A-Za-z]+)"', doc) == ["secretsmanager:GetSecretValue"]
    assert re.search(r'resources\s*=\s*\[var\.app_db_secret_arn\]', doc)
    assert 'role_secret_arns["practice_app"]' in STAGING
    api = _block(STAGING, 'module "api"')
    assert 'role_secret_arns["migrator"]' not in api and "admin_secret_arn" not in api


def test_the_api_role_touches_only_scan_images_the_storage_key_and_cognito():
    doc = _block(API, 'data "aws_iam_policy_document" "api"')
    actions = {a for lst in re.findall(r"actions\s*=\s*\[([^\]]*)\]", doc) for a in re.findall(r'"([^"]+)"', lst)}
    assert sorted(actions) == ["kms:Decrypt", "kms:GenerateDataKey", "s3:GetObject", "s3:PutObject"]
    assert 'resources = ["${var.scans_bucket_arn}/org/*"]' in doc
    assert "resources = [var.storage_kms_key_arn]" in doc
    assert '"*"' not in doc
    assert "policy_arn = var.cognito_policy_arn" in API


def test_the_api_container_runs_read_only_with_its_password_from_secrets_manager():
    task = _block(API, 'resource "aws_ecs_task_definition" "api"')
    assert re.search(r"readonlyRootFilesystem\s*=\s*true", task)
    assert 'secrets = [{ name = "APP_DB_PASSWORD", valueFrom = "${var.app_db_secret_arn}:password::" }]' in task
    assert "APP_DB_PASSWORD" not in _block(task, "environment = [")
    assert '{ name = "APP_DB_USER", value = "practice_app" }' in task
    assert '{ name = "AUTH_MODE", value = "cognito" }' in task


def test_scan_images_are_for_the_api_role_only():
    bucket = (INFRA / "modules" / "scan_bucket" / "main.tf").read_text(encoding="utf-8")
    deny = _block(bucket, 'dynamic "statement"')
    assert 'sid       = "ImagesForTheApiOnly"' in deny
    assert 'variable = "aws:PrincipalArn"' in deny and "ArnNotLike" in deny
    assert re.search(r"object_access_role_arns\s*=\s*\[module\.api\.role_arn\]", STAGING)


# ---- the front door (step 7.5b, security review F8, F10) ------------------------------------------

WEB = (INFRA / "modules" / "web" / "main.tf").read_text(encoding="utf-8")
DIST = _block(WEB, 'resource "aws_cloudfront_distribution" "this"')
WAF = _block(WEB, 'resource "aws_wafv2_web_acl" "this"')


def test_the_site_serves_india_only_by_default_and_staging_says_so():
    variables = (INFRA / "modules" / "web" / "variables.tf").read_text(encoding="utf-8")
    assert re.search(r'variable "allowed_countries" \{.*?default\s*=\s*\["IN"\]', variables, re.S)
    assert re.search(r'restriction_type\s*=\s*"whitelist"\s*\n\s*locations\s*=\s*var\.allowed_countries', DIST)
    assert re.search(r'allowed_countries\s*=\s*\["IN"\]', _block(STAGING, 'module "web"'))


def test_the_api_is_never_cached_and_reached_privately():
    api = _block(DIST, "ordered_cache_behavior")
    assert 'path_pattern             = "/api/*"' in api
    assert "data.aws_cloudfront_cache_policy.disabled.id" in api
    assert 'viewer_protocol_policy   = "https-only"' in api
    assert "vpc_origin_config" in DIST
    assert re.search(r'viewer_protocol_policy\s*=\s*"redirect-to-https"', _block(DIST, "default_cache_behavior"))


def test_production_refuses_http_to_the_api():
    pre = _block(DIST, "precondition")
    assert 'var.env != "production" || var.api_origin_protocol == "https-only"' in pre


def test_only_this_distribution_reads_the_web_app_bucket():
    doc = _block(WEB, 'data "aws_iam_policy_document" "web"')
    assert '"cloudfront.amazonaws.com"' in doc
    assert "values   = [aws_cloudfront_distribution.this.arn]" in doc
    block = _block(WEB, 'resource "aws_s3_bucket_public_access_block" "web"')
    assert block.count("= true") == 4


def test_the_web_firewall_has_the_managed_rules_and_a_per_address_api_limit():
    for group in ("AWSManagedRulesCommonRuleSet", "AWSManagedRulesKnownBadInputsRuleSet", "AWSManagedRulesAmazonIpReputationList"):
        assert f'name        = "{group}"' in WAF, group
    rate = _block(WAF, "rate_based_statement")
    assert 'aggregate_key_type    = "IP"' in rate and 'search_string         = "/api/"' in rate
    assert "web_acl_id          = aws_wafv2_web_acl.this.arn" in DIST
    # Only the 8 KB body rule is relaxed, to count.
    overrides = re.findall(r'rule_action_override \{\s*name = "([A-Za-z_]+)"\s*action_to_use \{\s*(\w+)', WAF)
    assert overrides == [("SizeRestrictions_BODY", "count")]


def test_cognito_sends_people_back_to_the_site():
    signin = _block(STAGING, 'module "signin"')
    assert '"https://${module.web.domain_name}/signed-in"' in signin
    assert re.search(r'cognito_domain\s*=\s*"practice-staging\.auth\.ap-south-1\.amazoncognito\.com"', STAGING)


# ---- the one-off database task (step 7.6a) ------------------------------------------------------

DBTASK = (INFRA / "modules" / "db_task" / "main.tf").read_text(encoding="utf-8")


def test_the_database_task_reads_only_the_three_database_secrets_and_calls_nothing_else():
    doc = _block(DBTASK, 'data "aws_iam_policy_document" "startup"')
    assert "resources = [var.admin_secret_arn, var.migrator_secret_arn, var.app_secret_arn]" in doc
    actions = {a for lst in re.findall(r"actions\s*=\s*\[([^\]]*)\]", doc) for a in re.findall(r'"([^"]+)"', lst)}
    assert actions == {"ecr:GetAuthorizationToken", "ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer",
                       "ecr:BatchGetImage", "logs:CreateLogStream", "logs:PutLogEvents", "secretsmanager:GetSecretValue", "kms:Decrypt"}
    task = _block(DBTASK, 'resource "aws_ecs_task_definition" "db_task"')
    assert "task_role_arn" not in task   # the running task makes no AWS calls
    assert re.search(r"readonlyRootFilesystem\s*=\s*true", task)


def test_the_database_task_accepts_no_connections_and_may_reach_the_database():
    assert 'resource "aws_vpc_security_group_ingress_rule"' not in DBTASK
    database = _block(STAGING, 'module "database"')
    assert "module.db_task.security_group_id" in database


def test_the_database_task_image_holds_no_dummy_data_or_settings():
    dockerfile = (ROOT / "db" / "Dockerfile").read_text(encoding="utf-8")
    assert "seed" not in dockerfile.replace("seed_schema_version.sql", "")
    assert "USER nobody" in dockerfile
    assert "DB_SSLMODE=verify-full" in dockerfile
    ignore = (ROOT / ".dockerignore").read_text(encoding="utf-8").splitlines()
    assert ignore[1] == "*" and not any("seed/" in line or line.startswith("!db/seed") for line in ignore)


# ---- backups and alarms (step 7.7, security review F4) ------------------------------------------

BACKUPS = (INFRA / "modules" / "backups" / "main.tf").read_text(encoding="utf-8")
MONITORING = (INFRA / "modules" / "monitoring" / "main.tf").read_text(encoding="utf-8")


def test_the_database_and_scans_are_backed_up_daily_and_monthly_with_copies_in_hyderabad():
    plan = _block(BACKUPS, 'resource "aws_backup_plan" "this"')
    assert plan.count("copy_action {") == 2 and plan.count("destination_vault_arn = aws_backup_vault.hyderabad.arn") == 2
    assert re.search(r'rule_name\s*=\s*"daily".*?delete_after = 35', plan, re.S)
    selection = _block(BACKUPS, 'resource "aws_backup_selection" "this"')
    assert "resources    = [var.database_arn, var.scans_bucket_arn]" in selection
    vault = _block(BACKUPS, 'resource "aws_backup_vault" "hyderabad"')
    assert "provider      = aws.hyderabad" in vault and "kms_key_arn   = aws_kms_key.hyderabad.arn" in vault
    staging_backups = _block(STAGING, 'module "backups"')
    assert re.search(r'lock_mode\s*=\s*"none"', staging_backups)


def test_alarms_cover_the_api_the_database_backups_and_cost():
    for name in ("api-server-errors", "api-slow", "api-unhealthy", "database-cpu", "database-storage",
                 "database-memory", "database-connections"):
        assert f'"{name}" = {{' in MONITORING, name
    assert '"FAILED", "ABORTED", "EXPIRED"' in MONITORING
    assert 'resource "aws_budgets_budget" "monthly"' in MONITORING
    topic = _block(MONITORING, 'resource "aws_sns_topic" "alerts"')
    assert "kms_master_key_id = aws_kms_key.alerts.arn" in topic


# ---- production options in the shared modules (Phase 7 production, P1) ---------------------------
# Every option defaults to staging's behaviour; staging sets none of them.

def test_staging_sets_none_of_the_production_options():
    for option in ("site_domain", "site_certificate_arn", "api_origin_domain", "hsts_preload", "origin_certificate_arn",
                   "autoscaling", "threat_protection", "custom_domain", "email_domain", "replicate_backups_to_hyderabad",
                   "snapshot_db_instance_arn"):
        assert not re.search(rf"^\s*{option}\s*=", STAGING, re.M), option


def test_production_options_default_to_staging_behaviour():
    def default(module, var):
        text = (INFRA / "modules" / module / "variables.tf").read_text(encoding="utf-8")
        return re.search(rf'variable "{var}" \{{.*?default\s*=\s*(\S+)', text, re.S).group(1)
    assert default("web", "site_domain") == "null" and default("web", "hsts_preload") == "false"
    assert default("api", "origin_certificate_arn") == "null" and default("api", "autoscaling") == "null"
    assert default("signin", "threat_protection") == "false" and default("signin", "email_domain") == "null"
    assert default("database", "replicate_backups_to_hyderabad") == "false"
    assert default("deploy", "snapshot_db_instance_arn") == "null"


def test_production_uses_https_to_the_api_with_tls_1_2_or_newer():
    https = _block(API, 'resource "aws_lb_listener" "https"')
    assert 'protocol          = "HTTPS"' in https and 'ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"' in https
    assert "count = local.https ? 0 : 1" in _block(API, 'resource "aws_lb_listener" "http"')
    cert = _block(WEB, "viewer_certificate")
    assert '"TLSv1.2_2021"' in cert and '"sni-only"' in cert
    pre = _block(WEB, "lifecycle")
    assert "var.site_domain != null && var.site_certificate_arn != null && var.api_origin_domain != null" in pre


def test_threat_protection_means_the_plus_tier_with_enforcement():
    assert 'user_pool_tier = var.threat_protection ? "PLUS" : "ESSENTIALS"' in POOL
    assert 'advanced_security_mode = "ENFORCED"' in POOL


def test_the_release_snapshot_permission_is_for_this_database_and_release_snapshots_only():
    deploy = (INFRA / "modules" / "deploy" / "main.tf").read_text(encoding="utf-8")
    snap = deploy[deploy.index("SnapshotTheDatabaseBeforeARelease"):]
    assert 'resources = [var.snapshot_db_instance_arn, "arn:aws:rds:${local.region}:${local.account}:snapshot:${var.name}-release-*"]' in snap
    assert "rds:DeleteDBSnapshot" not in deploy and "rds:RestoreDBInstance" not in deploy


def test_the_certificates_are_where_aws_needs_them():
    domain = (INFRA / "modules" / "domain" / "main.tf").read_text(encoding="utf-8")
    for name in ("site", "auth"):
        assert "provider          = aws.us_east_1" in _block(domain, f'resource "aws_acm_certificate" "{name}"'), name
    assert "provider" not in _block(domain, 'resource "aws_acm_certificate" "origin"')


# ---- production (Phase 7 production, P2) -------------------------------------------------------------

PROD = (INFRA / "envs" / "production" / "main.tf").read_text(encoding="utf-8")
PROD_VARS = (INFRA / "envs" / "production" / "variables.tf").read_text(encoding="utf-8")


def test_production_has_its_own_state_and_account_and_real_data_tags():
    assert 'key          = "production/terraform.tfstate"' in PROD
    assert PROD.count("allowed_account_ids = [var.account_id]") == 3
    assert 'data       = "patient-data"' in PROD


def test_production_is_resilient_small():
    db = _block(PROD, 'module "database"')
    for setting in ('instance_class                 = "db.t4g.small"', "multi_az                       = true",
                    "backup_retention_days          = 35", "replicate_backups_to_hyderabad = true"):
        assert setting in db, setting
    net = _block(PROD, 'module "network"')
    assert "one_nat_per_az      = true" in net and '"secretsmanager", "ecr.api", "ecr.dkr", "logs", "sts"' in net
    api = _block(PROD, 'module "api"')
    assert "{ min = 2, max = 4, cpu_target = 60 }" in api
    assert re.search(r'variable "api_count".*?contains\(\[0, 2\], var\.api_count\)', PROD_VARS, re.S)


def test_production_uses_the_company_domain_and_https_everywhere():
    web = _block(PROD, 'module "web"')
    assert 'api_origin_protocol  = "https-only"' in web and "site_certificate_arn = module.domain.site_certificate_arn" in web
    assert 'allowed_countries    = ["IN"]' in web
    assert "origin_certificate_arn = module.domain.origin_certificate_arn" in _block(PROD, 'module "api"')


def test_production_sign_in_has_threat_protection_company_email_and_no_localhost():
    signin = _block(PROD, 'module "signin"')
    assert "threat_protection             = true" in signin
    assert "email_domain                  = var.domain" in signin
    assert 'callback_urls = ["https://${var.domain}/signed-in"]' in signin
    assert 'logout_urls   = ["https://${var.domain}/"]' in signin


def test_production_backups_are_always_locked_and_releases_snapshot_first():
    assert "lock_mode = var.backup_lock_mode" in _block(PROD, 'module "backups"')
    assert re.search(r'variable "backup_lock_mode".*?default\s*=\s*"governance".*?\["governance", "compliance"\]', PROD_VARS, re.S)
    deploy = _block(PROD, 'module "deploy"')
    assert 'github_environment       = "production"' in deploy and "snapshot_db_instance_arn = module.database.arn" in deploy
    assert re.search(r'variable "alert_emails".*?length\(var\.alert_emails\) > 0', PROD_VARS, re.S)
