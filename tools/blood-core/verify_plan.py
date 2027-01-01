"""Verify the frozen 1.x catalogs against the Memphis 2.0 migration plan."""

from collections import Counter
import hashlib
import json
from pathlib import Path
import re

DOCS = Path(__file__).resolve().parents[2] / "docs"
PLAN = DOCS / "plans/memphis-2.0"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def catalog(name, expected_hash):
    raw = (DOCS / f"generated/{name}.v1.json").read_bytes()
    require(hashlib.sha256(raw).hexdigest() == expected_hash,
            f"Review {name} drift and update the baseline per ODBIOR before accepting it")
    return json.loads(raw)


def equal(label, actual, expected):
    a, b = Counter(actual), Counter(expected)
    require(a == b, f"{label} missing {dict(b - a)}, extra {dict(a - b)}")


def table(doc, header):
    def cells(line):
        return [cell.strip() for cell in line.strip("|").split("|")]

    tables = [block.splitlines() for block in doc.split("\n\n") if block.startswith("|")]
    matches = [rows for rows in tables if cells(rows[0]) == cells(header)]
    require(len(matches) == 1, f"Missing or ambiguous table {header}")
    rows = [cells(line) for line in matches[0][2:]]
    require(all(len(row) == len(cells(header)) and all(row) for row in rows),
            f"Incomplete row in {header}")
    return rows


def main():
    tools = catalog("tool-manifest", "a52786f2397fd9561255677296f683d0972b42448185ef54b730e7eae2abaa3a")["tools"]
    desktop = catalog("desktop-catalog", "ac96de9d0d1d5b1b6642003532e1145fb9736768753639363b6f7d7e250a6437")
    coverage = (PLAN / "POKRYCIE.md").read_text()
    migration = (PLAN / "MAKSIMUM-BLOOD.md").read_text()
    domains = table(migration, "| Próba | Moduł Blood | Pierwsza odpowiedzialność | Granica wykonania |")
    scenarios = {f"R{i:02}" for i in range(1, 17)}
    equal("domains", [row[0] for row in domains], scenarios)
    for header, names in [
        ("| Próba | Nazwy w manifeście | Co przenieść |", [t["name"].removeprefix("memphis_") for t in tools]),
        ("| Próba | Nazwy CLI |", [c["name"] for c in desktop["cli"]]),
    ]:
        rows = table(coverage, header)
        require(all(row[0] in scenarios for row in rows), "Unknown domain")
        equal(header, [n for row in rows for n in row[1].strip("`").split()], names)
    equal("desktop tools", [t["name"] for t in desktop["tools"]], [t["name"] for t in tools])
    positions = []
    for ranges, behavior in table(coverage, "| Pozycje | Zachowanie i próba |"):
        refs = set(re.findall(r"\bR\d+\b", behavior))
        require(refs and refs <= scenarios, "Missing or unknown TUI scenario")
        for interval in ranges.split(", "):
            bounds = [int(n) for n in interval.split("–")]
            require(len(bounds) <= 2 and 1 <= bounds[0] <= bounds[-1] <= len(desktop["tui"]),
                    f"Invalid TUI range {interval}")
            positions.extend(range(bounds[0], bounds[-1] + 1))
    equal("TUI", positions, range(1, len(desktop["tui"]) + 1))
    review = [t["name"].removeprefix("memphis_") for t in tools
              if t["tier"] == 0 and t["effect"]["sideEffecting"]]
    listed = re.findall(r"^Tier 0 · przegląd skutków · `([^`]+)`", migration, re.MULTILINE)
    require(len(listed) == 1, "Missing or ambiguous review list")
    equal("Tier 0 review", listed[0].split(), review)
    print(f"OK: {len(tools)} tools, {len(desktop['cli'])} CLI, {len(positions)} TUI,"
          f" {len(domains)} scenarios, {len(review)} Tier 0 effects for review")


if __name__ == "__main__":
    main()
