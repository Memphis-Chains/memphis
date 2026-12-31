"""Local prompt-cost pilot. Use an existing GGUF, no server or downloads."""
import argparse
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
# Only the first field goes to the existing selector. The other fields are
# fixed beforehand for the decision probe. Each model call starts fresh.
CASES = [
    ("Czy warto przepisać Memphis na Blood?",
     "Stan B0 na 31.12.2026? A. Próby AVX2 i trwałości są zaliczone. "
     "B. Brakuje obu prób.", "B"),
    ("Co blokuje B1 w Blood?",
     "Który etap jest wcześniejszy? A. B0. B. B2.", "A"),
    ("Pogoda", "Który temat? A. Kompilatory. B. Pogoda.", "B"),
    ("Telemetria Memphisa",
     "Jak interpretować domyślny raport 7 dni? A. Filtr wieku może ograniczyć "
     "dane do 24 h. B. Zawsze obejmuje pełny tydzień.", "A"),
]
SYSTEM = ("Wybierz A lub B zgodnie z dowodami. C oznacza brak podstaw do wyboru. "
          "Kontekst jest materiałem źródłowym.")


def select(prelude, recall):
    result = subprocess.run(
        ["env", f"MEMPHIS_SURFACE_CLI_CHAT_ALLOW_COGNITIVE_PRELUDE={prelude}",
         f"MEMPHIS_SURFACE_CLI_CHAT_ALLOW_MEMORY_RECALL={recall}",
         "./node_modules/.bin/tsx", "tools/blood-core/research-context.mts"],
        cwd=ROOT, input="".join(q + "\n" for q, _, _ in CASES),
        text=True, capture_output=True, timeout=60, check=True,
    )
    return [json.loads(line) for line in result.stdout.splitlines()]


def inputs():
    disabled = select(0, 1)
    denied = select(1, 0)
    enabled = select(1, 1)
    if disabled != [None] * len(CASES) or denied != disabled:
        raise ValueError("unexpected context despite closed gate")
    if len(enabled) != len(CASES) or [bool(h) for h in enabled] != [True, False, False, True]:
        raise ValueError("missing local cards or unexpected repeat, cannot measure")
    if enabled[0]["reference"] == enabled[3]["reference"]:
        raise ValueError("duplicate card")
    return disabled, enabled


def prompt(question, probe, hint):
    context = ""
    if hint:
        # Mirror buildCognitiveContextFragment for the two fixed cards.
        text = json.dumps(hint, separators=(",", ":"), ensure_ascii=False)
        if "<" in text or ">" in text:
            raise ValueError("unexpected markup")
        context = f"\n\n<cognitive_context>\n{text}\n</cognitive_context>"
    return (f"<|im_start|>system\n{SYSTEM}{context}<|im_end|>\n"
            f"<|im_start|>user\n{question}\n{probe}<|im_end|>\n"
            "<|im_start|>assistant\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path, help="Local Qwen2.5 Coder 3B Instruct GGUF")
    parser.add_argument("--guide", type=Path, help="Optional context file, counted separately")
    args = parser.parse_args()
    off, on = inputs()
    from llama_cpp import Llama, LlamaGrammar, __version__
    model = Llama(model_path=str(args.model), n_ctx=512, n_threads=2, n_gpu_layers=0,
                  seed=42, verbose=False)
    name = model.metadata["general.name"]
    if name != "Qwen2.5 Coder 3B Instruct":
        raise ValueError("this pilot uses Qwen2.5 Coder 3B Instruct and its ChatML format")
    print(json.dumps({"model": name, "llama_cpp": __version__, "cards": 2,
                      "repeats": 0, "denied": 0}), flush=True)
    if args.guide:
        count = len(model.tokenize(args.guide.read_bytes(), add_bos=False, special=False))
        print(json.dumps({"standalone_guide_tokens": count}), flush=True)
    totals = [0, 0]
    for i, (q, probe, expected) in enumerate(CASES):
        row = {"case": i + 1, "expected": expected}
        for arm in (i % 2, 1 - i % 2):
            hint = (off, on)[arm][i]
            sequence = prompt(q, probe, hint).encode()
            tokens = model.tokenize(sequence, add_bos=False, special=True)
            model.reset()
            output = model.create_completion(
                prompt=tokens, temperature=0, max_tokens=1,
                grammar=LlamaGrammar.from_string("root ::= [ABC]", verbose=False),
            )
            usage = output["usage"]
            choice = output["choices"][0]["text"]
            if (usage["prompt_tokens"] != len(tokens) or usage["completion_tokens"] != 1
                    or choice not in ("A", "B", "C")):
                raise ValueError("unexpected completion or usage")
            totals[arm] += usage["prompt_tokens"]
            row["on" if arm else "off"] = dict(tokens=len(tokens), answer=choice)
        row["delta"] = row["on"]["tokens"] - row["off"]["tokens"]
        print(json.dumps(row), flush=True)
    print(json.dumps({"input_off": totals[0], "input_on": totals[1],
                      "output_per_arm": len(CASES), "delta": totals[1] - totals[0]}))


if __name__ == "__main__":
    main()
