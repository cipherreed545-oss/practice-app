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
    for root in [INFRA / "bootstrap", INFRA / "envs" / "staging"]:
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
