.PHONY: build check test db-start db-stop migrate

build:            ## regenerate schema, form and seed SQL from config/form_config.json
	python3 scripts/build.py

check:            ## fail if generated files are stale (used in CI)
	python3 scripts/build.py --check

test:             ## needs a running PostgreSQL and PG* variables (see README)
	python3 -m pytest -q

db-start:
	bash scripts/pg_local.sh start

db-stop:
	bash scripts/pg_local.sh stop

migrate:          ## apply migrations as the migration role; set PGHOST, PGDATABASE, PGUSER first
	python3 scripts/migrate.py
