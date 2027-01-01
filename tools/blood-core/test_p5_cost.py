"""Arithmetic controls only. None of these values are benchmark results."""
from decimal import Decimal
import unittest

from p5_cost import CONTROLS, evaluate


def sample():
    controls = {k: "fixture" for k in CONTROLS}
    controls["tariff_date"] = "2027-01-01"
    trials = []
    for i in range(10):
        call = dict(uncached=5, cache_read=3, cache_write=1, output=1, reasoning=0,
                    guide_tokens=4, model_usd=Decimal("0.02"), tools_usd=Decimal("0.01"))
        trials.append(dict(id=str(i), language="rust" if i % 2 else "blood",
                           accepted=i != 0, calls=[call.copy() for _ in range(1 if i % 2 else 3)]))
    return dict(controls=controls, trials=trials)


class Accounting(unittest.TestCase):
    def test_inclusive_threshold_and_failed_work(self):
        report = evaluate(sample())
        self.assertEqual(report["cost_signal"], "hold")
        self.assertEqual(report["blood_over_rust"], {"tokens": 3, "usd": 3})
        self.assertEqual(report["blood"]["tokens_per_success"], Decimal("37.5"))
        self.assertEqual(report["blood"]["trials"][0]["guide_share"], Decimal("0.4"))

    def test_missing_is_not_zero(self):
        data = sample()
        for row in data["trials"]:
            row["calls"] = row["calls"][:1]
        data["trials"][0]["calls"][0]["tools_usd"] = None
        result = evaluate(data)
        self.assertIsNone(result["blood_over_rust"]["usd"])
        self.assertEqual(result["cost_signal"], "incomplete")

    def test_reject_partial_or_repeated_runs(self):
        for key, value in (("id", "1"), ("language", "rust"), ("calls", [])):
            data = sample()
            data["trials"][0][key] = value
            with self.assertRaises(ValueError):
                evaluate(data)
        data = sample()
        data["trials"].pop()
        with self.assertRaises(ValueError):
            evaluate(data)


if __name__ == "__main__":
    unittest.main()
