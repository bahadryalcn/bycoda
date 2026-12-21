---
name: bykit
description: Use for bykit CLI commands, flags, edits and OS tips.
---

# bykit

Compact, paged CLI for sessions with Bykit enabled. Run `bykit <cmd> --help` for full flags.

## When to use `bykit` vs. native tools

Use Bykit directly. Skip tool discovery. Stop when the result answers the question.

- Use `bykit json FILE` for an unfamiliar small config or `bykit json FILE KEY.PATH` for a known key. A slash is literal.
- When the active CLI advertises `inspect`, use `bykit inspect NAME PATH` to trace a definition and its callers together.
- For a value on one line, use `bykit find NAME FILE`. Count matching lines per file with `bykit find -c -e PAT -- PATH`.
- For the full definition or ambiguous scope, use `bykit read FILE -s NAME`. Reuse a complete result.

Use a loaded specialist for one lookup. For 2+ independent queries use loaded `bykit_batch` with `requests`. If only batch is loaded, a single item works.
Keep required native reads before editing. Wait for prerequisites. Reuse results.

```json
{
  "requests": [
    { "cmd": "find", "pattern": "X", "paths": ["src"] },
    { "cmd": "read", "path": "README.md", "lines": "1:8" }
  ]
}
```

- **Focused & repeat lookups.** Use `lines`, `symbol`, `at`, `outline: true` or `full: true` for the view you need. Set top-level `changes_only: true` only when repeating the same MCP request within 60 seconds on the same connection and you still have the prior result. A read can return a small edit relative to that output.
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
