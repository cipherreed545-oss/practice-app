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


def opt(code, en="X", mr="क्ष"):
    return {"code": code, "label_en": en, "label_mr": mr}


@pytest.mark.parametrize("mutate,needle", [
    (lambda c: c["sections"][0]["fields"].append(copy.deepcopy(c["sections"][0]["fields"][0])), "duplicate field id"),
    (lambda c: c["sections"].append(copy.deepcopy(c["sections"][1])), "duplicate section id"),
    (lambda c: c["sections"][0]["fields"][2].update(options=[opt("x"), opt("x")]), "duplicate option code"),
    (lambda c: c["sections"][0]["fields"][2].update(options=["First visit", "Follow-up"]), "must be an object"),
    (lambda c: c["sections"][0]["fields"][2].update(options=[opt("First visit")]), "option code"),
    (lambda c: c["sections"][0]["fields"][2].update(options=[opt("x", mr="")]), "missing label_mr"),
    (lambda c: c["sections"][0]["fields"][2].update(options=[opt("x", en=" ")]), "missing label_en"),
    (lambda c: c["sections"][0]["fields"][2].update(options=[{**opt("x"), "colour": "red"}]), "unknown option keys"),
    (lambda c: c["sections"][0]["fields"][2].update(options=[{**opt("x"), "retired": True}]), "every option is retired"),
    (lambda c: c["sections"][0]["fields"][3].update(type="mystery"), "unknown type"),
    (lambda c: c["sections"][0]["fields"].pop(0), "must contain patient_id"),
    (lambda c: c["sections"][0]["fields"][2].update(whole=True), "whole may only be true, on a number"),
    (lambda c: c["sections"][0]["fields"][3].update(whole="yes"), "whole may only be true, on a number"),
    (lambda c: c["sections"][0]["fields"].append({"id": "dx", "label": "Codes", "type": "term", "term_kind": "diagnosis"}),
     "a term field needs a term_kind the database checks here"),
    (lambda c: next(f for s in c["sections"] if s["id"] == "assessment" for f in s["fields"]
                    if f["id"] == "diagnosis_codes").update(term_kind="symptom"), "a term field needs a term_kind"),
])
def test_bad_configs_are_rejected(mutate, needle):
    c = copy.deepcopy(CONFIG)
    mutate(c)
    assert any(needle in e for e in build.validate_config(c)), build.validate_config(c)


def sample_record():
    return {"schema_version": CONFIG["version"], "patient_id": "A-001", "visit_date": "2024-01-01",
            "visit_type": "first_visit", "age": 30, "sex": "female",
            "complaints": {"items": [{"complaint": "cough", "duration": "weeks_1_to_4", "severity": "mild",
                                      "trend": "new"}],
                           "notes": None},
            "exam": {"bp_systolic": 120, "bp_diastolic": 80, "weight_kg": 60, "nadi": ["vata"], "chest": "clear"}}


jsonschema = pytest.importorskip("jsonschema", reason="jsonschema package not installed")


def validator(config=CONFIG):
    schema = build.build_schema(config)
    jsonschema.Draft202012Validator.check_schema(schema)
    return jsonschema.Draft202012Validator(schema, format_checker=jsonschema.FormatChecker())


def test_schema_accepts_a_valid_visit():
    assert list(validator().iter_errors(sample_record())) == []


@pytest.mark.parametrize("edit", [
    lambda r: r.pop("patient_id"),
    lambda r: r.update(visit_type="Other"),
    lambda r: r.update(visit_type="First visit"),          # a label, not a code
    lambda r: r["exam"].update(bp_systolic=9999),
    lambda r: r["exam"].update(nadi=["Vata"]),             # a label, not a code
    lambda r: r["exam"].update(nadi=["nonsense"]),
    lambda r: r.update(unknown_field=1),
    lambda r: r.update(visit_date="not-a-date"),
])
def test_schema_rejects_bad_visits(edit):
    r = sample_record()
    edit(r)
    assert list(validator().iter_errors(r)) != []


def complaint_with(score):
    r = sample_record()
    r["complaints"]["items"][0]["score"] = score
    return r


@pytest.mark.parametrize("score", [0, 7, 10, None])
def test_complaint_score_is_an_optional_whole_number_from_0_to_10(score):
    assert list(validator().iter_errors(complaint_with(score))) == []
    follow_up = dict(complaint_with(score), visit_type="follow_up")   # scored on every visit, not only the first
    assert list(validator().iter_errors(follow_up)) == []


@pytest.mark.parametrize("score", [-1, 11, 4.5, "7", "severe"])
def test_complaint_score_refuses_anything_else(score):
    assert list(validator().iter_errors(complaint_with(score))) != []


def with_codes(codes):
    r = sample_record()
    r["assessment"] = {"diagnosis": "Sandhivata (dummy)", "diagnosis_codes": codes}
    return r


def test_diagnosis_codes_are_an_optional_list_beside_the_free_text():
    assert list(validator().iter_errors(with_codes(["TEST-D001", "TEST-D002"]))) == []
    assert list(validator().iter_errors(with_codes([]))) == []


@pytest.mark.parametrize("codes", [["TEST-D001", "TEST-D001"], [f"TEST-{i}" for i in range(11)], ["two words"],
                                   ["-starts-with-a-dash"], ["X" * 41], "TEST-D001", [1]])
def test_diagnosis_codes_refuse_anything_but_up_to_10_different_codes(codes):
    assert list(validator().iter_errors(with_codes(codes))) != []


def test_whole_numbers_are_only_for_scores_marked_whole():
    r = sample_record()
    r["exam"]["weight_kg"] = 60.5   # other numbers may still have decimals
    assert list(validator().iter_errors(r)) == []


def test_baseline_sections_are_refused_on_follow_ups():
    r = dict(sample_record(), visit_type="follow_up")
    assert list(validator().iter_errors(r)) == []
    r["lifestyle"] = {"diet_type": "vegetarian"}
    assert list(validator().iter_errors(r)) != []
    first = dict(sample_record(), lifestyle={"diet_type": "vegetarian"})
    assert list(validator().iter_errors(first)) == []


def test_visit_type_codes_must_match_the_database():
    c = copy.deepcopy(CONFIG)
    c["sections"][0]["fields"][2]["options"].append(opt("emergency"))
    assert any("visit_type options must be exactly" in e for e in build.validate_config(c))


def test_retired_options_stay_valid_for_saved_records_but_are_not_offered():
    c = copy.deepcopy(CONFIG)
    c["sections"][0]["fields"][4]["options"][2]["retired"] = True      # sex: other
    assert build.validate_config(c) == []
    r = dict(sample_record(), sex="other")
    assert list(validator(c).iter_errors(r)) == []


# ---- kept versions and the additive-only rule -------------------------------------------------

def test_current_version_is_kept_with_its_schema():
    v = ROOT / "generated" / "versions" / CONFIG["version"]
    assert json.loads((v / "form_config.json").read_text(encoding="utf-8")) == CONFIG
    assert (v / "visit_schema.json").read_text(encoding="utf-8") == build.dumps(build.build_schema(CONFIG))
    assert build.kept_version_problems() == []


def bumped(c, version="2.1"):
    c = copy.deepcopy(c)
    c["version"] = version
    return c


def test_adding_fields_and_options_is_allowed():
    new = bumped(CONFIG)
    new["sections"][0]["fields"][4]["options"].append(opt("prefer_not_to_say"))
    new["sections"][0]["fields"].append({"id": "referred_by", "label": "Referred by", "type": "text"})
    assert build.additive_problems(CONFIG, new) == []


@pytest.mark.parametrize("mutate,needle", [
    (lambda c: c["sections"][0]["fields"][4]["options"].pop(), "were removed"),
    (lambda c: c["sections"][0]["fields"][4]["options"][0].update(code="woman"), "were removed"),
    (lambda c: c["sections"][0]["fields"].pop(3), "has been removed"),
    (lambda c: c["sections"].pop(), "has been removed"),
    (lambda c: c["sections"][0]["fields"][3].update(type="text"), "changed type"),
    (lambda c: c["sections"][1]["fields"][0]["cols"][1]["options"].pop(0), "complaints.items.duration"),
])
def test_removing_or_changing_released_things_is_refused(mutate, needle):
    new = bumped(CONFIG)
    mutate(new)
    errs = build.additive_problems(CONFIG, new)
    assert any(needle in e for e in errs), errs


@pytest.fixture
def versions_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(build, "VERSIONS", tmp_path)
    return tmp_path


def keep(dirpath, config, released=True):
    d = dirpath / config["version"]
    d.mkdir()
    (d / "form_config.json").write_text(build.dumps(config), encoding="utf-8")
    (d / "visit_schema.json").write_text(build.dumps(build.build_schema(config)), encoding="utf-8")
    if released:
        (d / "RELEASED").write_text("x", encoding="utf-8")


def test_a_released_version_cannot_change(versions_dir):
    changed = copy.deepcopy(CONFIG)
    changed["sections"][0]["fields"][4]["options"].append(opt("prefer_not_to_say"))
    keep(versions_dir, changed)                       # released 2.0 differs from the config's 2.0
    with pytest.raises(SystemExit, match="is released and cannot change"):
        build.build_all()


def test_build_checks_the_config_against_every_released_version(versions_dir):
    older = bumped(CONFIG, "1.9")
    older["sections"][0]["fields"][4]["options"].append(opt("prefer_not_to_say"))
    keep(versions_dir, older)
    with pytest.raises(SystemExit, match="were removed"):
        build.build_all()


def test_config_cannot_be_older_than_a_released_version(versions_dir):
    keep(versions_dir, bumped(CONFIG, "2.10"))
    with pytest.raises(SystemExit, match="older than released version 2.10"):
        build.build_all()


def test_unreleased_versions_may_still_change(versions_dir):
    changed = copy.deepcopy(CONFIG)
    changed["sections"][0]["fields"][4]["options"].pop()
    keep(versions_dir, changed, released=False)
    build.build_all()


def test_hand_edited_kept_schema_is_caught(versions_dir):
    keep(versions_dir, CONFIG)
    (versions_dir / CONFIG["version"] / "visit_schema.json").write_text("{}", encoding="utf-8")
    assert any("does not match its config" in e for e in build.kept_version_problems())


def test_standalone_form_offers_codes_with_both_labels():
    html = build.build_all()["form_standalone.html"]
    assert '"code": "follow_up"' in html and "पुढील भेट" in html
