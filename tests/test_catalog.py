"""Guards for future changes: any new table or privilege that weakens isolation fails here."""
import pytest
from conftest import _psql

pytestmark = pytest.mark.usefixtures("db")

EXEMPT = {"schema_migrations"}  # owner-only bookkeeping; the app role has no privileges on it


def q(sql):
    return [r for r in _psql(sql).stdout.splitlines() if r]


def test_every_table_has_forced_row_level_security():
    bad = q("select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace "
            "where n.nspname = 'public' and c.relkind in ('r','p') "
            "and not (c.relrowsecurity and c.relforcerowsecurity) order by 1;")
    assert set(bad) <= EXEMPT, f"tables without forced row-level security: {set(bad) - EXEMPT}"


def test_application_role_is_unprivileged():
    row = q("select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname = 'practice_app';")
    assert row == ["f|f|f|f"], row


def test_migration_role_cannot_bypass_row_level_security():
    assert q("select rolsuper or rolbypassrls from pg_roles where rolname = 'migrator';") == ["f"]


def test_application_role_has_no_delete_or_truncate_anywhere():
    assert q("select table_name, privilege_type from information_schema.role_table_grants "
             "where grantee = 'practice_app' and privilege_type in ('DELETE','TRUNCATE','REFERENCES','TRIGGER');") == []


def test_application_role_has_no_access_to_migration_bookkeeping():
    assert q("select 1 from information_schema.role_table_grants "
             "where grantee = 'practice_app' and table_name = 'schema_migrations';") == []


def test_every_table_has_an_org_or_is_explicitly_shared():
    shared = {"users", "organizations", "schema_versions", "terminology", "schema_migrations", "memberships", "gst_rates"}
    no_org = q("select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace "
               "where n.nspname = 'public' and c.relkind = 'r' and not exists "
               "(select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped);")
    assert set(no_org) <= shared, f"tables with no org_id that are not listed as shared: {set(no_org) - shared}"


def test_owner_only_rules_name_the_owner():
    """Security review F16: a rule meant for the owner must say "only the owner", never "anyone but
    the app", or any role added later (for example for AI datasets) would pass it."""
    import re
    rows = q("select p.tablename, t.tableowner, p.policyname, coalesce(p.qual, ''), coalesce(p.with_check, '') "
             "from pg_policies p join pg_tables t using (schemaname, tablename) where p.schemaname = 'public';")
    assert rows, "no policies found"
    for row in rows:
        table, owner, name, using, check = row.split("|", 4)
        for expr in (using, check):
            assert "<>" not in expr or "practice_app" not in expr, f"{table}.{name} excludes the app role instead of naming the owner: {expr}"
            for m in re.finditer(r"\bCURRENT_USER\b", expr):
                assert expr[m.start():].startswith(f"CURRENT_USER = '{owner}'::name"), \
                    f"{table}.{name} must compare CURRENT_USER with the owner ({owner}): {expr}"
