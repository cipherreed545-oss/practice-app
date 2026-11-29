"""Tests for scripts/build.py and the form config. No database needed."""
import copy
import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("build", ROOT / "scripts" / "build.py")
build = importlib.util.module_from_spec(spec)
sys.modules["build"] = build
spec.loader.exec_module(build)

CONFIG = json.loads((ROOT / "config" / "form_config.json").read_text(encoding="utf-8"))


def test_shipped_config_is_valid():
    assert build.validate_config(CONFIG) == []


def test_generated_files_are_up_to_date():
    files = build.build_all()
    for name, text in files.items():
        assert (ROOT / "generated" / name).read_text(encoding="utf-8") == text, f"run make build ({name})"


def test_build_is_deterministic():
    assert build.build_all() == build.build_all()


@pytest.mark.parametrize("mutate,needle", [
    (lambda c: c["sections"][0]["fields"].append(copy.deepcopy(c["sections"][0]["fields"][0])), "duplicate field id"),
    (lambda c: c["sections"].append(copy.deepcopy(c["sections"][1])), "duplicate section id"),
    (lambda c: c["sections"][0]["fields"][2].update(options=["x", "x"]), "duplicate options"),
    (lambda c: c["sections"][0]["fields"][3].update(type="mystery"), "unknown type"),
    (lambda c: c["sections"][0]["fields"].pop(0), "must contain patient_id"),
])
def test_bad_configs_are_rejected(mutate, needle):
    c = copy.deepcopy(CONFIG)
    mutate(c)
    assert any(needle in e for e in build.validate_config(c)), build.validate_config(c)


def sample_record():
    return {"schema_version": CONFIG["version"], "patient_id": "A-001", "visit_date": "2024-01-01",
            "visit_type": "First visit", "age": 30, "sex": "Female",
            "complaints": {"items": [{"complaint": "cough", "duration": "1-4 weeks", "severity": "Mild", "trend": "New"}],
                           "notes": None},
            "exam": {"bp_systolic": 120, "bp_diastolic": 80, "weight_kg": 60, "nadi": ["Vata"], "chest": "Clear"}}


jsonschema = pytest.importorskip("jsonschema", reason="jsonschema package not installed")


def validator():
    schema = build.build_schema(CONFIG)
    jsonschema.Draft202012Validator.check_schema(schema)
    return jsonschema.Draft202012Validator(schema, format_checker=jsonschema.FormatChecker())


def test_schema_accepts_a_valid_visit():
    assert list(validator().iter_errors(sample_record())) == []


@pytest.mark.parametrize("edit", [
    lambda r: r.pop("patient_id"),
    lambda r: r.update(visit_type="Other"),
    lambda r: r["exam"].update(bp_systolic=9999),
    lambda r: r["exam"].update(nadi=["Nonsense"]),
    lambda r: r.update(unknown_field=1),
    lambda r: r.update(visit_date="not-a-date"),
])
def test_schema_rejects_bad_visits(edit):
    r = sample_record()
    edit(r)
    assert list(validator().iter_errors(r)) != []
