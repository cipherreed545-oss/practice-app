#!/usr/bin/env python3
"""The restore drill (Phase 7.7; docs/security/backups-and-recovery.md section 3), for staging.

Restores the database to a NEW instance at a point 15 minutes ago, checks the copy with the
database task's read-only `drill` and `check` commands, prints what to record (times, the data loss
window), and deletes the copy, even if a check failed. The live database is never touched.

Run by a person, signed in to AWS, from the repository root (the NAT gateway must be on):
  python3 scripts/restore_drill.py
Settings: the same environment variables as scripts/deploy.py (from scripts/github_deploy_settings.sh),
plus DB_INSTANCE (practice-staging), DB_SECURITY_GROUP (the database's security group),
DB_SUBNET_GROUP (practice-staging) and DB_PARAMETER_GROUP (practice-staging-pg16).
"""
from __future__ import annotations
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deploy  # noqa: E402  (the same aws() and settings helpers as a release)
from deploy import aws, fail, setting  # noqa: E402


def drill() -> None:
    source = setting("DB_INSTANCE")
    copy = f"{source}-drill-{datetime.now(timezone.utc):%Y%m%d%H%M}"
    restore_to = datetime.now(timezone.utc) - timedelta(minutes=15)
    latest = aws("rds", "describe-db-instances", "--db-instance-identifier", source)["DBInstances"][0].get("LatestRestorableTime")
    print(f"drill: restoring {source} as of {restore_to:%Y-%m-%d %H:%M} UTC into {copy} (latest restorable: {latest})")
    started = time.monotonic()
    aws("rds", "restore-db-instance-to-point-in-time", "--source-db-instance-identifier", source,
        "--target-db-instance-identifier", copy, "--restore-time", restore_to.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "--db-subnet-group-name", setting("DB_SUBNET_GROUP"), "--vpc-security-group-ids", setting("DB_SECURITY_GROUP"),
        "--db-parameter-group-name", setting("DB_PARAMETER_GROUP"), "--no-publicly-accessible", "--no-multi-az",
        "--no-deletion-protection", "--tags", "Key=purpose,Value=restore-drill")
    try:
        aws("rds", "wait", "db-instance-available", "--db-instance-identifier", copy, parse=False)
        restored = time.monotonic() - started
        host = aws("rds", "describe-db-instances", "--db-instance-identifier", copy)["DBInstances"][0]["Endpoint"]["Address"]
        task = deploy.new_task_version(setting("DB_TASK_FAMILY"), setting("DB_TASK_IMAGE"))
        for command in (["drill"], ["check"]):
            deploy.run_db_task(task, command, environment=[{"name": "DB_HOST", "value": host}])
        print("\nRecord this with the security documents:")
        print(f"  date: {datetime.now(timezone.utc):%Y-%m-%d} (UTC)")
        print(f"  restored to: {restore_to:%Y-%m-%d %H:%M} UTC; latest restorable was {latest}")
        print(f"  time to a working copy: {restored / 60:.0f} minutes (target: 4 hours)")
        print("  checks: drill and check passed (migrations and table sizes above)")
    finally:
        print(f"drill: deleting the copy {copy}")
        aws("rds", "delete-db-instance", "--db-instance-identifier", copy, "--skip-final-snapshot",
            "--delete-automated-backups")


if __name__ == "__main__":
    if sys.argv[1:]:
        fail("usage: restore_drill.py (no arguments; settings come from the environment)")
    drill()
