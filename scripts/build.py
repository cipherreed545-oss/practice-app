#!/usr/bin/env python3
"""Build generated files from the single source of truth: config/form_config.json.

Outputs (in generated/):
  visit_schema.json         JSON Schema (draft 2020-12) used to validate every saved visit
  form_standalone.html      Browser-only form (no server; for demos and operator trials)
  seed_schema_version.sql   SQL that registers this schema version in the database
  versions/<version>/       A kept copy of each version's config and schema, so visits saved under
                            an old version can always be shown and checked with their own fields

Options are stored as codes: {"code": "follow_up", "label_en": "Follow-up", "label_mr": "..."}.
Saved records hold the code; labels can be reworded without touching them.

A version is "released" once versions/<version>/RELEASED exists (make release-form). After that:
  - that version's files can never change: put changes in a new version number;
  - every later config must keep each of its sections, fields (same type) and option codes.
    Options that are no longer offered get "retired": true instead of being removed.

Usage:
  python3 scripts/build.py             write the files
  python3 scripts/build.py --check     exit 1 if the files on disk are out of date (used in CI)
  python3 scripts/build.py --release   mark the current version as released (freezes it)

Standard library only, so it runs anywhere Python 3.9+ is installed.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config" / "form_config.json"
TEMPLATE = ROOT / "web" / "form_template.html"
OUT = ROOT / "generated"
VERSIONS = OUT / "versions"
RELEASED = "RELEASED"
CODE = re.compile(r"^[a-z][a-z0-9_]*$")
VISIT_TYPES = {"first_visit", "follow_up"}

FIELD_TYPES = {"text", "textarea", "number", "date", "select", "multi", "rows", "term"}
# Codes from the shared vocabulary (terminology table). The database checks them at these places only
# (migration 015), so a term field must sit exactly here.
TERM_PLACES = {"diagnosis": "assessment.diagnosis_codes"}
TERM_CODE = "^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$"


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
            else:
                errs.extend(check_options(o, w))
        if t == "number" and "min" in f and "max" in f and f["min"] > f["max"]:
            errs.append(f"{w}: min is greater than max")
        if t == "term" and TERM_PLACES.get(f.get("term_kind")) != w:
            errs.append(f"{w}: a term field needs a term_kind the database checks here ({TERM_PLACES})")
        if "whole" in f and (t != "number" or f["whole"] is not True):
            errs.append(f"{w}: whole may only be true, on a number")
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
    else:
        vt = next(f for f in next(s for s in secs if s.get("id") == "visit")["fields"] if f.get("id") == "visit_type")
        vt_codes = {o.get("code") for o in vt.get("options") or [] if isinstance(o, dict)}
        if vt_codes != VISIT_TYPES:
            # The database only accepts these two codes (visits.visit_type check constraint).
            errs.append(f"visit_type options must be exactly {sorted(VISIT_TYPES)}")
    return errs


def check_options(options, where):
    errs = []
    codes = []
    for o in options:
        if not isinstance(o, dict):
            errs.append(f"{where}: option {o!r} must be an object with code, label_en and label_mr")
            continue
        code = o.get("code")
        if not isinstance(code, str) or not CODE.match(code):
            errs.append(f"{where}: option code {code!r} must be lower case letters, digits and _ (starting with a letter)")
        codes.append(code)
        if not isinstance(o.get("label_en"), str) or not o["label_en"].strip():
            errs.append(f"{where}.{code}: missing label_en")
        if not isinstance(o.get("label_mr"), str) or not o["label_mr"].strip():
            errs.append(f"{where}.{code}: missing label_mr")
        extra = set(o) - {"code", "label_en", "label_mr", "retired"}
        if extra:
            errs.append(f"{where}.{code}: unknown option keys {sorted(extra)}")
        if "retired" in o and not isinstance(o["retired"], bool):
            errs.append(f"{where}.{code}: retired must be true or false")
    for d in sorted({c for c in codes if codes.count(c) > 1 and isinstance(c, str)}):
        errs.append(f"{where}: duplicate option code {d}")
    if options and all(isinstance(o, dict) and o.get("retired") for o in options):
        errs.append(f"{where}: every option is retired")
    return errs


def codes_of(f):
    # Retired options stay valid, so records saved before they were retired still pass.
    return [o["code"] for o in f["options"]]


def prop(f):
    t = f["type"]
    req = bool(f.get("required"))
    d = {"title": f["label"]}
    if t == "select":
        d.update(type="string", enum=codes_of(f)) if req else d.update(
            type=["string", "null"], enum=codes_of(f) + [None])
    elif t == "term":
        d.update(type="array", items={"type": "string", "pattern": TERM_CODE}, uniqueItems=True, maxItems=10)
    elif t == "multi":
        d.update(type="array", items={"enum": codes_of(f)}, uniqueItems=True)
    elif t == "number":
        kind = "integer" if f.get("whole") else "number"   # whole numbers only, such as a 0 to 10 score
        d.update(type=kind if req else [kind, "null"])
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
    schema = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": c["title"],
        "description": ("One record is one visit. Group visits by patient_id. Baseline sections are "
                        "present on first visits only. GENERATED from config/form_config.json; do not edit."),
        "type": "object",
        "required": required,
        "properties": props,
        "additionalProperties": False,
    }
    first_only = [s["id"] for s in c["sections"] if s.get("first_only")]
    if first_only:
        # Baseline sections belong to first visits: a follow-up may not carry them.
        schema["if"] = {"required": ["visit_type"], "properties": {"visit_type": {"const": "follow_up"}}}
        schema["then"] = {"properties": {sid: False for sid in first_only}}
    return schema


def dumps(o, indent=1):
    return json.dumps(o, indent=indent, ensure_ascii=False) + "\n"


def fields_of(c):
    """{(section, field, column or None): field} for every field and table column in a config."""
    out = {}
    for s in c["sections"]:
        for f in s["fields"]:
            out[(s["id"], f["id"], None)] = f
            for col in f.get("cols", []):
                out[(s["id"], f["id"], col["id"])] = col
    return out


def additive_problems(old, new):
    """What `new` removed or changed from the released config `old`. Empty list means additive."""
    errs = []
    nf = fields_of(new)
    for key, f in fields_of(old).items():
        name = ".".join(k for k in key if k)
        g = nf.get(key)
        if g is None:
            errs.append(f"{name} was in released version {old['version']} and has been removed")
            continue
        if g["type"] != f["type"]:
            errs.append(f"{name} changed type from {f['type']} to {g['type']}")
            continue
        if f.get("options"):
            missing = set(codes_of(f)) - set(codes_of(g))
            if missing:
                errs.append(f"{name}: option codes {sorted(missing)} were removed (mark them \"retired\": true instead)")
    return errs


def version_key(v):
    return tuple(int(x) if x.isdigit() else x for x in re.split(r"[.]", v))


def released_versions():
    if not VERSIONS.exists():
        return []
    dirs = [d for d in VERSIONS.iterdir() if (d / RELEASED).exists()]
    return sorted(dirs, key=lambda d: version_key(d.name))


def build_all():
    c = json.loads(CONFIG.read_text(encoding="utf-8"))
    errs = validate_config(c)
    for d in released_versions():
        old = json.loads((d / "form_config.json").read_text(encoding="utf-8"))
        if d.name == c["version"]:
            if old != c:
                errs.append(f"version {c['version']} is released and cannot change: give the config a new version number")
        else:
            if version_key(d.name) > version_key(c["version"]):
                errs.append(f"config version {c['version']} is older than released version {d.name}")
            errs.extend(additive_problems(old, c))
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
    v = f"versions/{c['version']}/"
    return {"visit_schema.json": schema_text, "form_standalone.html": html, "seed_schema_version.sql": seed,
            v + "form_config.json": dumps(c), v + "visit_schema.json": schema_text}


def rel(p):
    try:
        return p.relative_to(ROOT)
    except ValueError:
        return p


def kept_version_problems():
    """Every kept version folder must still match its own config (nobody edited it by hand)."""
    errs = []
    if VERSIONS.exists():
        for d in sorted(VERSIONS.iterdir()):
            cfg, sch = d / "form_config.json", d / "visit_schema.json"
            if not cfg.exists() or not sch.exists():
                errs.append(f"{rel(d)} is incomplete")
                continue
            old = json.loads(cfg.read_text(encoding="utf-8"))
            if old.get("version") != d.name:
                errs.append(f"{rel(cfg)} says version {old.get('version')}")
            elif sch.read_text(encoding="utf-8") != dumps(build_schema(old)):
                errs.append(f"{rel(sch)} does not match its config")
    return errs


def main():
    files = build_all()
    if "--check" in sys.argv:
        stale = [n for n, t in files.items()
                 if not (OUT / n).exists() or (OUT / n).read_text(encoding="utf-8") != t]
        problems = kept_version_problems()
        if stale or problems:
            if stale:
                print("Out of date: " + ", ".join(stale) + "\nRun: make build")
            for p in problems:
                print("Problem:", p)
            return 1
        print("Generated files are up to date.")
        return 0
    for n, t in files.items():
        (OUT / n).parent.mkdir(parents=True, exist_ok=True)
        (OUT / n).write_text(t, encoding="utf-8")
        print("wrote", (OUT / n).relative_to(ROOT))
    if "--release" in sys.argv:
        version = json.loads(files[next(n for n in files if n.endswith("form_config.json"))])["version"]
        marker = VERSIONS / version / RELEASED
        marker.write_text("Released. Never change this folder; give the config a new version number.\n",
                          encoding="utf-8")
        print("released version", version)
    return 0


if __name__ == "__main__":
    sys.exit(main())
