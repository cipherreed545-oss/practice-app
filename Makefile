.PHONY: build check test db-start db-stop migrate

# Use the project virtual environment (.venv) when it exists, otherwise the system python3.
PYTHON ?= $(if $(wildcard .venv/bin/python),.venv/bin/python,python3)

build:            ## regenerate schema, form and seed SQL from config/form_config.json
	$(PYTHON) scripts/build.py

check:            ## fail if generated files are stale (used in CI)
	$(PYTHON) scripts/build.py --check

test:             ## needs a running PostgreSQL and PG* variables (see README)
	$(PYTHON) -m pytest -q

db-start:
	bash scripts/pg_local.sh start

db-stop:
	bash scripts/pg_local.sh stop

migrate:          ## apply migrations as the migration role; set PGHOST, PGDATABASE, PGUSER first
	$(PYTHON) scripts/migrate.py
