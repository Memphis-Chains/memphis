"""Build the 1.x migration catalog in an isolated copy of the real Blood host."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

from verify_plan import DOCS, PLAN, main as verify_plan, table

SOURCE = DOCS.parent / "engine/blood"
LOOKUP = '''    if args.len() == 3 && args[0] == "catalog" {
        let row = memphis.core.catalog(args[1], args[2])
        let data = std.json.encode(row)
        std.sys.Stdio.write_out("$data\\n")?
        return 0
    }
'''
TYPES = """namespace memphis.core

// Descriptions from frozen 1.x manifests. A review flag cannot grant access.
@derive(std.Json)
pub struct InputField {
    pub position: u64
    pub name: str
    pub kind: str
    pub required: bool
    pub schema_json: str
}

@derive(std.Json)
pub struct ToolMetadata {
    pub tier: u64
    pub effect: str
    pub side_effecting: bool
    pub capabilities: str
    pub surfaces: str
    pub executors: str
    pub hidden: bool
    pub feature: str
    pub deprecated: bool
    pub review: bool
    pub fields: Vec<InputField>
}

@derive(std.Json)
pub struct CatalogRow {
    pub surface: str
    pub name: str
    pub position: u64
    pub scenarios: str
    pub route: str
    pub help: str
    pub tool: Option<ToolMetadata>
}

priv fn review(tier: u64, changes: bool) -> bool {
    changes && tier == 0
}

pub fn catalog(surface: str, name: str) -> Option<CatalogRow> {
    match surface {
        "tool" => catalog_tool(name),
        "cli" => catalog_cli(name),
        "tui" => catalog_tui(name),
        _ => .None,
    }
}
"""


def catalog():
    verify_plan()
    doc = (PLAN / "POKRYCIE.md").read_text()
    desktop = json.loads((DOCS / "generated/desktop-catalog.v1.json").read_text())
    tools = json.loads((DOCS / "generated/tool-manifest.v1.json").read_text())["tools"]
    mapping = {}
    for kind, header in [("tool", "| Próba | Nazwy w manifeście | Co przenieść |"),
                         ("cli", "| Próba | Nazwy CLI |")]:
        for domain, names, *_ in table(doc, header):
            for name in names.strip("`").split():
                mapping[kind, name] = domain
    for intervals, details in table(doc, "| Pozycje | Zachowanie i próba |"):
        for span in intervals.split(", "):
            bounds = list(map(int, span.split("–")))
            for pos in range(bounds[0], bounds[-1] + 1):
                mapping["tui", pos] = " ".join(sorted(set(re.findall(r"\bR\d+\b", details))))
    for kind, source in [("tool", tools), ("cli", desktop["cli"]), ("tui", desktop["tui"])]:
        for i, item in enumerate(source, 1):
            tool = None
            if kind == "tool":
                key = item["name"].removeprefix("memphis_")
                route, detail = item["policy"]["evaluator"], item["description"]
                effect = item["effect"]
                schema = item["inputSchema"]
                if schema["type"] != "object" or schema["additionalProperties"] is not False:
                    raise ValueError("review the shape of the tool input")
                fields = [dict(position=position, name=name, kind=spec.get("type", "union"),
                               required=name in schema.get("required", []),
                               schema_json=json.dumps(spec, ensure_ascii=False, separators=(",", ":")))
                          for position, (name, spec) in enumerate(schema["properties"].items(), 1)]
                tool = dict(tier=item["tier"], effect=effect["class"],
                            side_effecting=effect["sideEffecting"],
                            capabilities=" ".join(item["capabilities"]),
                            surfaces=" ".join(item["surfaces"]), executors=" ".join(item["executors"]),
                            hidden=item["gatewayHidden"], feature=item["featureFlag"] or "",
                            deprecated=item["deprecated"],
                            review=item["tier"] == 0 and effect["sideEffecting"], fields=fields)
            elif kind == "cli":
                key, route, detail = item["name"], "cli", "\n".join(item["usage"])
            else:
                key, route, detail = i, item["route"], item["display"]
            yield dict(surface=kind, name=item.get("name", item.get("display")), position=i,
                       scenarios=mapping[kind, key], route=route, help=detail, tool=tool)


def literal(value):
    out = json.dumps(value, ensure_ascii=False)
    if "$" in out or "\\u" in out:
        raise ValueError("review catalog quoting")
    return out


def generate(folder, rows):
    (folder / "core").mkdir(parents=True)
    for pattern in ("*.blood", "core/*.blood"):
        for file in SOURCE.glob(pattern):
            shutil.copyfile(file, folder / file.relative_to(SOURCE))
    main = folder / "main.blood"
    needle = "    let args = std.os.args()\n"
    if main.read_text().count(needle) != 1:
        raise ValueError("Blood host entry changed")
    main.write_text(main.read_text().replace(needle, needle + LOOKUP))
    (folder / "core/catalog.blood").write_text(TYPES)
    for kind in ("tool", "cli", "tui"):
        code = ["namespace memphis.core", "",
                f"pub fn catalog_{kind}(name: str) -> Option<CatalogRow> {{", "    match name {"]
        tests = ["namespace memphis.core", "", f'test "catalog {kind} positions and domains" {{']
        for row in rows:
            if row["surface"] != kind:
                continue
            key, pos = literal(row["name"]), row["position"]
            code.append(f"        {key} => .Some(CatalogRow {{")
            for field, value in row.items():
                if field != "tool":
                    code.append(f"            {field}: {literal(value)},")
            if row["tool"]:
                tool = row["tool"]
                code.append("            tool: .Some(ToolMetadata {")
                for field, value in tool.items():
                    if field == "fields":
                        if not value:
                            code.append("                fields: Vec.new<InputField>(),")
                            continue
                        code.append("                fields: [")
                        for item in value:
                            code.append("                    InputField {")
                            code.extend(f"                        {k}: {literal(v)},"
                                        for k, v in item.items())
                            code.append("                    },")
                        code.append("                ],")
                        continue
                    expr = literal(value) if field != "review" else (
                        f'review({tool["tier"]}, {literal(tool["side_effecting"])})')
                    code.append(f"                {field}: {expr},")
                code.append("            }),")
            else:
                code.append("            tool: .None,")
            code.append("        }),")
            tests.extend([
                f'    match catalog("{kind}", {key}) {{',
                "        .None => { assert false },",
                "        .Some(row) => {",
                f'            assert row.position == {pos}',
                f'            assert row.scenarios == {literal(row["scenarios"])}',
                f'            assert row.route == {literal(row["route"])}',
                "        },",
                "    }",
            ])
        code.extend(["        _ => .None,", "    }", "}", ""])
        tests.extend([f'    assert catalog("{kind}", "").is_none()', "}", ""])
        (folder / f"core/catalog_{kind}.blood").write_text("\n".join(code))
        (folder / f"core/catalog_{kind}_tests.blood").write_text("\n".join(tests))
    return describe(folder)


def describe(folder):
    digest = hashlib.sha256()
    counts = dict(source=0, tests=0, generated=0, generated_tests=0)
    for file in sorted(folder.rglob("*.blood")):
        data = file.read_bytes()
        digest.update(file.relative_to(folder).as_posix().encode() + b"\0" + data + b"\0")
        generated = file.name.startswith("catalog")
        test = file.name.endswith("_tests.blood")
        category = ("generated_tests" if test else "generated") if generated else (
            "tests" if test else "source")
        counts[category] += len(data.splitlines())
    if counts["source"] + counts["generated"] < 5000 or sum(counts.values()) > 10000:
        raise ValueError(f"unrepresentative size {counts}")
    return dict(lines=counts, sha256=digest.hexdigest())


def edit(folder):
    # Widen the read-only review list by one tier. No policy or executor changes.
    file = folder / "core/catalog.blood"
    if file.read_text().count("changes && tier == 0") != 1:
        raise ValueError("missing incremental change")
    file.write_text(file.read_text().replace("changes && tier == 0", "changes && tier <= 1"))
    return describe(folder)


def verify_binary(folder, rows, incremental):
    changed = 0
    for row in rows:
        wanted = row
        tool = row["tool"]
        if incremental and tool and tool["side_effecting"] and tool["tier"] == 1:
            wanted = dict(row, tool=dict(tool, review=True))
            changed += 1
        data = subprocess.check_output([folder / "memphis", "catalog", row["surface"], row["name"]],
                                       env={}, timeout=5)
        if json.dumps(json.loads(data), sort_keys=True) != json.dumps(wanted, sort_keys=True):
            raise ValueError(f"catalog mismatch at {row['surface']} {row['position']}")
    if incremental and not changed:
        raise ValueError("incremental change no longer observable")
    return changed
