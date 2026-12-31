# blood-chains

Third, independent arm for the *structural* invariants of `~/.memphis/chains`, written in
[Blood](https://blood-lang.org) 0.0.28. Read-only: it never writes to the chain directories.

```
$ memphis-bchains [chains-root]          # default: $HOME/.memphis/chains
chain                blocks      bytes   bad  gaps   brk   dup   mis
journal                1182    2142624     0     0     0     0     0
...
TOTAL                 11205   25766486     0     0     0     0     0
```

Columns: `bad` = file is not valid JSON / missing a required header field, `gaps` = index is not
`previous + 1`, `brk` = `prev_hash` is not the previous block's `hash`, `dup` = index repeats the
previous one, `mis` = block `chain` differs from the directory name (`*.backup*` dirs are compared
against the name before `.backup`). Exit code 1 when any column is non-zero, 0 when clean, 2 when
the root cannot be read.

It does not recompute hashes — that is `memphis_chain_verify` / `verifyChainIntegrity`. Its job is
to disagree loudly if the TS and Rust arms ever drift on ordering, gaps, or linkage.

## Build and test

```sh
blood check && blood test && blood build -o ~/.local/bin/memphis-bchains
```

Cross-checked against an independent Python scan on 2026-12-31: all 16 directories, 11205 blocks,
25766486 bytes, every counter identical.

## Host note

This box (i3-2120, Sandy Bridge) cannot run the prebuilt `blood` compiler natively — it declares
`x86-64-v3` and SIGILLs without AVX2. `~/.local/bin/blood` is a shim that runs the compiler under
`qemu-x86_64 -cpu max` with `BLOOD_CPU=generic` and `BLOOD_CC=~/.local/llvm21/usr/bin/clang-21`,
so emitted binaries are baseline x86-64 and run natively (~120 ms for the full scan).
