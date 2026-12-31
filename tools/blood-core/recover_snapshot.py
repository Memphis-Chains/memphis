"""Independent reader for the unsigned B0 fixture. Python stdlib only."""
import hashlib
import json
import sys

from recover import recover


def snapshot(raw):
    lines = raw.splitlines()
    if len(raw) > 8388608 or len(lines) != 10000:
        raise ValueError
    messages, events = [], b""
    first = restricted = ""
    previous_hash = "0" * 64
    for pos, line in enumerate(lines):
        block = json.loads(line.decode("utf-8"))
        digest = block.pop("hash")
        # This fixture has exactly the three data fields covered by 1.x.
        data = block["data"]
        if set(data) != {"type", "content", "tags"}:
            raise ValueError
        canonical = json.dumps(block, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        if digest != hashlib.sha256(canonical.encode()).hexdigest():
            raise ValueError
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


if __name__ == "__main__":
    try:
        print(json.dumps(snapshot(sys.stdin.buffer.read(8388609))))
    except (ValueError, KeyError, TypeError, AttributeError):
        sys.exit(2)
