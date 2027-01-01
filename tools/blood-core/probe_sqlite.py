"""Compare a trusted bsqlite CLI with SQLite on disposable synthetic data only."""

from contextlib import closing
import math
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

SQLITE = Path(__file__).resolve().parents[2] / "src/infra/storage/sqlite"


def search_contract():
    schema = (SQLITE / "client.ts").read_text().split("// Migration v9:", 1)[1]
    ddl = schema.split("db.exec(`", 1)[1].split("`);", 1)[0]
    repository = (SQLITE / "repositories/memory-search-repository.ts").read_text()
    query = repository.split("const baseSql = `", 1)[1].split("`;", 1)[0]
    suffix = " AND e.chain_name = ? ORDER BY rank ASC LIMIT ?"
    if "{baseSql}" + suffix + "`" not in repository or query.count("?") != 1:
        raise ValueError("Review the current search query before running the probe")
    return ddl, query, suffix


def probe(cli, directory):
    checks = []

    def report(name, passed, detail=""):
        checks.append(passed)
        print(name, "PASS" if passed else "FAIL", detail)

    def run(file, sql):
        return subprocess.run(
            [cli, file, sql], text=True, capture_output=True, check=False,
            cwd=directory, timeout=15, stdin=subprocess.DEVNULL,
        )

    ddl, query, suffix = search_contract()
    # Only the three fixed values below cross the CLI boundary.
    sql = query.replace("?", """'"budżet"'""") + suffix.replace("?", "'journal'", 1).replace("?", "5")
    file = directory / "search.sqlite"
    with closing(sqlite3.connect(file)) as db:
        db.executescript(ddl)
        db.executemany(
            """INSERT INTO memory_search_entries
               (source_key,chain_name,block_index,block_hash,block_type,content,summary,indexed_at)
               VALUES (?, ?, 1, 'h', 'note', ?, 'limit', '2027-01-01')""",
            [("a", "journal", "Mój budżet to 30 zł"), ("b", "other", "budżet")],
        )
        db.commit()
        expected = db.execute(query + suffix, ('"budżet"', "journal", 5)).fetchall()
        if len(expected) != 1 or expected[0][0] != "a" or "[budżet]" not in expected[0][-2]:
            raise ValueError("Unexpected SQLite reference result")
    where = """ FROM memory_search_fts WHERE memory_search_fts MATCH '"budżet"';"""
    match = run(file, "SELECT count(*)" + where)
    report("fts5-match", match.returncode == 0 and match.stdout == "2\n", match.stderr.strip())
    snippet = run(file, "SELECT snippet(memory_search_fts, 0, '[', ']', ' ... ', 12)" + where)
    report("fts5-snippet", snippet.returncode == 0 and sorted(snippet.stdout.splitlines()) ==
           ["Mój [budżet] to 30 zł", "[budżet]"], snippet.stderr.strip())
    ranked = run(file, "SELECT bm25(memory_search_fts, 5.0, 1.2, 2.0) FROM memory_search_fts"
                 + sql.split("FROM memory_search_fts", 1)[1].replace("ORDER BY rank ASC", ""))
    report("fts5-bm25", ranked.returncode == 0 and
           math.isclose(float(ranked.stdout), expected[0][-1], rel_tol=1e-6), ranked.stderr.strip())
    result = run(file, sql)
    row = result.stdout.removesuffix("\n").split("\t")
    same = result.returncode == 0 and row[:-1] == list(map(str, expected[0][:-1]))
    report("fts5-search", same and math.isclose(float(row[-1]), expected[0][-1], rel_tol=1e-6),
           result.stderr.strip() or repr(row[-2:]))

    file = directory / "writer.sqlite"
    with closing(sqlite3.connect(file)) as db:
        if db.execute("PRAGMA journal_mode=WAL").fetchone() != ("wal",):
            raise ValueError("WAL unavailable")
        db.execute("PRAGMA wal_autocheckpoint=0")
        db.execute("CREATE TABLE receipts (id INTEGER PRIMARY KEY)")
        if db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone() != (0, 0, 0):
            raise ValueError("Could not reset the synthetic WAL")
        db.execute("INSERT INTO receipts VALUES (1)")
        db.commit()
        if Path(str(file) + "-wal").stat().st_size <= 32:
            raise ValueError("No outstanding WAL frame")
        read = run(file, "SELECT id FROM receipts;")
        report("wal-read", read.returncode == 0 and read.stdout == "1\n", read.stderr.strip())
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT INTO receipts VALUES (2)")
        busy = run(file, "INSERT INTO receipts VALUES (3);")
        db.rollback()
        report("wal-busy", busy.returncode == 1 and "database is locked" in busy.stderr,
               busy.stderr.strip())
        write = run(file, "BEGIN IMMEDIATE; INSERT INTO receipts VALUES (4); COMMIT;")
        report("wal-write", write.returncode == 0, write.stderr.strip())
    with closing(sqlite3.connect(file)) as db:
        ids = db.execute("SELECT id FROM receipts ORDER BY id").fetchall()
        valid = db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        report("wal-reopen", valid and ids == [(1,), (4,)], repr(ids))
    return all(checks)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: probe_sqlite.py /path/to/bsqlite")
    print("SQLite", sqlite3.sqlite_version)
    with tempfile.TemporaryDirectory(prefix="memphis-b0-") as tmp:
        raise SystemExit(0 if probe(Path(sys.argv[1]).resolve(strict=True), Path(tmp)) else 1)
