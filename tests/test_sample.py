import json
from collections import defaultdict
from datetime import date, timedelta

import pytest

from ar.aging import dso, open_items
from ar.connectors.sample import load
from build import compute

AS_OF = date(2026, 6, 30)


def test_sample_is_valid_and_deterministic():
    a, b = load({"seed": 7}, AS_OF), load({"seed": 7}, AS_OF)
    assert a.validate() == []
    assert json.dumps(compute(a, AS_OF, {"EUR": 1.08, "ILS": 0.27}) | {"meta": None}) == \
        json.dumps(compute(b, AS_OF, {"EUR": 1.08, "ILS": 0.27}) | {"meta": None})


def test_sample_has_every_scenario():
    ds = load({"seed": 7}, AS_OF)
    items = open_items(ds, AS_OF)
    buckets = {it["bucket"] for it in items if it["open"] > 0}
    assert {"current", "1-30", "90+"} <= buckets
    assert {c.currency for c in ds.customers} == {"USD", "EUR", "ILS"}
    assert any(p.invoice_id is None for p in ds.payments)          # unapplied cash / credits
    assert any(i.kind == "deferred" for i in ds.invoices)
    assert ds.usage and any("serials" in c.modules for c in ds.customers)
    assert {a.kind for a in ds.actions} == {"action", "digest"}


def test_nothing_after_as_of():
    ds = load({"seed": 7}, AS_OF)
    assert all(i.issue_date <= AS_OF for i in ds.invoices)
    assert all(p.date <= AS_OF for p in ds.payments)


def test_usage_batches_match_invoices():
    ds = load({"seed": 7}, AS_OF)
    for b in ds.usage:
        billed = [i for i in ds.invoices if i.customer_id == b.customer_id and i.category == "subscription"
                  and i.issue_date.strftime("%Y-%m") == b.month]
        assert len(billed) == 1 and billed[0].net == b.subtotal


def test_whats_next_figures_match_the_data():
    from ar.aging import dunning
    ds = load({"seed": 7}, AS_OF)
    groups = {g["customer_id"]: g for g in dunning(ds, open_items(ds, AS_OF))}
    by_tag = {a.tag: a for a in ds.actions}
    assert len({a.id for a in ds.actions}) == len(ds.actions)          # stable, unique ids
    esc = by_tag["Escalation"]
    g = groups[esc.customer_id]
    assert g["max_days"] >= 60 and f"{g['total']:,.0f}" in esc.title and f"{g['max_days']} days" in esc.body
    cash = by_tag.get("Cash application")
    if cash:
        unapplied = [p for p in ds.payments if p.customer_id == cash.customer_id and p.invoice_id is None and p.kind == "payment"]
        assert any(f"{p.amount:,.0f}" in cash.title for p in unapplied) and cash.customer_id in groups
    assert {a.kind for a in ds.actions} == {"action", "digest"}


def test_whats_next_renewal_handles_leap_day():
    from ar.model import Invoice
    ds = load({"seed": 7}, date(2027, 1, 15))
    ds.invoices.append(Invoice("LEAP", ds.customers[0].id, "Inc", date(2028, 2, 29), date(2028, 3, 30), "USD", 1.0, kind="deferred"))
    ds.actions.clear()
    from ar.connectors.sample import _actions
    _actions(ds, date(2028, 12, 1))                 # must not raise on 29 Feb + 1 year


# --- The past must not change when the as-of date moves ---

FX = {"EUR": 1.08, "ILS": 0.27}
DAYS = [date(2026, 6, 1) + timedelta(days=n) for n in range(0, 420, 5)] + \
       [date(2026, 12, 30), date(2026, 12, 31), date(2027, 1, 1), date(2027, 2, 28), date(2027, 3, 1)]


@pytest.fixture(scope="module")
def by_day():
    return {d: load({"seed": 7}, d) for d in sorted(DAYS)}


def test_records_never_change_or_appear_in_the_past(by_day):
    days = list(by_day)
    for d1, d2 in zip(days, days[1:]):
        old, new = by_day[d1], by_day[d2]
        window = date(d2.year - 1, d2.month, 1)       # oldest month still in the later build
        assert {i.id: i for i in old.invoices if i.issue_date >= window} == \
            {i.id: i for i in new.invoices if i.issue_date <= d1}
        kept = {i.id for i in new.invoices}

        def receipts(ds):   # invoice_id may be filled in later: that is cash application, not a new receipt
            return {(p.id, p.date, p.amount, p.kind) for p in ds.payments
                    if p.date <= d1 and p.id.rsplit("-", 1)[0] in kept}
        assert receipts(old) == receipts(new)


def test_closed_months_on_the_overview_are_stable(by_day):
    """Cash per month in the six months the overview shows, and revenue per closed month."""
    cash, revenue = {}, {}
    for d, ds in by_day.items():
        first = date(d.year + (d.month - 6) // 12, (d.month - 6) % 12 + 1, 1)
        seen_cash, seen_rev = defaultdict(float), defaultdict(float)
        for p in ds.payments:
            if p.kind == "payment" and first <= p.date < d.replace(day=1):
                seen_cash[p.date.strftime("%Y-%m"), p.currency] += p.amount
        for r in ds.revenue:
            if r.month < d.strftime("%Y-%m"):
                seen_rev[r.month, r.currency] += r.amount
        for known, seen in ((cash, seen_cash), (revenue, seen_rev)):
            for key, v in seen.items():
                assert known.setdefault(key, pytest.approx(v, abs=0.01)) == v, (d, key)


def test_kpis_stay_believable_every_day(by_day):
    for d, ds in by_day.items():
        assert ds.validate() == []
        items = open_items(ds, d)
        assert 30 <= dso(ds, items, d, FX) <= 90, d
        assert max(i["days_overdue"] for i in items if i["open"] > 0) <= 180, d
        by_tag = {a.tag: a for a in ds.actions}
        assert {"Escalation", "Cash application", "Renewal"} <= set(by_tag), d
        if "Promise to pay" in by_tag:                             # never escalate a customer who just promised to pay
            assert by_tag["Promise to pay"].customer_id != by_tag["Escalation"].customer_id, d


def test_dso_does_not_jump_overnight():
    vals = []
    for n in range(45):                                            # crosses a quarter and a year end
        d = date(2026, 12, 1) + timedelta(days=n)
        ds = load({"seed": 7}, d)
        vals.append(dso(ds, open_items(ds, d), d, FX))
    assert max(abs(a - b) for a, b in zip(vals, vals[1:])) <= 15
