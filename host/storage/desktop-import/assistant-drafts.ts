import type { DatabaseSync } from "node:sqlite";
import { AssistantDraftBackups } from "../../drafts/assistant-draft-backups";
import type { HostStore } from "../../store";
import type { ImportLog } from "./sessions";
import { hasTable, parseJson } from "./source";

const SCOPE = "assistant-thread-drafts.v2";

type Row = Record<string, unknown>;

/**
 * Assistant Room drafts of the old database: the backups it kept, then the text each composer
 * last held. All arrive as backups, so only the owner puts one back into a composer.
 */
export async function importAssistantDrafts(
  store: HostStore,
  db: DatabaseSync,
  log: ImportLog,
): Promise<number> {
  const backups = new AssistantDraftBackups(store);
  let count = 0;
  const adopt = async (row: Row, read: (value: unknown, threadId: string) => Found) => {
    try {
      const key = parseJson(row.key);
      if (!Array.isArray(key) || key.length !== 2 || !key.every((part) => part && isText(part)))
        throw new Error("the draft has no conversation");
      const [environmentId, threadId] = key as [string, string];
      const found = read(parseJson(row.content), threadId);
      if (
        found.text &&
        (await backups.adopt({ environmentId, threadId, text: found.text, savedAt: found.savedAt }))
      )
        count++;
    } catch (error) {
      log("could not import an assistant draft", error);
    }
  };
  if (hasTable(db, "canonical_legacy_raw"))
    for (const row of db
      .prepare("SELECT key, raw AS content FROM canonical_legacy_raw WHERE scope=? ORDER BY rowid")
      .all(SCOPE) as Row[])
      await adopt(row, readBackup);
  if (hasTable(db, "canonical_values"))
    for (const row of db
      .prepare("SELECT key, value AS content FROM canonical_values WHERE scope=?")
      .all(SCOPE) as Row[])
      // Anything but text marks a draft whose words are in the backups above.
      await adopt(row, (value) => ({ text: isText(value) ? value : "", savedAt: null }));
  return count;
}

type Found = { text: string; savedAt: number | null };

const isText = (value: unknown): value is string => typeof value === "string";

/** One saved draft, or the older single record that mapped every conversation to its text. */
function readBackup(value: unknown, threadId: string): Found {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("the saved text cannot be read as a draft");
  const record = value as Row;
  const text =
    record.kind === "assistant-thread-draft"
      ? record.text
      : Object.hasOwn(record, threadId)
        ? record[threadId]
        : "";
  if (!isText(text)) throw new Error("the saved text cannot be read as a draft");
  return { text, savedAt: Number.isSafeInteger(record.savedAt) ? Number(record.savedAt) : null };
}
