# The database task's image ("migrations image"), for the one-off ECS task in AWS (Phase 7.6):
# set up roles, run migrations, create a practice. Build from the repository root:
#   docker build -f db/Dockerfile -t practice-db-task .
# Holds the SQL, the two scripts, the form version to register and AWS's public RDS certificates;
# no patient data, no settings, no passwords (those come from Secrets Manager at run time).
# Official Python image (Debian 13 slim), pinned by digest; the PostgreSQL client from Debian.
FROM python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends postgresql-client \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY db/bootstrap.sql db/bootstrap.sql
COPY db/migrations db/migrations
COPY generated/seed_schema_version.sql generated/seed_schema_version.sql
COPY scripts/migrate.py scripts/aws_db_task.py scripts/
COPY api/certs/rds-global-bundle.pem certs/rds-global-bundle.pem
ENV DB_SSLMODE=verify-full \
    DB_SSLROOTCERT=/app/certs/rds-global-bundle.pem \
    PYTHONDONTWRITEBYTECODE=1
USER nobody
ENTRYPOINT ["python", "-I", "/app/scripts/aws_db_task.py"]
