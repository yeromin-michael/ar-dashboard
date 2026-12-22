"""Deterministic synthetic data. All companies, people and figures are fictional.

The as-of date only decides how much of the story is visible, never what happened:
every random draw is keyed by (seed, customer, month), so an invoice keeps its number,
amount and payment dates on every later build. Closed months do not change, except
that the oldest month leaves the window when a new one starts.
"""
from __future__ import annotations

import random
from datetime import date, timedelta

from ..model import (ActionItem, ContractTerm, Customer, Dataset, Invoice,
                     Payment, RevenueLine, UsageBatch)

# name, entity, currency, product, payer profile, terms, modules
CUSTOMERS = [
    ("Acme Logistics", "Inc", "USD", "Subscription+HW", "slow", 30, ["usage_billing"]),
    ("Borealis Freight", "Ltd", "EUR", "Subscription", "good", 45, []),
    ("Cobalt Mobility", "Inc", "USD", "Data", "good", 30, []),
    ("Driftwood Insurance", "Inc", "USD", "Data", "chronic", 60, []),
    ("Ember Fleet Services", "Inc", "USD", "Subscription+HW", "good", 30, ["serials"]),
    ("Fjordline Transit", "Ltd", "EUR", "Subscription", "slow", 30, []),
    ("Granite Rail Partners", "Inc", "USD", "HW", "good", 30, []),
    ("Harbor & Hale Couriers", "Inc", "USD", "Subscription", "delinquent", 30, []),
    ("Ionic Delivery Co", "Ltd", "ILS", "Subscription", "good", 30, []),
    ("Juniper Cargo", "Ltd", "EUR", "Subscription+HW", "disputed", 45, []),
    ("Kestrel Robotics", "Inc", "USD", "Data", "slow", 45, []),
    ("Lumen Telematics", "Ltd", "ILS", "Subscription", "good", 30, []),
    ("Meridian Municipal Fleet", "Inc", "USD", "Subscription+HW", "slow", 60, []),
    ("Orchid Assurance", "Inc", "USD", "Data", "good", 30, []),
    ("Pinecrest Motors", "Inc", "USD", "HW", "chronic", 30, []),
    ("Quillstone Data Labs", "Ltd", "EUR", "Data", "good", 30, []),
]

FIRST = ["Dana", "Avery", "Jordan", "Riley", "Morgan", "Casey", "Taylor", "Quinn",
         "Rowan", "Skyler", "Emerson", "Hayden", "Parker", "Reese", "Sasha", "Noa"]
LAST = ["Levin", "Okafor", "Marsh", "Castillo", "Brandt", "Nakamura", "Ferreira", "Holm",
        "Adler", "Kovacs", "Moreau", "Santos", "Lindqvist", "Peretz", "Byrne", "Ito"]

# Days late (mean, spread, min, max). Everyone pays eventually, within about 7 months of
# the invoice date, so nothing unpaid drops out of the default 13-month window.
PROFILES = {
    "good": (2, 5, -5, 12),
    "slow": (12, 7, 1, 35),
    "chronic": (50, 15, 30, 85),
    "delinquent": (107, 3, 102, 112),   # small account that keeps the 90+ bucket populated
    "disputed": (25, 10, 10, 50),
}
SPLIT_P = {"chronic": 0.6, "delinquent": 1.0, "disputed": 0.5}   # chance an invoice is paid in two parts
GAP = {"delinquent": (42, 48)}                 # days between the parts; over a month, so some cash is always on account
CREDIT_P = {"slow": 0.15, "disputed": 0.4}     # chance of a service credit note
SIZE = {"chronic": 0.5, "delinquent": 0.4}     # late payers are smaller accounts, so past due is usually about a third of AR
GROWTH_START = date(2025, 1, 1)                # subscription volumes grow slowly from here
TAX = {"Inc": 0.0, "Ltd": 0.17}   # simplified: IL VAT on Ltd, US Inc mostly exempt B2B
SALES_TAX_INC = 0.08875           # applied to hardware for Inc
CURRENCY_SCALE = {"USD": 1.0, "EUR": 0.92, "ILS": 3.7}   # keep amounts comparable across currencies


def _month_start(d: date, offset: int) -> date:
    m = d.month - 1 + offset
    return date(d.year + m // 12, m % 12 + 1, 1)


def _month_end(d: date) -> date:
    return _month_start(d, 1) - timedelta(days=1)


def _slug(name: str) -> str:
    return "".join(ch for ch in name.lower() if ch.isalnum())[:10]


def _months_between(a: date, b: date) -> int:
    return (b.year - a.year) * 12 + b.month - a.month


def _payments(inv: Invoice, profile: str, rng: random.Random, as_of: date) -> list[Payment]:
    """The full settlement of one invoice, cut at as_of. All draws happen before the
    cut, so what is still in the future never changes what is already in the past."""
    mean, spread, lo, hi = PROFILES[profile]
    paid_on = inv.due_date + timedelta(days=min(max(int(rng.gauss(mean, spread)), lo), hi))
    split, credited = rng.random() < SPLIT_P.get(profile, 0), rng.random() < CREDIT_P.get(profile, 0)
    fraction, gap, wire = rng.choice([0.3, 0.5, 0.7]), rng.randint(*GAP.get(profile, (20, 40))), rng.randint(100000, 999000)
    out = []

    def add(suffix, on, amount, kind, ref, applied_on):
        # Until it is applied, a receipt or credit sits on account with no invoice.
        if on <= as_of:
            out.append(Payment(f"{inv.id}-{suffix}", inv.customer_id, on, inv.currency, round(amount, 2),
                               kind, inv.id if applied_on <= as_of else None, ref))

    left = inv.total
    if credited:
        credit = round(inv.net * 0.1, 2)
        left -= credit
        add("cr", min(inv.issue_date + timedelta(days=20), paid_on), credit, "credit",
            "Credit note - service credit", paid_on)
    if split:
        first = round(left * fraction, -2) or left / 2
        last_on = paid_on + timedelta(days=gap)
        # Late payers send a round sum without remittance advice; it is matched when the rest arrives.
        add("p1", paid_on, first, "payment", f"WIRE-{wire}", last_on if profile in SIZE else paid_on)
        add("p2", last_on, left - first, "payment", f"WIRE-{wire + gap}", last_on)
    else:
        add("p1", paid_on, left, "payment", f"WIRE-{wire}", paid_on)
    return out


def load(options: dict, as_of: date) -> Dataset:
    seed = options.get("seed", 7)
    months = int(options.get("months", 13))
    start = _month_start(as_of, -(months - 1))
    ds = Dataset(source="sample (fictional)")
    data_customers = [c[0] for c in CUSTOMERS if c[3] == "Data"]

    for idx, (name, entity, cur, product, profile, terms, modules) in enumerate(CUSTOMERS):
        cid = _slug(name)
        contact = f"{FIRST[idx]} {LAST[idx]}"
        domain = "".join(ch for ch in name.lower() if ch.isalnum()) + ".example"
        ds.customers.append(Customer(
            id=cid, name=name, entity=entity, currency=cur, product=product,
            contact_name=contact,
            contact_emails=[f"{FIRST[idx].lower()}@{domain}", f"ap@{domain}"],
            budget_code=f"BC-{1000 + idx * 17}", terms_days=terms, modules=modules,
        ))
        crng = random.Random(f"{seed}:{cid}")
        scale = crng.choice([1.0, 1.6, 2.5, 4.0]) * CURRENCY_SCALE[cur] * SIZE.get(profile, 1)
        deal_scale = min(scale, 2.5 * CURRENCY_SCALE[cur])
        price = crng.choice([18, 22, 25])
        cycle_day = crng.randint(1, 25)          # subscriptions are billed on the customer's own day

        def bill(line: int, issue: date, net: float, cat: str, kind: str, desc: str) -> Invoice | None:
            if issue > as_of:
                return None
            number = f"{'US' if entity == 'Inc' else 'IL'}-{issue:%y%m}{idx:02d}{line}"
            tax_rate = TAX[entity] or (SALES_TAX_INC if cat == "hardware" else 0.0)
            inv = Invoice(number, cid, entity, issue, issue + timedelta(days=terms), cur, net,
                          round(net * tax_rate, 2), cat, kind, desc)
            ds.invoices.append(inv)
            ds.payments += _payments(inv, profile, random.Random(f"{seed}:{number}"), as_of)
            return inv

        # Annual prepaid license -> deferred revenue. Renewal months are spread over the year.
        if product == "Data":
            renewal_month = data_customers.index(name) * 5 % 12 + 1
            amount = round(crng.choice([30000, 40000, 50000]) * deal_scale / 2, -2)
            for year in range(start.year - 1, as_of.year + 1):
                d = date(year, renewal_month, 1)
                if d > as_of:
                    continue
                # A term that began before the window still earns revenue inside it.
                inv = bill(0, d, amount, "data", "deferred",
                           "Annual data license (12 months, billed upfront)") if d >= start else None
                for k in range(12):
                    m = _month_start(d, k)
                    if start <= m <= as_of:
                        ds.revenue.append(RevenueLine(cid, m.strftime("%Y-%m"), "data",
                                                      round(amount / 12, 2), cur, inv.id if inv else None))

        for k in range(months):
            m = _month_start(start, k)
            rng = random.Random(f"{seed}:{cid}:{m:%Y-%m}")
            age = max(_months_between(GROWTH_START, m), 0)
            lines = []                           # line no., issue date, category, net, description
            if "usage_billing" in modules:
                # invoice is derived from the usage batch, so calculator and billing agree
                batch = UsageBatch(cid, m.strftime("%Y-%m"), units=150 + age * 6 + rng.randint(0, 25),
                                   rate_per_unit=24.0, base_fee=1500.0, tax_rate=0.0, hw_share=0.25)
                if _month_end(m) <= as_of:
                    ds.usage.append(batch)
                lines.append((1, _month_end(m), "subscription", batch.subtotal,
                              f"Usage billing - {batch.units} units - {m:%b %Y}"))
            elif "Subscription" in product:
                units = int(100 * scale) + age * 2 + rng.randint(0, 6)
                lines.append((1, m.replace(day=cycle_day), "subscription", round(units * price, 2),
                              f"Platform subscription - {units} units - {m:%b %Y}"))
            if "HW" in product and (m.month + idx) % (2 if product == "HW" else 3) == 0:
                qty = int(rng.choice([40, 60, 90]) * deal_scale)
                lines.append((2, m.replace(day=rng.randint(3, 26)), "hardware", round(qty * rng.choice([95, 140, 189]), 2),
                              f"Hardware shipment - {qty} devices"))
            if product == "Data" and rng.random() < 0.7:
                lines.append((3, _month_end(m), "data", round(rng.choice([2500, 4800, 7500]) * scale, 2),
                              f"Data usage - {m:%b %Y}"))
            for line, issue, cat, net, desc in lines:
                inv = bill(line, issue, net, cat, "new", desc)
                if inv:
                    ds.revenue.append(RevenueLine(cid, m.strftime("%Y-%m"), cat, net, cur, inv.id))

        ds.contracts += [
            ContractTerm(cid, "Master agreement", f"{product} services agreement",
                         f"Term 24 months · Net {terms} · auto-renew"),
            ContractTerm(cid, "Price list", "Unit pricing",
                         "Subscription per unit / month · HW per device · volume tiers"),
        ]
        if profile == "disputed":
            ds.contracts.append(ContractTerm(cid, "Amendment", "SLA credit clause",
                                             "Service credits up to 10% of monthly fee"))

    _actions(ds, as_of)
    return ds


SYMBOL = {"USD": "$", "EUR": "€", "ILS": "₪"}


def _money(amount: float, cur: str) -> str:
    return f"{SYMBOL.get(cur, cur + ' ')}{amount:,.0f}"


def _actions(ds: Dataset, as_of: date) -> None:
    """Up Next items. The first four are derived from the data, so they always
    match Receivables and Dunning; the rest are fictional context."""
    from ..aging import dunning, open_items

    cid = {c.name.split()[0]: c.id for c in ds.customers}
    items = open_items(ds, as_of)
    overdue = {(g["customer_id"], g["currency"]): g for g in dunning(ds, items)}
    disputed = {cid["Juniper"]}
    out: list[tuple] = []   # (kind, customer_id, urgency, title, body, tag)

    # 1. Escalate the largest overdue exposure that is 60+ days late (disputes are handled separately).
    worst = max((g for g in overdue.values() if g["max_days"] >= 60 and g["customer_id"] not in disputed),
                key=lambda g: g["total"], default=None)
    if worst:
        n = len(worst["invoices"])
        out.append(("action", worst["customer_id"], "high",
                    f"Escalate {_money(worst['total'], worst['currency'])} overdue",
                    f"{n} invoice{'s' if n > 1 else ''}, oldest {worst['max_days']} days late. Send a final notice, "
                    "copy the account owner, and put new orders on credit hold until a payment date is agreed.",
                    "Escalation"))

    # 2. Unapplied cash on an account that also has overdue invoices: match before chasing.
    cash = [p for p in ds.payments if p.invoice_id is None and p.kind == "payment" and p.date <= as_of
            and (p.customer_id, p.currency) in overdue]
    if cash:
        p = max(cash, key=lambda x: x.amount)
        g = overdue[(p.customer_id, p.currency)]
        rest = max(g["total"] - p.amount, 0)
        out.append(("action", p.customer_id, "high",
                    f"Apply {_money(p.amount, p.currency)} unapplied payment",
                    f"Received {p.date.day} {p.date:%b} with no remittance advice while {_money(g['total'], p.currency)} is overdue. "
                    f"Ask AP which invoices it covers; applying it cuts past due to {_money(rest, p.currency)} "
                    "before anyone sends a reminder.",
                    "Cash application"))

    # 3. Annual license renewing in 45-150 days: still time to quote and invoice ahead of the new term.
    renewals = []
    for inv in ds.invoices:
        if inv.kind == "deferred":
            end = date(inv.issue_date.year + 1, inv.issue_date.month, min(inv.issue_date.day, 28))
            if 45 <= (end - as_of).days <= 150:
                renewals.append((end, inv))
    if renewals:
        end, inv = min(renewals, key=lambda x: x[0])
        out.append(("action", inv.customer_id, "medium",
                    f"Renewal due {end.day} {end:%b %Y}: {_money(inv.total, inv.currency)} license",
                    f"Annual data license ends in {(end - as_of).days} days. Send the renewal quote now and issue the "
                    "invoice 30 days before the new term, so payment falls due as the new term starts.",
                    "Renewal"))

    # 4. Promise to pay: the largest other overdue account, never one already in a card above.
    taken = {o[1] for o in out} | disputed
    promised = max((g for g in overdue.values() if g["customer_id"] not in taken),
                   key=lambda g: g["total"], default=None)
    if promised:
        pay_run = as_of + timedelta(days=(3 - as_of.weekday()) % 7 or 7)    # their next Thursday run
        out.append(("action", promised["customer_id"], "medium",
                    f"Confirm promised payment on {pay_run.day} {pay_run:%b}",
                    "AP promised to include the oldest invoices in their next payment run. Check receipts that day; "
                    "if nothing arrives, call rather than email.", "Promise to pay"))

    # Fictional context: actions without figures, then digest.
    out += [
        ("action", cid["Juniper"], "medium", "Close the SLA credit dispute",
         "Customer is short-paying invoices against the SLA clause. Agree the credit amount with the account owner, "
         "issue one credit note, and ask for the remaining balance in the same email.", "Dispute"),
        ("action", cid["Meridian"], "low", "Resubmit invoice through the supplier portal",
         "The city's portal rejected the latest invoice for a missing PO number. Resubmit with the PO; "
         "their 60-day payment clock only starts on acceptance.", "Portal rejection"),
        ("digest", cid["Cobalt"], "low", "Switched to ACH auto-debit",
         "Payments now settle on the due date automatically. Expect this account to drop out of dunning.", "Payment method"),
        ("digest", cid["Ember"], "medium", "Fleet expansion next quarter",
         "Adding roughly 40% more units. Usage invoices will grow; check the credit limit before the first larger invoice.",
         "Growth"),
        ("digest", cid["Quillstone"], "low", "Year-end AP freeze from 15 Dec",
         "Their fiscal year closes 31 Dec and AP stops paying mid-December. Issue December invoices early.", "Year-end"),
        ("digest", cid["Kestrel"], "low", "New controller, new approval workflow",
         "Invoice approvals move to a new AP system next month. Confirm the new billing contact before the next reminder.",
         "Contact change"),
    ]
    for kind, customer, urg, title, body, tag in out:
        # stable id per customer + topic, so saved/dismissed state in the browser follows the item
        item_id = "wn-" + customer + "-" + "".join(ch for ch in tag.lower() if ch.isalnum())
        # posted 0-9 days ago; the date holds still for ten days instead of moving with every build
        posted = as_of - timedelta(days=(as_of.toordinal() + random.Random(item_id).randint(0, 9)) % 10)
        ds.actions.append(ActionItem(item_id, customer, kind, title, body, urg, tag, posted))
