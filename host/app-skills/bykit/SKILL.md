---
name: bykit
description: Use for bykit CLI commands, flags, edits and OS tips.
---

# bykit

Compact, paged CLI bundled on `PATH` for all sessions. Run `bykit <cmd> --help` for full flags.

## When to use `bykit` vs. native tools

- **1-2 small files**: keep native `Read` / `Edit` tools (zero overhead).
- **3+ related files or bulk rewrites**: apply one atomic `bykit edit` patch via stdin instead of many sequential single-file edits.
- **Multi-file reads, AST & search**: use `bykit map`, `bykit find`, `bykit read a.ts:1-80 b.ts:1-60`, `--outline`, `--symbol`, `refs`, `deps`.
- **Tests, builds & diffs**: use `bykit run -- <cmd>` (errors first, full log path, real exit code) instead of piping through `| tail` or `| grep`, and `bykit diff`.
- **Structured data & local dev**: use `bykit json`, `bykit sql`, `bykit env`, `bykit port`, `bykit wait`, `bykit http`, `bykit serve`.
- **Never write files via python, node, sed, or shell scripts** — use native edits or `bykit edit` / `bykit replace` so LF/CRLF, BOM, and UTF-8 stay intact.

## Atomic multi-file `bykit edit` grammar

Feed a raw patch on stdin (`bykit edit` writes the files atomically; if any hunk fails, nothing is written). Context and `-`/`+` lines must be complete whole lines and match uniquely once:

```text
*** src/a.ts
 unchanged context line
-export const limit = 1;
+export const limit = 2;
*** src/b.ts
-export const retries = 1;
+export const retries = 2;
*** create src/new.ts
export const created = true;
```

Mid-line fragment replacement:

```text
*** src/a.ts
@@ old
old text
@@ new
new text
@@ end
```

Shell invocation (pick by your active shell):

- **Bash / Git Bash / zsh**: `bykit edit <<'PATCH' ... PATCH`
- **PowerShell (UTF-8)**: `@' ... '@ | bykit edit`
- **Any shell (JSON plan)**: `bykit edit --file plan.json`

## Code exploration

- `bykit map [--depth 2]` — repo overview
- `bykit find 'PAT' PATH --glob '*.ts' [--files | --count | -C 3]` — search files and content
- `bykit symbol NAME PATH [--body]` — locate symbol definitions
- `bykit refs NAME PATH` — find symbol references
- `bykit deps FILE` — inspect file imports and dependents
- `bykit read FILE --outline` / `--symbol NAME` / `--lines A:B` — bounded reads; supports multi-range `bykit read a.ts:40-90 b.ts:10-30`
- `bykit batch --file plan.json` — run multiple read/query operations in one call

## Safe refactors, commands, logs & git

- `bykit replace OLD NEW PATH` — dry-run bulk replace; add `--apply` to write
- `bykit mv OLD NEW --refs` — move or rename a file and update references
- `bykit run -- <cmd>` — surfaces errors first, saves a full log file, and preserves the real exit code
- `bykit check` — run project verification checks with compact diagnostics
- `bykit diff` / `bykit diff --file PATH` — compact git diff
- `bykit history FILE [--lines A:B] [--blame]` — commit history and blame
- `bykit log FILE [--match REGEX]` — filter large log files

## Structured data & local dev

- `bykit json FILE a.b [--keys | --set | --delete | --has | --missing-in | --unused-in]` — query or edit JSON/YAML/TOML and locale keys
- `bykit sql app.db 'SELECT ...'` — query SQLite, CSV, or JSONL
- `bykit env .env --compare .env.example` — compare environment files
- `bykit wait PORT_OR_URL` · `bykit port PORT [--kill]` · `bykit http :PORT/path` · `bykit serve DIR`

## Paging & boundaries

- Output is paged: use `--page N`, `--budget N`, and `--all` only when every result is needed. Never pipe `bykit` through `head`, `tail`, or `grep`.
- For local web page checks or screenshots, prefer Bycoda's `headless.page` or `browser.*` tools instead of writing ad-hoc Playwright scripts or calling raw `bykit page`/`shot`.
- Never run `bykit hook install` unless the owner explicitly asks (it writes workspace provider config files).
