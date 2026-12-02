.PHONY: build check infra-check test e2e db-start db-stop storage-start storage-stop migrate dev-db api web release-form node-version

# Use the project virtual environment (.venv) when it exists, otherwise the system python3.
PYTHON ?= $(if $(wildcard .venv/bin/python),$(abspath .venv/bin/python),python3)

build:            ## regenerate schema, form and seed SQL from config/form_config.json
	$(PYTHON) scripts/build.py

release-form:     ## freeze the current form version (only once practitioners have reviewed it)
	$(PYTHON) scripts/build.py --release

node-version:     ## the TypeScript code needs Node 24 or newer (see .nvmrc)
	@node scripts/check_node.mjs

check: node-version   ## stale generated files, TypeScript types, secrets in Git, known-vulnerable packages
	$(PYTHON) scripts/build.py --check
	npm run typecheck
	$(PYTHON) scripts/scan_secrets.py
	npm audit --audit-level=high

infra-check:      ## Terraform in infra/: format, validate, security checks (no AWS access; needs terraform and requirements-infra.txt)
	PYTHON=$(PYTHON) bash scripts/infra_check.sh

test: node-version    ## needs a running PostgreSQL and PG* variables (see README)
	$(PYTHON) -m pytest -q
	PYTHON=$(PYTHON) npm test

db-start:
	bash scripts/pg_local.sh start

db-stop:
	bash scripts/pg_local.sh stop

storage-start:    ## local scan storage (SeaweedFS, S3 interface) on 127.0.0.1:18333
	bash scripts/storage_local.sh start

storage-stop:
	bash scripts/storage_local.sh stop

migrate:          ## apply migrations as the migration role; set PGHOST, PGDATABASE, PGUSER first
	$(PYTHON) scripts/migrate.py

e2e: node-version     ## browser test of the whole app (own database practice_e2e, ports 3100 and 5174)
	PYTHON=$(PYTHON) npm run e2e

dev-db:           ## rebuild the local practice_dev database with dummy data
	PYTHON=$(PYTHON) bash scripts/dev_db.sh

api:              ## run the API locally (reads .env)
	npm start -w api

web:              ## run the web app locally on http://127.0.0.1:5173 (needs `make api` running)
	npm run dev -w frontend
