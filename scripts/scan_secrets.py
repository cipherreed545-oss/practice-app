#!/usr/bin/env python3
"""Fail if any file tracked by Git looks like it contains a secret (CLAUDE.md rule 3).

Looks for: AWS access keys and secret keys, private keys, passwords inside database addresses,
the random keys made by scripts/storage_local.sh, password assignments, and files that should never
be committed (.env, key files). Known harmless lines (the throwaway local Postgres password
"postgres" in docker-compose and the README) are allowed explicitly below.

Usage: python3 scripts/scan_secrets.py   (part of `make check`)
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

PATTERNS = {
    "AWS access key id": re.compile(r"\b(AKIA|ASIA)[0-9A-Z]{16}\b"),
    "AWS secret access key": re.compile(r"aws_secret_access_key\s*[=:]\s*['\"]?[A-Za-z0-9/+]{40}", re.I),
    "private key": re.compile(r"-----BEGIN (RSA |EC |OPENSSH |DSA |)PRIVATE KEY-----"),
    "password in a database address": re.compile(r"postgres(ql)?://[^\s:/@]+:[^\s@/]+@"),
    "local storage key": re.compile(r"\blocal[0-9a-f]{16}\b"),
    "password value": re.compile(r"(password|passwd|secret)[\"']?\s*[=:]\s*[\"'][^\"'\s]{8,}[\"']", re.I),
}
FORBIDDEN_FILES = re.compile(r"(^|/)(\.env(\..+)?|.*\.pem|.*\.key|id_rsa|.*\.tfvars|.*\.tfstate)$")
# The RDS certificate bundle is AWS's public certificates (no keys); tests/test_infra.py checks that.
ALLOWED_FILES = {".env.example", "api/certs/rds-global-bundle.pem"}
# (file, text) pairs that are known and harmless.
ALLOWED_LINES = [
    ("docker-compose.yml", "POSTGRES_PASSWORD: postgres"),
    ("README.md", "PGPASSWORD=postgres"),
    ("scripts/scan_secrets.py", ""),   # this file describes the patterns
]


def tracked_files():
    out = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    return [f for f in out.splitlines() if f]


def allowed(path, line):
    return any(path == f and text in line for f, text in ALLOWED_LINES)


def scan(paths, read=lambda p: (ROOT / p).read_text(encoding="utf-8", errors="ignore")):
    problems = []
    for path in paths:
        if FORBIDDEN_FILES.search(path) and path not in ALLOWED_FILES:
            problems.append(f"{path}: this kind of file must never be committed")
            continue
        if path.endswith((".png", ".jpg", ".jpeg", ".webp", ".ico")) or path == "package-lock.json":
            continue
        for n, line in enumerate(read(path).splitlines(), 1):
            for name, pattern in PATTERNS.items():
                if pattern.search(line) and not allowed(path, line):
                    problems.append(f"{path}:{n}: looks like a {name}")
    return problems


def main():
    problems = scan(tracked_files())
    if problems:
        print("Possible secrets in files tracked by Git:\n  " + "\n  ".join(problems))
        print("Remove them (and rotate any real secret), or add a harmless line to ALLOWED_LINES.")
        return 1
    print("No secrets found in tracked files.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
