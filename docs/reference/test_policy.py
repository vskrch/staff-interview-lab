"""Runs every vector in cases.json against the oracle. The TypeScript port runs the
same file (docs/PLAN.md T6)."""
import json
import unittest
from pathlib import Path

from policy import Event, GateContext, aggregate, check_quote, check_utterance, gate

CASES = json.loads(Path(__file__).with_name("cases.json").read_text())


class GateTests(unittest.TestCase):
    def test_vectors(self):
        g = CASES["gate"]
        for case in g["cases"]:
            with self.subTest(case["name"]):
                self.assertEqual(gate(GateContext(**{**g["base"], **case["ctx"]})), case["expect"])


class UtteranceTests(unittest.TestCase):
    def test_vectors(self):
        u = CASES["utterance"]
        for case in u["cases"]:
            with self.subTest(case["name"]):
                got = check_utterance(case["action"], case["text"], case["number_sources"],
                                      case["candidate"], u["leak_phrases"])
                self.assertEqual(got, sorted(case["expect"]))


class QuoteTests(unittest.TestCase):
    def test_vectors(self):
        q = CASES["quote"]
        events = [Event(**e) for e in q["events"]]
        for case in q["cases"]:
            with self.subTest(f'{case["event_id"]}:{case["quote"]!r}'):
                self.assertEqual(check_quote(case["event_id"], case["quote"], events), case["expect"])


class AggregateTests(unittest.TestCase):
    def test_vectors(self):
        a = CASES["aggregate"]
        for case in a["cases"]:
            with self.subTest(case["name"]):
                got = aggregate(case["scores"], a["weights"], a["min_coverage_pct"])
                self.assertEqual(got["coverage_pct"], case["expect"]["coverage_pct"])
                if case["expect"]["overall"] is None:
                    self.assertIsNone(got["overall"])
                else:
                    self.assertAlmostEqual(got["overall"], case["expect"]["overall"], places=6)

    def test_mismatched_dimensions_rejected(self):
        with self.assertRaises(ValueError):
            aggregate({"requirements": 3}, {"requirements": 50, "sizing": 50}, 60)


if __name__ == "__main__":
    unittest.main()
