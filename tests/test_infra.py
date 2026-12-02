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
