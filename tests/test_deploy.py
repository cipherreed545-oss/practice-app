"""The release script (scripts/deploy.py), run against a fake `aws` command that records every call
and answers like AWS would. No AWS account is involved."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

FAKE_AWS = r'''#!/usr/bin/env python3
import json, os, sys
args = [a for a in sys.argv[1:]]
with open(os.environ["FAKE_AWS_LOG"], "a") as f:
    f.write(json.dumps(args) + "\n")
state = json.loads(os.environ.get("FAKE_AWS_STATE", "{}"))
cmd = " ".join(args[:2])
if cmd == "ecs describe-task-definition":
    family = args[args.index("--task-definition") + 1]
    print(json.dumps({"taskDefinition": {
        "taskDefinitionArn": f"arn:aws:ecs:x:1:task-definition/{family}:4", "revision": 4, "status": "ACTIVE",
        "registeredAt": "2026-12-01", "compatibilities": ["FARGATE"], "requiresAttributes": [], "family": family,
        "cpu": "256", "memory": "512", "containerDefinitions": [{"name": "c", "image": "old:tag", "environment": []}]}}))
elif cmd == "ecs register-task-definition":
    spec = json.loads(args[args.index("--cli-input-json") + 1])
    print(json.dumps({"taskDefinition": {"taskDefinitionArn": f"arn:aws:ecs:x:1:task-definition/{spec['family']}:5"}}))
elif cmd == "ecs run-task":
    command = json.loads(args[args.index("--overrides") + 1])["containerOverrides"][0]["command"][0]
    print(json.dumps({"tasks": [{"taskArn": f"arn:aws:ecs:x:1:task/c/task-{command}"}], "failures": []}))
elif cmd == "ecs describe-tasks":
    task = args[args.index("--tasks") + 1].rsplit("-", 1)[-1]
    code = state.get("exit", {}).get(task, 0)
    print(json.dumps({"tasks": [{"containers": [{"exitCode": code}]}]}))
elif cmd == "logs get-log-events":
    print(json.dumps({"events": [{"message": "a line from the task"}]}))
elif cmd == "ecs describe-services":
    print(json.dumps({"services": [{"desiredCount": state.get("desired", 1), "loadBalancers": [{"targetGroupArn": "arn:tg"}]}]}))
elif cmd == "rds describe-db-instances":
    print(json.dumps({"DBInstances": [{"LatestRestorableTime": "2026-12-03T10:00:00Z", "Endpoint": {"Address": "copy.example.internal"}}]}))
elif cmd == "elbv2 describe-target-health":
    print(json.dumps({"TargetHealthDescriptions": [{"TargetHealth": {"State": s}} for s in state.get("health", ["healthy"])]}))
else:
    print("{}")
'''

SETTINGS = {
    "AWS_REGION": "ap-south-1", "ECS_CLUSTER": "practice-staging", "API_SERVICE": "api",
    "API_TASK_FAMILY": "practice-staging-api", "DB_TASK_FAMILY": "practice-staging-db-task",
    "DB_TASK_SECURITY_GROUP": "sg-1", "DB_TASK_LOG_GROUP": "/practice-staging/db-task", "PRIVATE_SUBNETS": "subnet-a,subnet-b",
    "WEB_BUCKET": "practice-web-staging-000000000000", "CF_DISTRIBUTION_ID": "E123",
    "API_IMAGE": "repo/api:abc123", "DB_TASK_IMAGE": "repo/db-task:abc123",
}


@pytest.fixture
def fake(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "aws").write_text(FAKE_AWS)
    (bin_dir / "aws").chmod(0o755)
    log = tmp_path / "calls.jsonl"

    def run(*args, state=None, **overrides):
        log.write_text("")
        env = dict(os.environ, PATH=f"{bin_dir}:{os.environ['PATH']}", FAKE_AWS_LOG=str(log),
                   FAKE_AWS_STATE=json.dumps(state or {}), **SETTINGS)
        env.update(overrides)
        r = subprocess.run([sys.executable, "-I", str(ROOT / "scripts" / "deploy.py"), *args], capture_output=True, text=True, env=env)
        calls = [json.loads(line) for line in log.read_text().splitlines()]
        return r, calls
    return run


def test_db_registers_the_new_image_then_runs_setup_migrate_check(fake):
    r, calls = fake("db")
    assert r.returncode == 0, r.stderr
    register = next(c for c in calls if c[:2] == ["ecs", "register-task-definition"])
    spec = json.loads(register[register.index("--cli-input-json") + 1])
    assert spec["containerDefinitions"][0]["image"] == "repo/db-task:abc123"
    assert not {"taskDefinitionArn", "revision", "status", "registeredAt", "compatibilities", "requiresAttributes"} & set(spec)
    runs = [json.loads(c[c.index("--overrides") + 1])["containerOverrides"][0]["command"] for c in calls if c[:2] == ["ecs", "run-task"]]
    assert runs == [["setup"], ["migrate"], ["check"]]
    run = next(c for c in calls if c[:2] == ["ecs", "run-task"])
    network = json.loads(run[run.index("--network-configuration") + 1])["awsvpcConfiguration"]
    assert network == {"subnets": ["subnet-a", "subnet-b"], "securityGroups": ["sg-1"], "assignPublicIp": "DISABLED"}
    assert "a line from the task" in r.stdout


def test_db_stops_at_the_first_failing_step(fake):
    r, calls = fake("db", state={"exit": {"migrate": 1}})
    assert r.returncode != 0 and "database task migrate ended with 1" in r.stderr
    runs = [c for c in calls if c[:2] == ["ecs", "run-task"]]
    assert len(runs) == 2   # setup, migrate; never check


def test_api_points_the_service_at_the_new_version_and_insists_on_health(fake):
    r, calls = fake("api")
    assert r.returncode == 0, r.stderr
    update = next(c for c in calls if c[:2] == ["ecs", "update-service"])
    assert update[update.index("--task-definition") + 1].endswith("practice-staging-api:5")
    assert any(c[:3] == ["ecs", "wait", "services-stable"] for c in calls)
    r, _ = fake("api", state={"health": ["healthy", "unhealthy"]})
    assert r.returncode != 0 and "not healthy" in r.stderr
    r, _ = fake("api", state={"desired": 0})
    assert r.returncode == 0 and "0 containers are running" in r.stdout


def test_web_uploads_with_index_html_never_cached_and_clears_cloudfront(fake, tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html></html>")
    r, calls = fake("web", str(dist))
    assert r.returncode == 0, r.stderr
    sync = next(c for c in calls if c[:2] == ["s3", "sync"])
    assert "--delete" in sync and sync[sync.index("--exclude") + 1] == "index.html"
    copy = next(c for c in calls if c[:2] == ["s3", "cp"])
    assert copy[copy.index("--cache-control") + 1] == "no-cache"
    assert any(c[:2] == ["cloudfront", "create-invalidation"] and "E123" in c for c in calls)
    r, _ = fake("web", str(tmp_path / "missing"))
    assert r.returncode != 0 and "no index.html" in r.stderr


def test_missing_settings_and_unknown_steps_are_refused_plainly(fake):
    r, calls = fake("db", DB_TASK_IMAGE="")
    assert r.returncode != 0 and "DB_TASK_IMAGE is not set" in r.stderr
    r, _ = fake("everything")
    assert r.returncode != 0 and "usage:" in r.stderr


# ---- the workflow and the deploy role --------------------------------------------------------------

WORKFLOW = (ROOT / ".github" / "workflows" / "deploy-staging.yml").read_text(encoding="utf-8")


def test_the_workflow_does_nothing_until_aws_exists_and_only_after_green_checks():
    assert "vars.AWS_DEPLOY_ROLE_ARN != ''" in WORKFLOW
    assert "github.event.workflow_run.conclusion == 'success'" in WORKFLOW
    assert "branches: [main]" in WORKFLOW
    assert "environment: staging" in WORKFLOW


def test_the_workflow_uses_no_stored_keys_and_pins_every_action():
    assert "id-token: write" in WORKFLOW
    assert "secrets." not in WORKFLOW and "aws-access-key-id" not in WORKFLOW
    for line in WORKFLOW.splitlines():
        if line.strip().startswith(("- uses:", "uses:")):
            ref = line.split("@", 1)[1].split()[0]
            assert len(ref) == 40, f"not pinned to a commit: {line.strip()}"


def test_aws_accepts_the_workflow_only_from_this_repository_staging_environment():
    tf = (ROOT / "infra" / "modules" / "deploy" / "main.tf").read_text(encoding="utf-8")
    assert '"repo:${var.github_repository}:environment:${var.github_environment}"' in tf
    assert 'variable = "token.actions.githubusercontent.com:aud"' in tf
    # The deploy role never reads passwords, scan images or the database; in production it may only
    # snapshot the database before a release.
    assert "secretsmanager:" not in tf and "s3:GetObject" not in tf
    import re as _re
    assert set(_re.findall(r'"(rds:[A-Za-z]+)"', tf)) == {"rds:CreateDBSnapshot", "rds:AddTagsToResource", "rds:DescribeDBSnapshots"}
    staging = (ROOT / "infra" / "envs" / "staging" / "main.tf").read_text(encoding="utf-8")
    import re
    assert re.search(r'github_environment\s*=\s*"staging"', staging)


# ---- the restore drill (step 7.7) -------------------------------------------------------------------

DRILL = {"DB_INSTANCE": "practice-staging", "DB_SECURITY_GROUP": "sg-db", "DB_SUBNET_GROUP": "practice-staging",
         "DB_PARAMETER_GROUP": "practice-staging-pg16"}


def run_drill(fake_dir, tmp_path, state=None):
    bin_dir = tmp_path / "bin"
    log = tmp_path / "calls.jsonl"
    log.write_text("")
    env = dict(os.environ, PATH=f"{bin_dir}:{os.environ['PATH']}", FAKE_AWS_LOG=str(log),
               FAKE_AWS_STATE=json.dumps(state or {}), **SETTINGS, **DRILL)
    r = subprocess.run([sys.executable, "-I", str(ROOT / "scripts" / "restore_drill.py")], capture_output=True, text=True, env=env)
    return r, [json.loads(line) for line in log.read_text().splitlines()]


def test_the_drill_restores_a_new_copy_checks_it_read_only_and_deletes_it(fake, tmp_path):
    r, calls = run_drill(fake, tmp_path)
    assert r.returncode == 0, r.stderr
    restore = next(c for c in calls if c[:2] == ["rds", "restore-db-instance-to-point-in-time"])
    target = restore[restore.index("--target-db-instance-identifier") + 1]
    assert target.startswith("practice-staging-drill-") and restore[restore.index("--source-db-instance-identifier") + 1] == "practice-staging"
    assert "--no-publicly-accessible" in restore
    runs = [json.loads(c[c.index("--overrides") + 1])["containerOverrides"][0] for c in calls if c[:2] == ["ecs", "run-task"]]
    assert [x["command"] for x in runs] == [["drill"], ["check"]]
    assert all(x["environment"] == [{"name": "DB_HOST", "value": "copy.example.internal"}] for x in runs)
    delete = next(c for c in calls if c[:2] == ["rds", "delete-db-instance"])
    assert delete[delete.index("--db-instance-identifier") + 1] == target
    # The live database is only described and restored from; nothing else is done to it.
    live = [c[:2] for c in calls if c[0] == "rds" and "--db-instance-identifier" in c
            and c[c.index("--db-instance-identifier") + 1] == "practice-staging"]
    assert set(map(tuple, live)) == {("rds", "describe-db-instances")}
    assert "Record this with the security documents" in r.stdout


def test_the_copy_is_deleted_even_when_a_check_fails(fake, tmp_path):
    r, calls = run_drill(fake, tmp_path, state={"exit": {"drill": 1}})
    assert r.returncode != 0
    assert any(c[:2] == ["rds", "delete-db-instance"] for c in calls)


# ---- production releases (Phase 7 production, P3) -----------------------------------------------------

PROD_WORKFLOW = (ROOT / ".github" / "workflows" / "deploy-production.yml").read_text(encoding="utf-8")


def test_production_snapshots_the_database_named_after_the_release(fake):
    r, calls = fake("snapshot", COMMIT="0123456789abcdef0123456789abcdef01234567", DB_INSTANCE="practice-prod",
                    SNAPSHOT_PREFIX="practice-prod-release")
    assert r.returncode == 0, r.stderr
    create = next(c for c in calls if c[:2] == ["rds", "create-db-snapshot"])
    name = create[create.index("--db-snapshot-identifier") + 1]
    assert name.startswith("practice-prod-release-0123456789ab-")
    assert create[create.index("--db-instance-identifier") + 1] == "practice-prod"
    assert any(c[:3] == ["rds", "wait", "db-snapshot-available"] and name in c for c in calls)


def test_production_releases_only_when_started_by_hand():
    on = PROD_WORKFLOW[PROD_WORKFLOW.index("\non:"):PROD_WORKFLOW.index("\npermissions:")]
    assert "workflow_dispatch:" in on
    for trigger in ("push:", "pull_request", "workflow_run", "schedule"):
        assert trigger not in on, trigger


def test_production_checks_the_commit_before_any_aws_access():
    checks = PROD_WORKFLOW[PROD_WORKFLOW.index("  checks:"):PROD_WORKFLOW.index("  release:")]
    assert '"release to production"' in checks
    assert "git merge-base --is-ancestor" in checks
    assert "--workflow CI" in checks and '--workflow "Deploy to staging"' in checks
    assert "id-token" not in checks and "aws-actions" not in checks
    release = PROD_WORKFLOW[PROD_WORKFLOW.index("  release:"):]
    assert "needs: checks" in release and "environment: production" in release and "id-token: write" in release


def test_production_takes_the_snapshot_before_the_migrations_and_uses_its_own_settings():
    release = PROD_WORKFLOW[PROD_WORKFLOW.index("  release:"):]
    assert release.index("deploy.py snapshot") < release.index("deploy.py db") < release.index("deploy.py api")
    assert "vars.PROD_AWS_DEPLOY_ROLE_ARN" in release
    assert not re.search(r"vars\.(?!PROD_)", release), "production must use only PROD_ settings"
    assert "secrets." not in PROD_WORKFLOW
    for line in PROD_WORKFLOW.splitlines():
        if line.strip().startswith(("- uses:", "uses:")):
            assert len(line.split("@", 1)[1].split()[0]) == 40, line
