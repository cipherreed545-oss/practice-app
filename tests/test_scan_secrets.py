"""The secret scan in `make check` finds planted secrets and passes on the real repository."""
import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("scan_secrets", ROOT / "scripts" / "scan_secrets.py")
scan_secrets = importlib.util.module_from_spec(spec)
sys.modules["scan_secrets"] = scan_secrets
spec.loader.exec_module(scan_secrets)

# Made-up examples, split so this file does not trip the scan itself.
PLANTED = {
    "a.ts": "const k = 'AKIA" + "ABCDEFGHIJKLMNOP';",
    "b.md": "-----BEGIN " + "PRIVATE KEY-----",
    "c.ts": "url = 'postgres://app:" + "hunter2hunter2@db/x'",
    "d.sh": "AWS_SECRET_ACCESS_KEY=local" + "0123456789abcdef",
    "e.json": '{"password": "' + 'correcthorse"}',
}


def test_finds_planted_secrets():
    problems = scan_secrets.scan(list(PLANTED), read=lambda p: PLANTED[p])
    assert {p.split(":")[0] for p in problems} == set(PLANTED), problems


def test_refuses_files_that_must_never_be_committed():
    problems = scan_secrets.scan([".env", "api/.env.local", "keys/server.pem", "infra/prod.tfvars"], read=lambda p: "")
    assert len(problems) == 4
    assert scan_secrets.scan([".env.example"], read=lambda p: "PGUSER=postgres") == []


def test_the_repository_is_clean():
    assert scan_secrets.scan(scan_secrets.tracked_files()) == []
