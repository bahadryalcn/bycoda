import { join } from "node:path";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import type { StoreDatabase } from "../store-db";
import type { ProjectMoves } from "./project-id-rewrite";

type Entry = Record<string, unknown>;

const entries = (value: unknown): Entry[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is Entry => !!entry && typeof entry === "object")
    : [];

/** Host state outside the database that files its records under a project id. */
const FILES: { parts: string[]; records(state: unknown): { entry: Entry; key: unknown }[] }[] = [
  {
    parts: ["secrets", "state.json"],
    records: (state) => {
      const { secrets, requests } = (state ?? {}) as Entry;
      return [
        ...entries(secrets).map((entry) => ({ entry, key: { secretRef: entry.secretRef } })),
        ...entries(requests).map((entry) => ({
          entry,
          key: { sessionId: entry.sessionId, requestId: entry.requestId },
        })),
      ];
    },
  },
  {
    parts: ["delegation", "messages.json"],
    records: (state) => entries(state).map((entry) => ({ entry, key: { id: entry.id } })),
  },
];

/**
 * Points the state files at the projects their ids were merged into. Runs at every start before
 * their owners read them, so a crash after the database merge is made good by the next start.
 * Each change is recorded, and on disk, before the file is written; a repeated start records it once.
 * An unreadable file is left for its owner, which reports it.
 */
export async function rehomeProjectFiles(
  db: StoreDatabase,
  dataDir: string,
  moves: ProjectMoves,
): Promise<void> {
  if (!moves.size) return;
  for (const { parts, records } of FILES) {
    const name = parts.join("/");
    const file = join(dataDir, ...parts);
    try {
      let text = "";
      const state = await readStateFile(file, (read): unknown => JSON.parse((text = read)), {
        quarantine: false,
      });
      if (state.status !== "ok") continue;
      const changes: { alias: string; row: string; column: string; before?: string }[] = [];
      const compact = JSON.stringify(state.value) === text;
      for (const { entry, key } of records(state.value)) {
        const alias = String(entry.projectId);
        const move = moves.get(alias);
        if (!move) continue;
        // The owners write compact JSON. Any other text can only be restored as a whole.
        if (compact) changes.push({ alias, row: JSON.stringify(key), column: "projectId" });
        else if (!changes.length) changes.push({ alias, row: "{}", column: "*", before: text });
        entry.projectId = move.to;
      }
      if (!changes.length) continue;
      // Synced: after a power loss the new file must not be there without them.
      await db.durableScope(() =>
        db
          .prepare(
            `INSERT INTO project_merge_records(merged_at,alias_id,table_name,old_key,row_key,column_name,kind,before)
            SELECT ?1,c.value->>'alias',?2,c.value->>'row',c.value->>'row',c.value->>'column','moved',c.value->>'before'
            FROM json_each(?3) c WHERE NOT EXISTS (SELECT 1 FROM project_merge_records r
              WHERE r.table_name=?2 AND r.row_key=c.value->>'row' AND r.alias_id=c.value->>'alias'
                AND r.before IS c.value->>'before')`,
          )
          .run(Date.now(), name, JSON.stringify(changes)),
      );
      await writeFileAtomic(file, JSON.stringify(state.value), { mode: 0o600 });
    } catch (error) {
      // Only the failure is named: these files hold private text.
      console.warn(
        `Could not update project ids in ${name}:`,
        (error as NodeJS.ErrnoException)?.code ?? "unreadable",
      );
    }
  }
}
