# S1 · Blood 0.0.28 — czy D3 („cała własna logika silnika w Blood") jest obronne?

**Stan na 31.12.2026, ~12:35 CET.** Źródła pierwotne: GitHub API (`anomalyco/blood`),
README + `.github/SECURITY.md` dla `v0.0.28`, `blood-lang.org/llms.txt`, pomiary lokalne
(ten host, Blood 0.0.28 `#de7e0ab5`). Nic tu nie jest „z recenzji" — liczby są z API z dziś.

## 1. Liczby (GitHub API, 31.12 ~12:32 UTC)

| Metryka | Wartość |
| --- | --- |
| Repo / licencja | `anomalyco/blood`, MIT, branch `dev` |
| Utworzone | 2026-12-12 (19 dni) |
| ★ / forki / otwarte issue | 30 550 / 1 508 / 4 216 |
| Commitów (paginacja) | ~7 060 (≈370/dzień) |
| Kontrybutorzy (anon) | ≤16 |
| Wydania | v0.0.19 (22.12) → v0.0.28 (30.12); 0.0.24–0.0.28 w 5 dni |
| Pobrania | ~1,30 mln przez 10 ostatnich wydań; 0.0.28 ~125 tys. |
| Zawartość wydania | `SHA256SUMS.txt`, `api-diff.txt`, `api-sigs.tar.gz`, `UPGRADE.md`; linux x86_64/arm64, macOS arm64, windows zip |
| Push | 2026-12-31 11:27 UTC |

Ocena: to nie jest projekt-hobbysta. Spółka Anomaly (OpenCode), MIT, publikuje api-diff przy
każdym wydaniu, ma instalator, skill dla agentów, LSP, edytory.

## 2. Wymagania platformy (README v0.0.28)

- macOS 15+ Apple Silicon; Linux x86-64: **glibc 2.27+, Clang 16+, Haswell/Zen+ (AVX2)**;
  Linux arm64: glibc 2.27+, Clang 16+, Graviton2/RPi 5; Windows 10/11: experimental.
- `BLOOD_CPU=generic` obniża wymóg CPU dla emitowanych binariów.
- Blood nie wysyła telemetrii i sam nie sprawdza aktualizacji (`blood update` ręcznie).
- Nasz host (i3-2120, Sandy Bridge, brak AVX2): kompilator chodzi pod QEMU TCG; emitowane
  binaria (generic) działają natywnie — to już zmierzone w POKRYCIE i potwierdzone dziś
  (`blood check` 0.59 s, `build` 4.3 s, `test` 3.0 s na 278-liniowym blood-chains).

## 3. Obietnice języka (README, niezmierzone przez nas)

Inkrementalny check (0,2 s na zmianę 1 linii w 3,6 mln linii według autorów), typowane usługi
w sygnaturach (`needs`, `provide` w testach), property-based testing + model checking
(`verify`), strukturalna współpraca (race/scope), `@derive` JSON/CLI/HTTP, natywne UI,
wbudowane biblioteki (SQL, HTTP, kompresja). Wasm 25–27% mniejszy od Rust po gzip; 2,37× od
ripgrep w ich benchmarku — **benchmarki wydawcy, nieaudytowane**. Do naszych porównań B1
liczą się tylko liczby zmierzone na naszym profilu.

## 4. Co mówi SECURITY.md v0.0.28 (brzmi dokładnie)

- „early pre-alpha… no backward compatibility before 1.0"; **„cryptography and TLS are
  unaudited. Do not use them in production."**
- Nieaudytowane: `std.crypto`, BLAKE3, `pkg/bls`, `pkg/jwt`, `pkg/kzg`, `pkg/merkle`,
  `pkg/secp256k1`, `pkg/tls`, `tls/io`, `http/tls`. Autorzy każą: TLS z przodu
  (Caddy/nginx/HAProxy) albo audytowana biblioteka natywna. `blood update` używa curl/gh.
- Ownership checker: „still accepts some unsafe programs".
- `requires`/`ensures` sprawdzane w runtime — to nie dowody.
- `std.Map` ma przewidywalny hash → `std.SecureMap` dla niezaufanych kluczy.
- Paczki z sieci nie mogą użyć unsafe/FFI; `allow_ffi: true` **nie jest sandboxem**.
- CI robi testy stałego czasu, ale: arm64 bez dynamicznego testu CT, buildy `--dev` bez CT
  („never use real secrets"), Argon2 poza testami.

## 5. Co to zmienia w D3

D3 już mówi: „zachować sprawdzone biblioteki SQLite, kryptografii, TLS i Matrix". SECURITY.md
Blooda potwierdza tę granicę po stronie języka — to dobra wiadomość dla D3, nie zła.

Nowe ryzyka, których plan nie nazywa:

1. **Wiek i tempo**: 19 dni, 5 wydań w 5 dni, 7k commitów, „no backward compat before 1.0".
   Mitygacja istnieje: `api-diff.txt` w każdym wydaniu, `blood rewrite --to X.Y.Z` (preview),
   numer kompilatora pinowany per projekt i pobierany automatycznie.
2. **Bus factor**: ~16 kontrybutorów, ale za projektem stoi Anomaly. MIT = fork możliwy;
   to nie gwarancja, tylko opcja.
3. **Ownership checker ma znane dziury** — a nasz silnik parsuje niezaufane dane (JSON bloków,
   wiadomości Matrix, wejścia narzędzi). „Memory-safe w Blood" nie jest dziś gwarancją
   bezpieczeństwa parsowania; B1 musi to sprawdzić na naszych danych.
4. **Podłoga platformy kompilatora**: AVX2 (Haswell/Zen) + Clang 16 + glibc 2.27.
   Na tym hoście tylko QEMU. Maszyna referencyjna B0 musi mieć AVX2, inaczej czasy
   kompilacji są zaniżone o rząd wielkości (QEMU TCG ≈ 10× wolniej).
5. **SQLite**: `bsqlite` ma własne ograniczenia SQL i współdzielenia plików (POKRYCIE już to
   notuje). B0: sprawdzić WAL, FTS5, busy-timeout, blokadę wyłączną.

## 6. Bramki B0 dla Blood (do wyniku tych pomiarów D3 zostaje „warunkowe")

1. Szkielet 5–10k linii: `blood check`/`build`/`test` na maszynie z AVX2 **i** na tym hoście.
2. Jedna prawdziwa operacja: `chain_append` + `chain_verify` na 10k blokach z golden vectors 1.x.
3. SQLite przez Blood: WAL+FTS5+transakcje (`bsqlite` vs własne wiązanie C); `flock` profilu.
4. Krypto wyłącznie przez sprawdzoną bibliotekę (Ed25519/AES-GCM/Argon2 z 1.x) — koszt FFI.
5. Trzy celowo niebezpieczne programy → jeśli kompilator je przyjmie: issue + wpis ryzyka;
   to blokuje deklarację „memory-safe", nie blokuje B0.
6. `blood rewrite` przy najbliższym wydaniu (0.0.29) — czy migracja jest mechaniczna.

## 7. Falsyfikator D3

D3 upada, jeśli w B0/B1: (a) pętla developera na AVX2 umiera na czasach kompilacji (próg do
ustalenia w B0), albo (b) SQLite przez Blood nie da WAL+FTS5+locka, albo (c) kompilator łapie
się na realnym unsafe w naszym kodzie parserów, albo (d) nie da się spełnić warunku
„stan czytelny bez Blood" (Rust/Python) — wtedy D3 wraca do operatora.

## 8. Wniosek

**D3: przyjmuję warunkowo** — jako eksperyment z bramkami B0–B1. Dowody: projekt realny i
szybki (30k★, 1,3 mln pobrań w 19 dni, MIT, api-diff w każdym wydaniu). Ryzyko: pre-alpha z
jawnie nieaudytowanym krypto/TLS i znanymi lukami owncheckera. Jedyna obronna wersja D3 to
ta, którą plan już szkicuje: **Blood na logikę, audytowane biblioteki na krypto/SQLite/TLS**.
