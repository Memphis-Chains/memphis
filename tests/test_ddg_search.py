import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/ddg-search.py"


def load_script():
    spec = importlib.util.spec_from_file_location("ddg_search", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


PAGE = (
    '<div class="result__body">'
    '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.test%2Fa%3Fx%3D1&amp;rut=z">Example A</a>'
    '<a class="result__snippet">First <b>snippet</b> here</a></div>'
    '<div class="result__body">'
    '<a class="result__a" href="https://example.test/b">Example B</a>'
    '<a class="result__snippet">Second snippet</a></div>'
)


class DdgSearch(unittest.TestCase):
    def setUp(self):
        self.mod = load_script()

    def test_parse_unwraps_uddg_and_strips_tags(self):
        results = self.mod.parse_results(PAGE)
        self.assertEqual(len(results), 2)
        self.assertEqual(results[0]["url"], "https://example.test/a?x=1")
        self.assertEqual(results[0]["title"], "Example A")
        self.assertEqual(results[0]["snippet"], "First snippet here")
        self.assertEqual(results[1]["url"], "https://example.test/b")

    def test_parse_respects_limit(self):
        self.assertEqual(len(self.mod.parse_results(PAGE, 1)), 1)

    def test_recipe_headers(self):
        self.assertIn("Chrome/", self.mod.BROWSER_UA)
        self.assertTrue(self.mod.ACCEPT_LANGUAGE.startswith("pl-PL"))
        self.assertEqual(self.mod.ENDPOINT, "https://html.duckduckgo.com/html/")

    def test_search_returns_nothing_on_non_200(self):
        self.mod.fetch = lambda query, attempt=0: (202, "anomaly")
        payload = self.mod.search("q")
        self.assertEqual(payload["status"], 202)
        self.assertEqual(payload["count"], 0)

    def test_search_parses_on_200(self):
        self.mod.fetch = lambda query, attempt=0: (200, PAGE)
        payload = self.mod.search("q")
        self.assertEqual(payload["status"], 200)
        self.assertEqual(payload["count"], 2)

    def test_main_exit_code_reflects_results(self):
        self.mod.search = lambda query, limit=10: {
            "query": query, "status": 202, "count": 0, "results": []
        }
        self.assertEqual(self.mod.main(["q"]), 1)
        self.mod.search = lambda query, limit=10: {
            "query": query, "status": 200, "count": 1,
            "results": [{"n": 1, "title": "t", "url": "u", "snippet": "s"}],
        }
        self.assertEqual(self.mod.main(["--limit", "3", "q"]), 0)

    def test_main_rejects_empty_query(self):
        self.assertEqual(self.mod.main(["  "]), 2)


if __name__ == "__main__":
    unittest.main()
