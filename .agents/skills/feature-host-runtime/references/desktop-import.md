# Single owner and the desktop import

The Host on this computer owns every conversation, note, composer and editor draft, reminder, automation, usage record and search index in `host.db`, and runs every provider turn. The desktop app has no session database and is a Host client. Session ownership is derived from the project plus an in-memory index of Host session summaries (`src/features/connections/model/localHost.ts`, `sessionExecutionBinding.ts`); no per-session binding is stored. See the [owner decision](decisions.md#single-owner-the-host).

## One-time import

Source: `host/storage/desktop-import/` (`service.ts`, `sessions.ts`, `records.ts`, `source.ts`), wired through `host/server/desktop-records.ts`; contract types in `src/shared/model/host-contracts/desktop-import.ts`, status method `import.desktop.status`.

- It copies the old desktop database `bycoda.db` into `host.db` and never writes to it (read-only, `query_only`). `desktopImportPaths` finds the release database, or the development one when no release database exists; `BYCODA_DESKTOP_DB` and `BYCODA_DESKTOP_DATA_DIR` override it for isolated runs.
- A durable receipt row per source file (`desktop_import_receipts`, written in a critical transaction) ends the import. Until it exists every Host start repeats the work, which is idempotent.
- The import waits while the old database still lists an in-flight turn that was written recently; an in-flight row in a long-idle database is ignored.
- A receipt that lists failed sessions retries only those sessions at the next Host start. Records (notes, drafts, editor text, reminders, queues) are not repeated, because that would bring back notes deleted and drafts sent since.
- A desktop session the Host lacks is created with its id. A Host copy is replaced only by a newer desktop copy that continues it and is not running. An older desktop copy never overwrites the Host copy, even with more blocks (the Host may have rewound the conversation); when the desktop holds blocks the Host copy lacks, the session is counted as diverged and logged, never merged.
- Retained editor text (`native_editor_drafts`) is stored through `EditorDrafts.adopt` with the Host size limits: text the old store had reported saved is skipped, the newest copy per document wins, it stays hidden only when the dismissed revision and digest match, and an existing Host draft is never replaced.
- The old store and profile ids (`native_authority_identity`) are kept in `desktop_native_identities`, also for an import made before; this Host answers an old `native/<store>/<profile>/<session>` link only when both ids match and the session exists (`host/sessions/session-reference.ts`).
- Assistant Room drafts (`canonical_legacy_raw` backups and the last text in `canonical_values`) become Host draft backups (`assistant-drafts.ts`), never composer text; a receipt without that count learns them once.
- Notes keep their ids and times, and an existing Host note is never overwritten. Desktop automations are counted (`automationsPending`) and reported, not converted.

## Preserve

- The import is the only reader of the old database. Do not add a second reader, a mirror or a fallback path to it.
- Per-session failures cost that session only. Never mark the receipt complete while failed sessions remain.
- Test changes in `host/storage/desktop-import/desktop-import.test.ts` (idempotence, diverged reporting, failed-only retry, waiting, absent database).
