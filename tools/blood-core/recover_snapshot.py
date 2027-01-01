"""Independent reader for unsigned B0 and P1 exports. Python stdlib only."""
import hashlib
import json
import re
import sys

from recover import number, recover


def unique_fields(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj


def verified(line):
    block = json.loads(line.decode("utf-8"), object_pairs_hook=unique_fields)
    digest = block.pop("hash")
    if set(block) != {"timestamp", "index", "chain", "prev_hash", "data"}:
        raise ValueError
    data = block["data"]
    if set(data) != {"type", "content", "tags"} or not isinstance(data["content"], str):
        raise ValueError
    if not isinstance(data["tags"], list) or not all(isinstance(t, str) for t in data["tags"]):
        raise ValueError
    if type(block["index"]) is not int or not isinstance(block["timestamp"], str) or not block["timestamp"]:
        raise ValueError
    canonical = json.dumps(block, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    if digest != hashlib.sha256(canonical.encode()).hexdigest():
        raise ValueError
    return block, digest


def snapshot(raw):
    lines = raw.splitlines()
    if len(raw) > 8388608 or len(lines) != 10000:
        raise ValueError
    messages, events = [], b""
    first = restricted = ""
    previous_hash = "0" * 64
    for pos, line in enumerate(lines):
        block, digest = verified(line)
        data = block["data"]
        if pos == 9998:
            previous_hash = "0" * 64
        chain, index = ("journal", pos) if pos < 9998 else ("decisions", pos - 9998)
        if (block["chain"], block["index"], block["prev_hash"]) != (chain, index, previous_hash):
            raise ValueError
        previous_hash = digest
        content, tags = data["content"], data["tags"]
        if chain == "journal":
            if "session:b0" in tags:
                if not messages:
                    first = content
                messages.append(index)
            if "private" in tags:
                restricted = content
        else:
            if len(tags) != 2 or tags[0] != "b0" or not content.startswith("limit ") or "\n" in content:
                raise ValueError
            seq = index + 1
            if index:
                previous = recover(events)["limit"]
            events += f"{seq} {seq} {content}\n".encode()
            reason = tags[1]
    return dict(first=first, messages=messages, restricted=restricted, previous=previous,
                limit=recover(events)["limit"], reason=reason)


def project(raw, requested):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", requested):
        raise ValueError
    if len(raw) > 8388608 or not raw.endswith(b"\n"):
        raise ValueError
    header, *lines = raw.splitlines()
    version, journals, decisions = header.decode("ascii").split(" ")
    expected = {"journal": number(journals), "decisions": number(decisions)}
    if version != "p1" or not lines or sum(expected.values()) != len(lines):
        raise ValueError
    counts = dict.fromkeys(expected, 0)
    links = dict.fromkeys(expected, "0" * 64)
    revisions = {}
    messages = []
    first = ""
    previous = current = None
    for line in lines:
        block, digest = verified(line)
        chain = block["chain"]
        index = block["index"]
        if index != counts[chain] or block["prev_hash"] != links[chain]:
            raise ValueError
        counts[chain] += 1
        links[chain] = digest
        data = block["data"]
        tags, content = data["tags"], data["content"]
        match = re.fullmatch(r"case:([a-zA-Z0-9_-]{1,64})", tags[0])
        if not match:
            raise ValueError
        case = match.group(1)
        if chain == "journal":
            if (data["type"] != "journal" or len(tags) != 2 or
                    not re.fullmatch(r"session:[a-zA-Z0-9_-]{1,64}", tags[1])):
                raise ValueError
            if case == requested:
                if not messages:
                    first = content
                messages.append(index)
            continue
        prior = revisions.get(case, 0)
        revision = prior + 1
        parent = f"supersedes:{case}/{prior}" if prior else "initial"
        if (data["type"] != "decision" or len(tags) != 4 or not tags[3] or
                tags[1:3] != [f"revision:{revision}", parent]):
            raise ValueError
        op, source, value = content.split(" ")
        if op != "limit" or number(source) != prior:
            raise ValueError
        limit = dict(value=number(value), source=revision, supersedes=prior)
        revisions[case] = revision
        if case == requested:
            previous, current = current, dict(limit=limit, index=index, hash=digest, reason=tags[3])
    if counts != expected:
        raise ValueError
    if current is None:
        return None
    return dict(schema=1, case_id=requested, messages=messages, first=first,
                previous=previous, current=current)

if __name__ == "__main__":
    try:
        if len(sys.argv) == 1:
            result = snapshot(sys.stdin.buffer.read(8388609))
        elif len(sys.argv) == 3 and sys.argv[1] == "project":
            result = project(sys.stdin.buffer.read(8388609), sys.argv[2])
        elif len(sys.argv) == 3 and sys.argv[1] == "project-denied":
            result = None
        else:
            raise ValueError
        print(json.dumps(result, ensure_ascii=False))
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, RecursionError):
        sys.exit(2)
