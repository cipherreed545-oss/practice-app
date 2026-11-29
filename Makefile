.PHONY: build check test db-start db-stop migrate dev-db api

# Use the project virtual environment (.venv) when it exists, otherwise the system python3.
PYTHON ?= $(if $(wildcard .venv/bin/python),$(abspath .venv/bin/python),python3)

build:            ## regenerate schema, form and seed SQL from config/form_config.json
	$(PYTHON) scripts/build.py

check:            ## fail if generated files are stale, and type-check the TypeScript (used in CI)
	$(PYTHON) scripts/build.py --check
	npm run typecheck

test:             ## needs a running PostgreSQL and PG* variables (see README)
	$(PYTHON) -m pytest -q
	PYTHON=$(PYTHON) npm test

db-start:
	bash scripts/pg_local.sh start

db-stop:
	bash scripts/pg_local.sh stop

migrate:          ## apply migrations as the migration role; set PGHOST, PGDATABASE, PGUSER first
	$(PYTHON) scripts/migrate.py

dev-db:           ## rebuild the local practice_dev database with dummy data
	PYTHON=$(PYTHON) bash scripts/dev_db.sh

api:              ## run the API locally (reads .env)
	npm start -w api
