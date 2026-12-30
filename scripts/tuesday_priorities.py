"""Read public GitHub data and render the Tuesday digest in a disposable clone."""

from collections import Counter
import datetime
import json
import re
import subprocess
import sys


API = "https://api.github.com/repos/Memphis-Chains/memphis"
MAIN = "refs/remotes/origin/main"
FIX = re.compile(r"^(fix|feat|harden|atomic|guard|regression|implement|refactor|perf)", re.I)


def github(endpoint):
    result = subprocess.run(
        ["curl", "-q", "--fail", "--silent", "--show-error", "--max-time", "30",
         "--header", "Accept: application/vnd.github+json", f"{API}/{endpoint}"],
        capture_output=True, timeout=35,
    )
    if result.returncode:
        # Keep response bodies and headers out of the service log.
        status = re.search(rb"error: (\d{3})", result.stderr)
        reason = f"HTTP {status[1].decode()}" if status else f"curl {result.returncode}"
        raise ValueError(f"GitHub {endpoint} ({reason})")
    try:
        return json.loads(result.stdout)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ValueError(f"GitHub {endpoint} (niepoprawny JSON)") from None


def merged_report(tip):
    """Only trust a merged same-repository PR for this exact branch head."""
    project = "Memphis-Chains/memphis"
    pulls = github(f"commits/{tip}/pulls")
    if not isinstance(pulls, list):
        raise ValueError("nieprawidłowa odpowiedź o scaleniu raportu")
    for pr in pulls:
        if (pr.get("merged_at") and pr["head"]["sha"] == tip
                and pr["head"]["ref"] == "chore/priorities-weekly"
                and (pr["head"]["repo"] or {}).get("full_name") == project
                and pr["base"]["ref"] == "main" and pr["base"]["repo"]["full_name"] == project
                and re.fullmatch(r"[a-f0-9]{40}", pr["merge_commit_sha"])):
            return pr["merge_commit_sha"]
    return ""


def open_items():
    # The REST issues endpoint includes pull requests. A valid [] is meaningful.
    issues, pulls = [], []
    page = 1
    while True:
        items = github(f"issues?state=open&per_page=100&page={page}")
        if not isinstance(items, list) or len(items) > 100:
            raise ValueError("nieprawidłowa lista zgłoszeń")
        for item in items:
            number, title = item["number"], item["title"]
            if type(number) is not int or number < 1 or not isinstance(title, str) or not title.strip():
                raise ValueError("nieprawidłowy numer lub tytuł zgłoszenia")
            if "pull_request" in item:
                mergeable = github(f"pulls/{number}")["mergeable"]
                state = {True: "MERGEABLE", False: "CONFLICT", None: "w trakcie oceny"}[mergeable]
                pulls.append((number, title, state))
            else:
                issues.append((number, title))
        if len(items) < 100:
            return issues, pulls
        page += 1


def workflow_results():
    data = github("actions/runs?per_page=20")
    runs = data["workflow_runs"]
    total = data.get("total_count")
    if type(total) is not int or not isinstance(runs, list) or len(runs) != min(20, total):
        raise ValueError("niepełna lista przebiegów CI")
    failures = Counter()
    conclusions = Counter()
    for run in runs:
        name, result = run["name"], run["conclusion"]
        if not isinstance(name, str) or not name or (result is not None and not isinstance(result, str)):
            raise ValueError("nieprawidłowy przebieg CI")
        conclusions[result or "w toku"] += 1
        if result == "failure":
            failures[name] += 1
    return conclusions, failures


def weekly_kpi():
    # A scheduled run can start hours late and fall outside the last 20 runs.
    # Include its actual date so an older result cannot stand in for Monday.
    data = github("actions/workflows/weekly-runtime-kpi.yml/runs?event=schedule&per_page=1")
    runs, total = data["workflow_runs"], data["total_count"]
    if type(total) is not int or total < 0 or not isinstance(runs, list) or len(runs) != min(1, total):
        raise ValueError("niepełna lista uruchomień KPI")
    if not runs:
        return "KPI — brak zaplanowanych przebiegów."
    run = runs[0]
    number = run["id"]
    if type(number) is not int or number <= 0 or not re.fullmatch(r"[a-f0-9]{40}", run["head_sha"]):
        raise ValueError("nieprawidłowy identyfikator przebiegu KPI")
    day = datetime.date.fromisoformat(run["created_at"][:10])
    link = f"https://github.com/Memphis-Chains/memphis/actions/runs/{number}"
    label = f"[KPI z {day}]({link}) na `{run['head_sha'][:8]}`"
    if run["status"] != "completed":
        return f"{label} — w toku."
    jobs = github(f"actions/runs/{number}/jobs")["jobs"]
    job = next((item for item in jobs if item["name"] == "weekly-kpi"), None)
    if not job:
        raise ValueError("brak zadania weekly-kpi")
    steps = {step["name"]: step["conclusion"] for step in job.get("steps", [])}
    compute = steps.get("Compute weekly KPI") or "brak wyniku"
    publish = steps.get("Publish weekly KPI") or "brak wyniku"
    return f"{label} — obliczenia `{plain(compute)}`, publikacja `{plain(publish)}`."


def git(*args):
    return subprocess.check_output(["git", *args], text=True, timeout=90)


def branch_rows():
    refs = git("for-each-ref", "--format=%(refname) %(committerdate:short) %(symref)", "refs/remotes")
    for line in refs.splitlines():
        ref, date, symbolic = line.split(" ", 2)
        # A retry after a push must not generate a new report about that push.
        if symbolic or ref == MAIN or re.fullmatch(
            r"refs/remotes/origin/chore/priorities-weekly(?:-[0-9a-f]{12})?", ref
        ):
            continue
        count = int(git("rev-list", "--count", f"{MAIN}..{ref}"))
        if not count:
            continue
        # Both clean and conflicting merges print a tree ID. Only exit 1 means conflict.
        result = subprocess.run(
            ["git", "merge-tree", "--write-tree", "--name-only", "--no-messages", MAIN, ref],
            stdout=subprocess.PIPE, text=True, timeout=90,
        )
        if result.returncode == 0:
            state = "MERGEABLE"
        elif result.returncode == 1:
            files = result.stdout.splitlines()[1:]
            state = "CONFLICT"
            if files:
                state += f" ×{len(files)} → " + ", ".join(plain(f) for f in files[:4])
        else:
            result.check_returncode()
        branch = ref.removeprefix("refs/remotes/").removeprefix("origin/")
        yield f"| `{plain(branch)}` | +{count} | {date} | {state} |"


def plain(value):
    # A title or branch name must stay on one Markdown line and inside its cell.
    return " ".join(value.split()).replace("`", "'").replace("|", r"\|").replace("<", "&lt;")


def report():
    issues, pulls = open_items()
    conclusions, failures = workflow_results()
    subjects = git("log", MAIN, "--format=%s", "-400").splitlines()
    fixes = [s for s in subjects if FIX.match(s)]
    candidates = []
    for number, title in issues:
        mention = re.compile(rf"\bissue #{number}(?!\d)", re.I)
        match = next((s for s in fixes if mention.search(s)), None)
        if match:
            candidates.append(f"- [ ] **#{number}** {plain(title)[:72]} — `{plain(match)[:70]}`")
    branches = list(branch_rows())
    total = sum(conclusions.values())
    ci = [f"- **{n}×** `{plain(name)}`" for name, n in failures.most_common()]
    others = [f"{plain(k)} ×{v}" for k, v in conclusions.items() if k not in ("failure", "success")]
    if others:
        ci.append("- Pozostałe wyniki — " + ", ".join(others))
    if not total:
        ci.append("Brak przebiegów CI.")
    elif conclusions["success"] == total:
        ci.append(f"Wszystkie sprawdzone przebiegi zakończyły się sukcesem ({total}).")

    lines = [
        f"# Priorytety — tydzień {datetime.date.today().isoformat()}",
        "",
        f"Otwarte zgłoszenia {len(issues)} · PR {len(pulls)} · gałęzie poza main {len(branches)}",
        f"CI — sukcesy {conclusions['success']} · błędy {conclusions['failure']} · wszystkie przebiegi {total}",
        "",
        "> Raport generuje `crons/tuesday-code.sh` na podstawie GitHuba i `origin/main`. "
        "Zmiany zapisuj w zadaniach lub w generatorze.",
        "",
        "## A. Do sprawdzenia",
        "",
        "- [ ] Sprawdź wyniki CI z sekcji E." if conclusions["success"] < total
        else "- [ ] Porównaj stan zgłoszeń z bieżącym planem.",
        *(["- [ ] Sprawdź poprawki z sekcji B przed zamknięciem zgłoszeń."] if candidates else []),
        *(["- [ ] Przejrzyj otwarte PR z sekcji C."] if pulls else []),
        "",
        "## B. Otwarte zgłoszenia wspomniane w poprawkach na main",
        "",
        *(candidates or ["Brak dopasowań w ostatnich 400 tytułach commitów."]),
        "",
        "## C. PR do przeglądu",
        "",
        *([f"- [ ] **#{n}** [{state}] {plain(t)[:64]}" for n, t, state in pulls]
          or ["Brak otwartych PR."]),
        "",
        "## D. Gałęzie poza main z pominięciem gałęzi raportu",
        "",
        "| Gałąź | Commity | Ostatni | Stan |",
        "|---|---|---|---|",
        *branches,
        "",
        "## E. CI",
        "",
        *ci,
        "",
        weekly_kpi(),
        "",
        "## F. Decyzje operatora",
        "",
        "- [ ] Ustal, które rozbieżne gałęzie zachować lub scalić.",
        "- [ ] Osobno oceń potrzebę rotacji kluczy i retencję dzienników.",
        "",
        "## G. Plan długoterminowy",
        "",
        "- [Plan napraw i refaktoru](https://github.com/Memphis-Chains/memphis/tree/main/docs/plans/2026-10-12-memphis-refactor)",
        "- [Roadmapa produktu](https://memphis-v5.pl/roadmap/)",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--merged-report":
            print(merged_report(sys.argv[2]))
        elif sys.argv[1:] == ["--weekly-kpi"]:
            print(weekly_kpi())
        else:
            print(report())
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        # Invalid data must never become an empty queue, or a successful CI report.
        detail = str(error) if type(error) is ValueError else type(error).__name__
        sys.exit(f"Priorytety — nie udało się zebrać danych ({detail}).")
