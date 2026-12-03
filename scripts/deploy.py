#!/usr/bin/env python3
"""One release to an AWS environment (Phase 7.6b), run by .github/workflows/deploy-staging.yml.

  deploy.py db         new database task version with DB_TASK_IMAGE; run setup, migrate, check
  deploy.py api        new API task version with API_IMAGE; update the service; wait until it is
                       stable and the load balancer reports every container healthy
  deploy.py web DIR    upload the built web app (index.html never cached), clear CloudFront's cache
  deploy.py snapshot   production: a database snapshot before the release's migrations, named
                       <SNAPSHOT_PREFIX>-<commit>-<time>, and wait until it is complete

A new task version is the latest one with only the image changed, so settings changed in Terraform
are picked up by the next release. Everything goes through the AWS command-line tool (`aws`), signed
in by the workflow; settings come from the environment (GitHub repository variables). Any failure
stops the release with a plain message. Needs only Python's standard library and `aws`.
"""
from __future__ import annotations
import json
import os
import subprocess
import sys
from pathlib import Path

# Fields AWS returns with a task definition but refuses when registering one.
READ_ONLY = {"taskDefinitionArn", "revision", "status", "requiresAttributes", "compatibilities",
             "registeredAt", "registeredBy", "deregisteredAt"}


def fail(message: str) -> None:
    sys.exit(f"release failed: {message}")


def setting(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        fail(f"{name} is not set (a GitHub repository variable; see infra/README.md)")
    return value


def aws(*args: str, parse: bool = True):
    r = subprocess.run(["aws", *args, "--region", setting("AWS_REGION"), "--output", "json"],
                       capture_output=True, text=True)
    if r.returncode != 0:
        fail(f"aws {' '.join(args[:2])}: {r.stderr.strip()}")
    return json.loads(r.stdout) if parse and r.stdout.strip() else r.stdout


def new_task_version(family: str, image: str) -> str:
    """Register the latest version of this task again with a new image; return its ARN."""
    current = aws("ecs", "describe-task-definition", "--task-definition", family)["taskDefinition"]
    spec = {k: v for k, v in current.items() if k not in READ_ONLY}
    if len(spec["containerDefinitions"]) != 1:
        fail(f"{family} should have exactly one container")
    spec["containerDefinitions"][0]["image"] = image
    arn = aws("ecs", "register-task-definition", "--cli-input-json", json.dumps(spec))["taskDefinition"]["taskDefinitionArn"]
    print(f"{family}: new version {arn.rsplit(':', 1)[-1]} with image {image.rsplit('/', 1)[-1]}")
    return arn


def run_db_task(task_arn: str, command: list[str], environment: list[dict] | None = None) -> None:
    """Run the database task with this command and wait; stop the release if it fails.
    `environment` replaces settings for this run only (the restore drill points DB_HOST at a copy)."""
    cluster = setting("ECS_CLUSTER")
    network = {"awsvpcConfiguration": {"subnets": setting("PRIVATE_SUBNETS").split(","),
                                       "securityGroups": [setting("DB_TASK_SECURITY_GROUP")], "assignPublicIp": "DISABLED"}}
    container = {"name": "db-task", "command": command}
    if environment:
        container["environment"] = environment
    overrides = {"containerOverrides": [container]}
    started = aws("ecs", "run-task", "--cluster", cluster, "--launch-type", "FARGATE", "--task-definition", task_arn,
                  "--network-configuration", json.dumps(network), "--overrides", json.dumps(overrides))
    if started.get("failures") or not started.get("tasks"):
        fail(f"database task {command[0]} did not start: {started.get('failures')}")
    task = started["tasks"][0]["taskArn"]
    aws("ecs", "wait", "tasks-stopped", "--cluster", cluster, "--tasks", task, parse=False)
    container = aws("ecs", "describe-tasks", "--cluster", cluster, "--tasks", task)["tasks"][0]["containers"][0]
    events = aws("logs", "get-log-events", "--log-group-name", setting("DB_TASK_LOG_GROUP"),
                 "--log-stream-name", f"db-task/db-task/{task.rsplit('/', 1)[-1]}")
    for e in events.get("events", []):
        print(f"  {e['message']}")
    if container.get("exitCode") != 0:
        fail(f"database task {command[0]} ended with {container.get('exitCode')}: {container.get('reason', 'see its log above')}")


def release_db() -> None:
    task = new_task_version(setting("DB_TASK_FAMILY"), setting("DB_TASK_IMAGE"))
    for command in (["setup"], ["migrate"], ["check"]):
        run_db_task(task, command)
    print("database: set up, migrated and checked")


def release_api() -> None:
    cluster, service = setting("ECS_CLUSTER"), setting("API_SERVICE")
    task = new_task_version(setting("API_TASK_FAMILY"), setting("API_IMAGE"))
    aws("ecs", "update-service", "--cluster", cluster, "--service", service, "--task-definition", task)
    aws("ecs", "wait", "services-stable", "--cluster", cluster, "--services", service, parse=False)
    svc = aws("ecs", "describe-services", "--cluster", cluster, "--services", service)["services"][0]
    if svc["desiredCount"] == 0:
        print("api: updated; 0 containers are running (paused, or the database is not set up yet)")
        return
    target_group = svc["loadBalancers"][0]["targetGroupArn"]
    health = aws("elbv2", "describe-target-health", "--target-group-arn", target_group)["TargetHealthDescriptions"]
    states = [h["TargetHealth"]["State"] for h in health]
    if not states or any(s != "healthy" for s in states):
        fail(f"the API is not healthy behind the load balancer: {states}")
    print(f"api: {len(states)} healthy container(s) on the new version")


def release_web(dist: str) -> None:
    folder = Path(dist)
    if not (folder / "index.html").is_file():
        fail(f"{dist} has no index.html (build the web app first)")
    bucket = f"s3://{setting('WEB_BUCKET')}"
    # File names of built assets change with their content, so they can be cached for a year;
    # index.html must always be fetched fresh, or people would keep an old version.
    aws("s3", "sync", str(folder), bucket, "--delete", "--exclude", "index.html",
        "--cache-control", "public, max-age=31536000, immutable", parse=False)
    aws("s3", "cp", str(folder / "index.html"), f"{bucket}/index.html", "--cache-control", "no-cache", parse=False)
    aws("cloudfront", "create-invalidation", "--distribution-id", setting("CF_DISTRIBUTION_ID"), "--paths", "/index.html", "/")
    print("web: uploaded; CloudFront's copy of index.html cleared")


def release_snapshot() -> None:
    from datetime import datetime, timezone
    commit = setting("COMMIT")[:12]
    name = f"{setting('SNAPSHOT_PREFIX')}-{commit}-{datetime.now(timezone.utc):%Y%m%d%H%M%S}"
    aws("rds", "create-db-snapshot", "--db-instance-identifier", setting("DB_INSTANCE"),
        "--db-snapshot-identifier", name, "--tags", f"Key=release,Value={commit}")
    aws("rds", "wait", "db-snapshot-available", "--db-snapshot-identifier", name, parse=False)
    print(f"snapshot: {name} is complete; the release can go ahead")


def main(argv: list[str]) -> None:
    if argv == ["snapshot"]:
        release_snapshot()
    elif argv == ["db"]:
        release_db()
    elif argv == ["api"]:
        release_api()
    elif len(argv) == 2 and argv[0] == "web":
        release_web(argv[1])
    else:
        fail("usage: deploy.py snapshot | db | api | web DIST_DIR")


if __name__ == "__main__":
    main(sys.argv[1:])
