import { registerHooks } from "node:module";
import { existsSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.once("disconnect", () => process.exit(0));

// Node strips the source graph's types. The hook only resolves extensionless imports.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL) {
      const candidate = new URL(specifier, context.parentURL);
      if (!/\.[a-z]+$/i.test(candidate.pathname) && candidate.protocol === "file:") {
        const typed = new URL(`${candidate.href}.ts`);
        if (existsSync(fileURLToPath(typed))) return nextResolve(typed.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
const { createHostNotesDatabaseFactory } = await import("./host-notes-admission.ts");
const { SessionReadError } = await import("./domains/sessions/read-errors.ts");
process.on("message", (message) => {
  if (!message || typeof message !== "object" || typeof message.id !== "string") process.exit(1);
  const { id, request, comparison } = message;
  let value, error, errorKind;
  let db, factory, retire;
  try {
    factory = createHostNotesDatabaseFactory(comparison);
    if (!request || typeof request.sessionId !== "string")
      throw new Error("Invalid session read identity.");
    if (request.kind === "host") {
      const path = realpathSync(request.path);
      const before = statSync(path);
      db = factory.open(path, { readOnly: true });
      db.exec("PRAGMA query_only=ON; BEGIN");
      const row = db.prepare("SELECT snapshot FROM sessions WHERE id=?").get(request.sessionId);
      if (row) {
        value = JSON.parse(String(row.snapshot));
        const journal = db
          .prepare("SELECT * FROM session_journal WHERE session_id=?")
          .get(request.sessionId);
        if (journal && Number(journal.revision) > value.revision) {
          const blocks = new Map(value.session.blocks.map((block) => [block.id, block]));
          const revisions = { ...value.blockRevisions };
          for (const changed of db
            .prepare("SELECT * FROM session_journal_blocks WHERE session_id=?")
            .all(request.sessionId)) {
            blocks.set(String(changed.block_id), JSON.parse(String(changed.payload)));
            revisions[String(changed.block_id)] = Number(changed.revision);
          }
          const metadata = JSON.parse(String(journal.metadata));
          const ids = JSON.parse(String(journal.block_ids));
          value = {
            ...metadata,
            blockRevisions: Object.fromEntries(
              ids.map((blockId) => [blockId, revisions[blockId] ?? value.revision]),
            ),
            session: {
              ...metadata.session,
              blocks: ids.map((blockId) => {
                const block = blocks.get(blockId);
                if (!block) throw new Error("Incomplete session journal");
                return block;
              }),
            },
          };
        }
      }
      db.exec("ROLLBACK");
      db.close();
      db = undefined;
      const after = statSync(path);
      if (
        realpathSync(request.path) !== path ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.birthtimeMs !== after.birthtimeMs
      )
        throw new Error("Host session database physical source changed.");
    } else throw new Error("Unknown readonly session operation.");
    if (Buffer.byteLength(JSON.stringify(value) ?? "null") > 32 * 1024 * 1024)
      throw new SessionReadError("snapshot-budget");
  } catch (cause) {
    value = undefined;
    error = cause instanceof Error ? cause.message : "Session readonly helper failed.";
    if (cause instanceof SessionReadError) errorKind = cause.kind;
  } finally {
    try {
      db?.close();
    } catch {
      retire = true;
    }
    if (factory && (!factory.connectionsClosed() || factory.closeFault())) retire = true;
  }
  process.send?.(retire ? { id, retire } : { id, value, error, errorKind }, (sendError) => {
    if (sendError) process.exit(1);
  });
});
