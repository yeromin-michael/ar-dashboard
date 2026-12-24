"""The setup form (web/onboarding*.js) must apply the same rules as ar/profile.py.

The browser code runs under Node here and its answers are compared with Python's,
so a rule changed in one place and not the other fails CI."""
import copy
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from ar import aging, profile
from ar.connectors.file import load_mapping

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(not NODE, reason="node not installed")


def run_js(calls: list) -> list:
    """Run [fn, args...] calls against web/onboarding-core.js under Node; return the results."""
    script = (
        "const O = require(process.argv[1]); const S = JSON.parse(process.argv[2]);"
        "const calls = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
        "const out = calls.map(([fn, ...a]) => fn === 'check' ? O.validate(O.merge(a[0], S.defaults), S) : O[fn](...a));"
        "process.stdout.write(JSON.stringify(out));"
    )
    res = subprocess.run([NODE, "-e", script, str(WEB / "onboarding-core.js"), json.dumps(profile.schema())],
                         input=json.dumps(calls), capture_output=True, text=True, check=True)
    return json.loads(res.stdout)


def py_check(raw: dict) -> list[str]:
    """What profile.load would report for this file content."""
    return profile.validate(profile.merge({k: v for k, v in raw.items() if not k.startswith("_")}))


EXAMPLE = json.loads((ROOT / "profiles" / "example.json").read_text())


def broken(**changes) -> dict:
    p = copy.deepcopy(EXAMPLE)
    for path, v in changes.items():
        *parents, last = path.split("__")
        node = p
        for k in parents:
            node = node[int(k)] if isinstance(node, list) else node[k]
        if isinstance(node, list):
            node[int(last)] = v
        else:
            node[last] = v
    return p


CASES = [
    {},
    EXAMPLE,
    {"_filled_by": "A. Person", "_notes": "anything", "company": {"name": "X"}},
    {"extra": 1, "company": {"nme": "typo"}},
    {"currencies": "USD"},
    {"modules": []},
    {"profile_version": 2},
    {"currencies": []},
    {"currencies": ["usd", "EUR"]},
    {"currencies": ["USD", "USD"]},
    {"company": {"name": 5, "reporting_currency": "GBP", "fiscal_year_start_month": 13}},
    {"company": {"fiscal_year_start_month": 0}},
    {"company": {"fiscal_year_start_month": True}},
    broken(entities__0__code=""),
    broken(entities__1__code="Inc"),
    broken(entities__1__currency="GBP"),
    {"entities": [{"code": "A", "currency": "USD", "vat": "x"}, "not an object", {"currency": None}]},
    {"revenue_streams": []},
    broken(revenue_streams__0__key="Platform Subscription"),
    broken(revenue_streams__1__key="subscription"),
    broken(revenue_streams__0__label="  "),
    broken(revenue_streams__0__revenue_type="ratable"),
    broken(revenue_streams__0__billing_model="weekly"),
    {"revenue_streams": [{"key": "a", "label": "A", "revenue_type": "over_time", "billing_model": "monthly", "gl": 4000}]},
    {"payment_terms": {"default_days": -1, "basis": "net60"}},
    {"payment_terms": {"default_days": 30.5}},
    {"payment_terms": {"default_days": None}},
    {"aging": {"bucket_boundaries": [60, 30]}},
    {"aging": {"bucket_boundaries": [10, 20, 30, 40, 50, 60]}},
    {"aging": {"bucket_boundaries": [15, 45, 90, 180, 365], "basis": "invoice_date", "grace_days": 3}},
    {"aging": {"bucket_boundaries": [], "basis": "issue", "grace_days": 61}},
    {"aging": {"bucket_boundaries": [0, 30]}},
    {"collections": {"reminder_thresholds_days": [30, 30], "escalate_after_days": 0, "sender_name": ""}},
    {"collections": {"reminder_thresholds_days": [None], "sender_name": None}},
    {"modules": {"dunning": "yes", "unknown_module": False}},
    {"targets": {"dso_days": 0, "past_due_pct": 101}},
    {"targets": {"dso_days": 42.5, "past_due_pct": 0}},
    {"targets": {"dso_days": "45"}},
    {"data_source": {"system": None, "mapping": 3}},
]


@needs_node
def test_form_reports_the_same_problems_as_the_build():
    js = run_js([["check", c] for c in CASES])
    for case, got in zip(CASES, js):
        assert got == py_check(case), json.dumps(case)


@needs_node
def test_some_cases_are_valid_and_some_are_not():   # guards against both sides agreeing on "no errors"
    js = run_js([["check", c] for c in CASES])
    assert js[0] == [] and js[1] == [] and js[2] == []
    assert sum(1 for e in js if e) >= len(CASES) - 5


@needs_node
def test_category_keys_match():
    names = ["Subscription", "Platform Subscription", " Data-License (annual) ", "3G modems", "___", "",
             "Ünïcode Sales", "a" * 40, "x" * 31 + "_y", "SaaS/Support & Maintenance"]
    js = run_js([["slugKey", n] for n in names])
    assert js == [profile.slug_key(n) for n in names]
    for k in js:
        assert k == "" or re.match(profile._KEY.pattern, k), k


@needs_node
def test_bucket_preview_matches_aging():
    cases = [([30, 60, 90], "due_date"), ([15], "due_date"), ([7, 14, 30, 60, 120], "invoice_date"), ([30, 60], "invoice_date")]
    js = run_js([["bucketKeys", b, basis] for b, basis in cases])
    assert js == [list(aging.bucket_keys(b, basis)) for b, basis in cases]


def test_build_writes_the_form_schema(tmp_path):
    import build
    assert build.main(["--out", str(tmp_path), "--as-of", "2026-12-24"]) in (0, None)
    text = (tmp_path / "profile-schema.js").read_text()
    assert text.startswith("window.PROFILE_SCHEMA = ")
    assert json.loads(text[len("window.PROFILE_SCHEMA = "):].rstrip().rstrip(";")) == json.loads(json.dumps(profile.schema()))
    for f in ("onboarding.html", "onboarding.js", "onboarding-core.js", "onboarding.css"):
        assert (tmp_path / f).exists(), f


def test_form_sends_and_stores_nothing():
    """The form promises that answers stay on the page: no network calls, no browser storage."""
    for f in ("onboarding.js", "onboarding-core.js", "onboarding.html"):
        src = re.sub(r"/\*.*?\*/|<!--.*?-->|^\s*//.*$", "", (WEB / f).read_text(), flags=re.S | re.M)   # code, not comments
        for word in ("fetch(", "XMLHttpRequest", "sendBeacon", "WebSocket", "EventSource", "localStorage",
                     "sessionStorage", "indexedDB", "document.cookie", "<form action", "method=\"post\"", "http://", "https://"):
            assert word not in src, f"{f} uses {word}"


def test_form_only_loads_local_scripts():
    html = (WEB / "onboarding.html").read_text()
    for src in re.findall(r'(?:src|href)="([^"]+)"', html):
        assert not re.match(r"^[a-z]+:|^//", src), src


def test_profile_from_the_form_loads(tmp_path):
    """A file shaped like the form's download (metadata keys first) is accepted by the build."""
    out = {"_filled_by": "A. Person", "_role": "Controller", "_filled_on": "2026-12-24", "_notes": "Net 45 for two resellers",
           **copy.deepcopy(profile.DEFAULTS)}
    out["company"]["name"] = "Fictional Co"
    out["revenue_streams"] = [{"key": profile.slug_key("Platform Subscription"), "label": "Platform Subscription",
                               "revenue_type": "over_time", "billing_model": "annual"}]
    f = tmp_path / "profile-fictional-co.json"
    f.write_text(json.dumps(out))
    p = profile.load(f)
    assert p["revenue_streams"][0]["key"] == "platform_subscription"
    assert "_notes" not in p


def test_export_categories_become_profile_keys(tmp_path):
    """The form turns "Platform Subscription" into the key platform_subscription; the file connector must too."""
    from ar.connectors import file as fc
    src = tmp_path / "inv.csv"
    src.write_text("Invoice,Customer,Date,Due,Amount,Currency,Type\n"
                   "I-1,C1,2026-11-01,2026-12-01,100,USD,Platform Subscription\n")
    spec = {"date_formats": ["%Y-%m-%d"], "files": {"invoices": {"path": "inv.csv", "columns": {
        "id": "Invoice", "customer_id": "Customer", "issue_date": "Date", "due_date": "Due",
        "net": "Amount", "currency": "Currency", "category": "Type"}}}}
    ds = load_mapping(spec, tmp_path)
    assert ds.invoices[0].category == "platform_subscription"
