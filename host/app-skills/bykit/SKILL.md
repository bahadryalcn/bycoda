---
name: bykit
description: Use for bykit CLI commands, flags, edits and OS tips.
---

# bykit

Compact, paged CLI bundled on `PATH` for all sessions. Run `bykit <cmd> --help` for full flags.

## When to use `bykit` vs. native tools

- **Reads and searches (MCP).** For one lookup, call the matching already-available specialist tool (`bykit_read`, `bykit_find`, `bykit_symbol`, `bykit_json`, `bykit_sql`, `bykit_log`, `bykit_diff`). If only `bykit_batch` is loaded or exposed (`--batch-only`), use a 1-item batch without an extra `ToolSearch` for a dedicated tool. If both are deferred, discover them together in one search. Group 2+ independent lookups (including already-known paths) in one `bykit_batch` `requests` array, e.g. `{"requests":[{"cmd":"read","path":"src/main.ts","lines":"1:40"},{"cmd":"find","pattern":"main","paths":["src"]}]}`. Wait for prerequisite results before dependent calls (if a search determines which files to read, search first, then group the relevant reads). Each batch item sets `cmd` plus that command's fields (per-item `page` is for `find` only; top-level `page` pages the batch). Keep native reads required for edits; use native tools or the CLI if MCP is unavailable or cannot handle the request.
- **Focused & repeat lookups.** Pass explicit `lines`, `symbol`, `at` (or `outline: true` for structure), or `full: true` when the whole file is required, to avoid a retry after auto-outline on large source files. Set top-level `changes_only: true` only when repeating the same non-empty `bykit_batch` requests within 60 seconds and the previous output is still available.
- **Tests, builds & diffs**: use `bykit run -- <cmd>` (errors first, full log path, real exit code) instead of piping through `| tail` or `| grep`, and `bykit diff`.
- **Code exploration & structural queries**: use `bykit map`, `bykit symbol`, `bykit refs`, `bykit deps`, `bykit find`, and `bykit read a.ts:1-80 b.ts:1-60` / `--outline` / `--symbol`.
- **Structured data & local dev**: use `bykit json`, `bykit sql`, `bykit env`, `bykit port`, `bykit wait`, `bykit http`, `bykit serve`.
- **File edits**: use your harness's native file tools when available; `bykit edit` (atomic multi-file stdin patch) and `bykit replace` (dry-run bulk replace) are available when helpful. On Windows, editing existing files via ad-hoc scripts can corrupt CRLF/LF, BOM, or UTF-8.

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
- For interactive or shared-browser web checks, always prefer Bycoda's `headless.page` or `browser.*` tools; `bykit page` and `bykit shot` are available for quick CLI fixture/image checks without replacing the shared browser.
- Never run `bykit hook install` unless the owner explicitly asks (it writes workspace provider config files).
