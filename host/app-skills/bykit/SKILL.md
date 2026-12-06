---
name: bykit
description: Use for bykit CLI commands, flags, edits and OS tips.
---

# bykit

Concise reference for `bykit 0.4.2`.

## Code exploration

- `bykit map [--depth 2]` — repo overview
- `bykit find 'PAT' PATH --glob '*.ts' [--files | --count | -C 3]` — search files and content
- `bykit symbol NAME PATH [--body]` — locate symbol definitions
- `bykit refs NAME PATH` — find symbol references
- `bykit deps FILE` — inspect file imports and dependents
- `bykit read FILE --outline` / `--symbol NAME` / `--lines A:B` — bounded reads; supports multi-range `bykit read a.ts:40-90 b.ts:10-30`
- `bykit batch --file plan.json` — run multiple read/query operations in one call

## Safe edits & refactors

- `bykit edit` — apply a raw patch or JSON plan on stdin (atomic; preserves encoding and LF/CRLF)
- `bykit replace OLD NEW PATH` — dry-run bulk replace; add `--apply` to write
- `bykit mv OLD NEW --refs` — move or rename a file and update references

## Commands, logs & git

- `bykit run -- <cmd>` — surfaces errors first, saves a full log file, and preserves the real exit code
- `bykit check` — run project verification checks with compact diagnostics
- `bykit diff` / `bykit diff --file PATH` — compact git diff
- `bykit history FILE [--lines A:B] [--blame]` — commit history and blame
- `bykit log FILE [--match REGEX]` — filter large log files

## Structured data & local dev

- `bykit json FILE a.b [--keys | --set | --delete | --has | --missing-in | --unused-in]` — query or edit JSON and locale keys
- `bykit sql app.db 'SELECT ...'` — query SQLite databases
- `bykit env .env --compare .env.example` — compare environment files
- `bykit wait PORT_OR_URL` — wait for a local port or URL to respond
- `bykit port PORT [--kill]` — inspect or free a local port
- `bykit http :PORT/path` — quick local HTTP request
- `bykit serve DIR` — serve a static directory locally

## OS guidance

- **Windows**: Prefer `bykit` over PowerShell/cmd and missing Unix tools (`rg`, `jq`, `sqlite3`, `lsof`). Never write files with scripts or heredocs to avoid BOM and CRLF corruption.
- **macOS & Linux**: Keep native tools for small single-file reads and edits; use `bykit` for repo maps and AST (`map`, `read --outline`/`--symbol`, `symbol`, `refs`, `deps`), compact command/diff output (`run --`, `diff`, `log`), structured data (`json`, `sql`), and atomic bulk edits (`replace --apply`, `edit`).

## Paging & boundaries

- Output is paged: use `--page N`, `--budget N`, and `--all` only when every result is needed. Never pipe `bykit` through `head`, `tail`, or `grep`.
- For web pages and screenshots, prefer Bycoda's `browser.*` and `headless.page` tools over raw `bykit page`/`shot`.
- Never run `bykit hook install` unless the owner explicitly asks (it writes workspace provider config files).
