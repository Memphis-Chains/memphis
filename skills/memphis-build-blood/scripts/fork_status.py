"""Read the public Blood fork, upstream and release refs. Never push or fetch."""

import json
import re
import subprocess
import sys

FORK = "Memphis-Chains/blood"
UPSTREAM = "anomalyco/blood"
B0_TAG = "v0.0.30"
B0_SHA = "c28f09053cb2fdabfd3bd6ee6aa8222ad3614309"


def get(path):
    result = subprocess.run(
        ["gh", "api", "--hostname", "github.com", "--method", "GET", "repos/" + path],
        check=True, capture_output=True, timeout=30,
    )
    return json.loads(result.stdout)


def tags(repo):
    refs = get(repo + "/git/matching-refs/tags/v")
    return {ref["ref"].removeprefix("refs/tags/"): ref["object"]["sha"]
            for ref in refs if re.fullmatch(r"refs/tags/v\d+\.\d+\.\d+", ref["ref"])}


def check():
    meta = get(FORK)
    if not (meta.get("fork") and meta["parent"]["full_name"] == UPSTREAM
            and meta["source"]["full_name"] == UPSTREAM and meta["default_branch"] == "dev"
            and meta["full_name"] == FORK and not meta["private"]):
        print("STOP: unexpected fork identity, visibility, default branch or parent")
        return 2

    delta = get(FORK + "/compare/dev...anomalyco:dev")
    behind, ahead = delta["ahead_by"], delta["behind_by"]  # GitHub compares upstream to our base.
    local, upstream = tags(FORK), tags(UPSTREAM)
    latest = get(UPSTREAM + "/releases/latest")["tag_name"]
    if not re.fullmatch(r"v\d+\.\d+\.\d+", latest) or latest not in upstream:
        print("STOP: latest release has no matching upstream tag")
        return 2

    print(f"{FORK} dev={delta['base_commit']['sha']} behind={behind} ahead={ahead}")
    print(f"upstream release={latest} B0 candidate={B0_TAG}")
    if upstream.get(B0_TAG) != B0_SHA or local.get(B0_TAG) != B0_SHA:
        print(f"STOP: missing or changed {B0_TAG} used by B0")
        return 2
    missing = sorted(upstream.keys() - local.keys())
    changed = sorted(tag for tag in upstream.keys() & local.keys() if upstream[tag] != local[tag])
    extra = sorted(local.keys() - upstream.keys())
    print(f"release refs: missing={missing} changed={changed} fork_only={extra}")
    if ahead or changed or extra or delta["status"] != ("ahead" if behind else "identical"):
        print("STOP: review differences and preserve fork history")
        return 2
    if behind or missing:
        print("Review upstream changes before a fast-forward or adding missing tags")
        return 1
    print("Branch and release refs agree")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(check())
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f"Unavailable fork status ({type(error).__name__}). Check gh and network access.",
              file=sys.stderr)
        sys.exit(3)
