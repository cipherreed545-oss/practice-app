#!/usr/bin/env python3
"""Build generated files from the single source of truth: config/form_config.json.

Outputs (in generated/):
  visit_schema.json         JSON Schema (draft 2020-12) used to validate every saved visit
  form_standalone.html      Browser-only form (no server; for demos and operator trials)
  seed_schema_version.sql   SQL that registers this schema version in the database

Usage:
  python3 scripts/build.py           write the files
  python3 scripts/build.py --check   exit 1 if the files on disk are out of date (used in CI)

Standard library only, so it runs anywhere Python 3.9+ is installed.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config" / "form_config.json"
TEMPLATE = ROOT / "web" / "form_template.html"
OUT = ROOT / "generated"

FIELD_TYPES = {"text", "textarea", "number", "date", "select", "multi", "rows"}


def validate_config(c):
    """Return a list of problems with the config. Empty list means valid."""
    errs = []
    if not isinstance(c.get("version"), str) or not c["version"]:
        errs.append("version must be a non-empty string")
    secs = c.get("sections")
    if not isinstance(secs, list) or not secs:
        return errs + ["sections must be a non-empty list"]
    sec_ids = [s.get("id") for s in secs]
    for d in {x for x in sec_ids if sec_ids.count(x) > 1}:
        errs.append(f"duplicate section id: {d}")
    visit_ids = []

    def check_field(f, where):
        t = f.get("type")
        if not f.get("id"):
            errs.append(f"{where}: field without id")
            return
        w = f"{where}.{f['id']}"
        if t not in FIELD_TYPES:
            errs.append(f"{w}: unknown type {t!r}")
            return
        if not f.get("label"):
            errs.append(f"{w}: missing label")
        if t in ("select", "multi"):
            o = f.get("options")
            if not o:
                errs.append(f"{w}: needs options")
            elif len(set(o)) != len(o):
                errs.append(f"{w}: duplicate options")
        if t == "number" and "min" in f and "max" in f and f["min"] > f["max"]:
            errs.append(f"{w}: min is greater than max")
        if t == "rows":
            cols = f.get("cols") or []
            if not cols:
                errs.append(f"{w}: rows needs cols")
            ids = [c.get("id") for c in cols]
            if len(set(ids)) != len(ids):
                errs.append(f"{w}: duplicate column ids")
            for c in cols:
                if c.get("type") == "rows":
                    errs.append(f"{w}: nested rows are not supported")
                else:
                    check_field(c, w)

    for s in secs:
        ids = [f.get("id") for f in s.get("fields", [])]
        for d in {x for x in ids if ids.count(x) > 1}:
            errs.append(f"{s.get('id')}: duplicate field id {d}")
        for f in s.get("fields", []):
            check_field(f, s.get("id", "?"))
        if s.get("id") == "visit":
            visit_ids = ids
    for v in visit_ids:
        if v in sec_ids:
            errs.append(f"visit field id {v!r} collides with a section id")
    required = {"patient_id", "visit_date", "visit_type"}
    if not required <= set(visit_ids):
        errs.append("visit section must contain patient_id, visit_date and visit_type")
    return errs


def prop(f):
    t = f["type"]
    req = bool(f.get("required"))
    d = {"title": f["label"]}
    if t == "select":
        d.update(type="string", enum=list(f["options"])) if req else d.update(
            type=["string", "null"], enum=list(f["options"]) + [None])
    elif t == "multi":
        d.update(type="array", items={"enum": list(f["options"])}, uniqueItems=True)
    elif t == "number":
        d.update(type="number" if req else ["number", "null"])
        if "min" in f:
            d["minimum"] = f["min"]
        if "max" in f:
            d["maximum"] = f["max"]
    elif t == "date":
        d.update(type="string", format="date")
    elif t == "rows":
        props = {c["id"]: prop(c) for c in f["cols"]}
        d.update(type="array", items={"type": "object", "properties": props, "additionalProperties": False})
    else:  # text, textarea
        if req:
            d.update(type="string", minLength=1)
        else:
            d.update(type=["string", "null"])
    return d


def build_schema(c):
    props = {"schema_version": {"const": c["version"]}}
    required = ["schema_version"]
    for s in c["sections"]:
        p = {f["id"]: prop(f) for f in s["fields"]}
        if s["id"] == "visit":
            props.update(p)
            required += [f["id"] for f in s["fields"] if f.get("required")]
        else:
            props[s["id"]] = {"type": "object", "title": s["title"], "properties": p,
                              "additionalProperties": False}
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": c["title"],
        "description": ("One record is one visit. Group visits by patient_id. Baseline sections are "
                        "present on first visits only. GENERATED from config/form_config.json; do not edit."),
        "type": "object",
        "required": required,
        "properties": props,
        "additionalProperties": False,
    }


def dumps(o, indent=1):
    return json.dumps(o, indent=indent, ensure_ascii=False) + "\n"


def build_all():
    c = json.loads(CONFIG.read_text(encoding="utf-8"))
    errs = validate_config(c)
    if errs:
        raise SystemExit("Config problems:\n  - " + "\n  - ".join(errs))
    schema_text = dumps(build_schema(c))
    cfg_js = json.dumps(c, ensure_ascii=False).replace("</", "<\\/")
    html = TEMPLATE.read_text(encoding="utf-8").replace("__CONFIG__", cfg_js)
    tag = "$schema_json$"
    assert tag not in schema_text
    seed = (f"-- GENERATED by scripts/build.py. Registers schema version {c['version']}.\n"
            f"insert into schema_versions(version, schema) values ('{c['version']}', {tag}{schema_text.strip()}{tag}::jsonb)\n"
            f"on conflict (version) do nothing;\n")
    return {"visit_schema.json": schema_text, "form_standalone.html": html, "seed_schema_version.sql": seed}


def main():
    files = build_all()
    if "--check" in sys.argv:
        stale = [n for n, t in files.items()
                 if not (OUT / n).exists() or (OUT / n).read_text(encoding="utf-8") != t]
        if stale:
            print("Out of date: " + ", ".join(stale) + "\nRun: make build")
            return 1
        print("Generated files are up to date.")
        return 0
    OUT.mkdir(exist_ok=True)
    for n, t in files.items():
        (OUT / n).write_text(t, encoding="utf-8")
        print("wrote", (OUT / n).relative_to(ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
