"""Aggregate provider accounting for the paired P5 trial. Never read prompts or keys."""
from datetime import date
from decimal import Decimal
import json
from statistics import median
import sys

from recover_snapshot import unique_fields

TOKENS = ("uncached", "cache_read", "cache_write", "output", "reasoning")
USD = ("model_usd", "tools_usd")
CONTROLS = {"task", "baseline", "model", "revision", "reasoning", "tools", "host",
            "limits", "cache_policy", "tariff", "tariff_date"}


def require(ok):
    if not ok:
        raise ValueError("invalid or incomplete P5 ledger")


def total(values):
    return sum(values) if None not in values else None


def ratio(a, b):
    if a is None or not b:
        return None
    return Decimal(a) / Decimal(b)


def trial(item):
    require(set(item) == {"id", "language", "accepted", "calls"})
    calls = item["calls"]
    require(type(calls) is list and calls and type(item["accepted"]) is bool)
    for call in calls:
        require(set(call) == set(TOKENS + USD) | {"guide_tokens"})
        require(all(type(call[k]) is int and call[k] >= 0 for k in TOKENS + ("guide_tokens",)))
        require(call["guide_tokens"] <= sum(call[k] for k in TOKENS[:3]))
        for key in USD:
            money = call[key]
            require(money is None or type(money) in (int, Decimal) and Decimal(money).is_finite()
                    and money >= 0)
    data = {k: total([c[k] for c in calls]) for k in TOKENS + USD + ("guide_tokens",)}
    tokens = sum(data[k] for k in TOKENS)
    require(tokens > 0)
    return dict(data, id=item["id"], accepted=item["accepted"], calls=len(calls),
                tokens=tokens, usd=total([data[k] for k in USD]),
                guide_share=ratio(data["guide_tokens"], tokens),
                guide_calls=sum(c["guide_tokens"] > 0 for c in calls),
                cache_share=ratio(data["cache_read"], sum(data[k] for k in TOKENS[:3])))


def summary(rows):
    accepted = sum(row["accepted"] for row in rows)
    out = dict(accepted=accepted, trials=rows)
    for metric in ("tokens", "usd"):
        values = [row[metric] for row in rows]
        out["median_" + metric] = median(values) if None not in values else None
        out[metric + "_per_success"] = ratio(total(values), accepted)
    return out


def evaluate(ledger):
    require(set(ledger) == {"controls", "trials"})
    controls = ledger["controls"]
    require(set(controls) == CONTROLS and all(type(x) is str and x.strip() for x in controls.values()))
    date.fromisoformat(controls["tariff_date"])
    trials = ledger["trials"]
    require(type(trials) is list and len(trials) == 10)
    require(all(type(t["id"]) is str and t["id"].strip() for t in trials))
    require(len({t["id"] for t in trials}) == 10)
    for pos in range(0, 10, 2):
        require({t["language"] for t in trials[pos:pos + 2]} == {"blood", "rust"})
    report = {lang: summary([trial(t) for t in trials if t["language"] == lang])
              for lang in ("blood", "rust")}
    ratios = {key: ratio(report["blood"]["median_" + key], report["rust"]["median_" + key])
              for key in ("tokens", "usd")}
    status = "below_threshold"
    if None in ratios.values() or any(not report[k]["accepted"] for k in report):
        status = "incomplete"
    if any(v is not None and v >= 3 for v in ratios.values()):
        status = "hold"
    return dict(report, blood_over_rust=ratios, cost_signal=status)


if __name__ == "__main__":
    try:
        data = json.load(sys.stdin, parse_float=Decimal, object_pairs_hook=unique_fields)
        print(json.dumps(evaluate(data), default=str, indent=2))
    except (ValueError, KeyError, TypeError, ArithmeticError, RecursionError):
        sys.exit("invalid P5 accounting data")
