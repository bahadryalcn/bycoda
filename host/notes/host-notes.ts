import type { HostStore } from "../store";
import { discardNoteImages } from "./note-assets";
import { HostDomainRefusalError } from "../domains/context";
import { invalidNote, noteIdentifier } from "./note-id";
import { initializeNotesStore } from "./notes-schema";
import { PROJECTLESS_SCOPE } from "../sessions/projectless-scope";
import { foldSearchText } from "../../src/shared/lib/searchFold";

export type HostNote = {
  id: string;
  slug: string;
  title: string;
  body: string;
  tags: string[];
  sourceSessionId?: string;
  sourceCwd?: string;
  slugPending: boolean;
  createdAt: number;
  updatedAt: number;
  contentUpdatedAt?: number;
};
export type HostNoteDeleted = Pick<HostNote, "id" | "sourceCwd" | "sourceSessionId">;
type Row = Record<string, unknown>;
type Authorization = () => boolean | Promise<boolean>;
/** The note changed or vanished since the caller read it; nothing was written. */
const noteConflict = (message: string) =>
  new HostDomainRefusalError("CONTEXT_CHANGED", "conflict", false, message);
const noteFromRow = (row: Row): HostNote => ({
  id: String(row.id),
  slug: String(row.slug),
  title: String(row.title),
  body: String(row.body),
  tags: (() => {
    try {
      const v: unknown = JSON.parse(String(row.tags_json));
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  })(),
  ...(row.source_session_id ? { sourceSessionId: String(row.source_session_id) } : {}),
  ...(row.source_cwd ? { sourceCwd: String(row.source_cwd) } : {}),
  slugPending: row.slug_pending === 1,
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
  contentUpdatedAt: Number(row.content_updated_at ?? row.updated_at),
});
const words = (title: string) =>
  title
    .replace(/[A-Z]/g, (character) => character.toLowerCase())
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
const placeholder = (title: string) => /^untitled(?:-\d+)?$/.test(words(title));
const cut = (text: string, length: number) => Array.from(text).slice(0, length).join("");
const NOTE_COLUMNS =
  "id,slug,title,body,tags_json,source_session_id,source_cwd,slug_pending,created_at,updated_at,content_updated_at";

/** Notes live in host.db: one owner for every client of this Host. */
export class HostNotes {
  onDelete?: (note: HostNoteDeleted) => void;
  declare private readonly store: HostStore;
  declare private readonly now: typeof Date.now;
  declare private readonly dataDir: string | undefined;
  /** Resolves once the notes tables exist; every operation waits for it. */
  readonly ready: Promise<void>;
  // Distinguishes a new host instance from an older instance with the same write count.
  private version = Date.now();
  /** `dataDir`: the Host data directory whose `note-assets/` holds note images. */
  constructor(store: HostStore, now = Date.now, dataDir?: string) {
    this.store = store;
    this.now = now;
    this.dataDir = dataDir;
    this.ready = store.db.scope(() => initializeNotesStore(store.db));
    void this.ready.catch(() => undefined);
  }
  get revision() {
    return this.version;
  }
  /** Writes are transactions of the Host store; nothing is queued here. */
  settled(): Promise<void> {
    return this.ready.then(
      () => undefined,
      () => undefined,
    );
  }
  close(): Promise<void> {
    return this.settled();
  }

  async list(sourceCwd?: string, sourceSessionId?: string, offset = 0, scope?: WorkVisibility) {
    if (sourceSessionId !== undefined) noteIdentifier(sourceSessionId);
    await this.ready;
    const clauses: string[] = [];
    const bindings: string[] = [];
    if (sourceCwd !== undefined) {
      clauses.push("source_cwd=?");
      bindings.push(sourceCwd);
    }
    if (sourceSessionId !== undefined) {
      clauses.push("source_session_id=?");
      bindings.push(sourceSessionId);
    }
    if (scope) {
      // Match the directory's Windows/UNC path folding before applying the page offset.
      const slashes = "replace(source_cwd, char(92), '/')";
      const normalized = `coalesce(nullif(rtrim(${slashes}, '/'), ''), '/')`;
      const folder = `CASE WHEN ${slashes} GLOB '[A-Za-z]:/*' OR ${slashes} LIKE '//%'
        THEN lower(${normalized}) ELSE ${normalized} END`;
      const bare = "nullif(source_cwd, '') IS NULL";
      const inFolder = `${folder} IN (SELECT value FROM json_each(?))`;
      const linked =
        "SELECT linked.project_id FROM sessions AS linked WHERE linked.id = notes.source_session_id";
      // Mirrors `noteVisible` of the notes domain.
      clauses.push(`CASE
        WHEN nullif(source_session_id, '') IS NULL THEN ${bare} OR ${inFolder}
        WHEN NOT EXISTS (${linked}) THEN NOT (${bare}) AND ${inFolder}
        WHEN (${linked}) = ? THEN ${bare} OR ${inFolder} OR source_cwd = ?
          OR source_cwd = (SELECT state.session_cwd FROM session_state AS state
            WHERE state.id = notes.source_session_id)
        ELSE (${bare} OR ${inFolder}) AND (${linked}) IN (SELECT value FROM json_each(?))
      END`);
      const folders = JSON.stringify([...scope.folders]);
      bindings.push(
        folders,
        folders,
        PROJECTLESS_SCOPE.id,
        folders,
        PROJECTLESS_SCOPE.cwd,
        folders,
        JSON.stringify([...scope.projectIds]),
      );
    }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const total = Number(
      (await this.store.db.prepare(`SELECT count(*) AS total FROM notes${where}`).get(...bindings))
        ?.total ?? 0,
    );
    const rows = await this.store.db
      .prepare(
        `SELECT id,slug,title,substr(body,1,500) AS body,tags_json,source_session_id,source_cwd,slug_pending,created_at,updated_at,content_updated_at FROM notes${where} ORDER BY content_updated_at DESC,id ASC LIMIT 500 OFFSET ?`,
      )
      .all(...bindings, offset);
    return {
      notes: rows
        .map(noteFromRow)
        .map((note) => ({ ...note, body: cut(note.body, 500), preview: true as const })),
      total,
    };
  }

  /** Preserve the first library page and check ownership and content in one read. */
  async assistantNotes(): Promise<HostNote[]> {
    await this.ready;
    return this.store.db.readScope(async () => {
      const rows = await this.store.db
        .prepare(
          `SELECT ${NOTE_COLUMNS} FROM notes
         WHERE id IN (SELECT id FROM notes ORDER BY content_updated_at DESC,id ASC LIMIT 500)
           AND nullif(source_cwd,'') IS NULL AND nullif(source_session_id,'') IS NULL
           AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(tags_json)
             THEN CASE WHEN json_type(tags_json)='array' THEN tags_json END END) WHERE value='assistant')
         ORDER BY content_updated_at DESC,id ASC LIMIT 100`,
        )
        .all();
      return rows.map(noteFromRow);
    });
  }

  async get(raw: unknown, sourceCwd?: string): Promise<HostNote | null> {
    const id = noteIdentifier(raw);
    await this.ready;
    const row = await this.store.db.prepare(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id=?`).get(id);
    const note = row ? noteFromRow(row) : null;
    if (note && sourceCwd !== undefined && note.sourceCwd !== sourceCwd)
      throw invalidNote("Note belongs to another project.");
    return note;
  }

  /** The project of each chat that still exists, and a projectless chat's private folders. */
  async sources(
    ids: readonly string[],
  ): Promise<Map<string, { projectId: string; folders?: string[] }>> {
    await this.ready;
    const found = new Map<string, { projectId: string; folders?: string[] }>();
    if (!ids.length) return found;
    const rows = await this.store.db
      .prepare(
        `SELECT sessions.id AS id, sessions.project_id AS project_id, state.session_cwd AS cwd
         FROM sessions LEFT JOIN session_state AS state ON state.id = sessions.id
         WHERE sessions.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids));
    for (const row of rows)
      found.set(String(row.id), {
        projectId: String(row.project_id),
        ...(row.project_id === PROJECTLESS_SCOPE.id
          ? {
              folders: [PROJECTLESS_SCOPE.cwd, ...(typeof row.cwd === "string" ? [row.cwd] : [])],
            }
          : {}),
      });
    // A chat whose first write is still pending has no row yet.
    for (const id of ids) {
      const pending = found.has(id) ? undefined : await this.store.sessionAuthority(id);
      if (pending) found.set(id, { projectId: pending.projectId });
    }
    return found;
  }

  /** The note a message names by its slug. */
  async bySlug(slug: string): Promise<HostNote | null> {
    await this.ready;
    const row = await this.store.db
      .prepare(`SELECT ${NOTE_COLUMNS} FROM notes WHERE slug=?`)
      .get(slug);
    return row ? noteFromRow(row) : null;
  }

  /** Ids of the notes containing `query` as a literal substring, newest content first. */
  async search(raw: unknown): Promise<string[]> {
    const query = typeof raw === "string" ? raw.trim() : "";
    if (!query || query.length > 500) return [];
    const folded = foldSearchText(query);
    await this.ready;
    if (Array.from(folded).length >= 3) {
      // The whole user value is one quoted literal: it cannot become MATCH operators.
      const phrase = `"${folded.replaceAll('"', '""')}"`;
      const rows = await this.store.db
        .prepare(
          "SELECT notes.id AS id FROM notes_search_index JOIN notes ON notes.rowid=notes_search_index.rowid WHERE notes_search_index MATCH ? ORDER BY notes.content_updated_at DESC, notes.id ASC LIMIT 500",
        )
        .all(phrase);
      return rows.map((row) => String(row.id));
    }
    // An index needs at least one trigram; one or two characters scan the rows.
    const rows = await this.store.db
      .prepare(
        "SELECT id,title,body,slug,coalesce(source_cwd,'') AS source_cwd,tags_json FROM notes ORDER BY content_updated_at DESC, id ASC",
      )
      .all();
    return rows
      .filter((row) =>
        [row.title, row.body, row.slug, row.source_cwd, row.tags_json].some((value) =>
          foldSearchText(String(value)).includes(folded),
        ),
      )
      .slice(0, 500)
      .map((row) => String(row.id));
  }

  private async mutate<T>(
    id: string,
    expected: unknown,
    authorize: Authorization | undefined,
    run: (existing: HostNote | null) => Promise<T>,
    sourceCwd?: string,
  ): Promise<T> {
    await this.ready;
    return this.store.transaction(async () => {
      if (authorize && !(await authorize())) throw new Error("Session authority revoked.");
      const row = await this.store.db
        .prepare(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id=?`)
        .get(id);
      const note = row ? noteFromRow(row) : null;
      if (note && sourceCwd !== undefined && note.sourceCwd !== sourceCwd)
        throw invalidNote("Note belongs to another project.");
      // These checks run before the write, so a refusal here has no effect to roll back.
      if (note && expected !== note.updatedAt)
        throw noteConflict("This note changed on the computer. Refresh it before saving.");
      if (!note && expected !== 0)
        throw noteConflict("This note was deleted on the computer. Refresh your notes.");
      return run(note);
    }, "critical");
  }

  async save(
    raw: unknown,
    expectedUpdatedAt: unknown,
    scopedCwd?: string,
    authorize?: Authorization,
  ): Promise<HostNote> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalidNote("Invalid note");
    const v = raw as Record<string, unknown>;
    const id = noteIdentifier(v.id);
    if (
      typeof v.title !== "string" ||
      typeof v.body !== "string" ||
      Buffer.byteLength(v.body, "utf8") > 1_000_000 ||
      !Array.isArray(v.tags) ||
      v.tags.some((tag) => typeof tag !== "string")
    )
      throw invalidNote("Invalid note content");
    if (v.sourceSessionId !== undefined && v.sourceSessionId !== "")
      noteIdentifier(v.sourceSessionId);
    if (
      v.sourceCwd !== undefined &&
      (typeof v.sourceCwd !== "string" || v.sourceCwd.length > 16_384 || v.sourceCwd.includes("\0"))
    )
      throw invalidNote("Invalid note project");
    const title = cut(v.title.trim(), 200).trim() || "Untitled";
    const body = v.body.replace(/\r\n?/g, "\n");
    const tags = [
      ...new Set(
        (v.tags as string[])
          .map((tag) =>
            cut(tag.trim().replace(/^#+/, "").replace(/\s+/g, "-").toLowerCase(), 48).replace(
              /-+$/,
              "",
            ),
          )
          .filter(Boolean),
      ),
    ].slice(0, 20);
    let effectiveChange = false;
    const result = await this.mutate(
      id,
      expectedUpdatedAt,
      authorize,
      async (existing) => {
        const now = this.now();
        let slug = existing?.slug;
        const pending = existing
          ? existing.slugPending && !(v.finalizeSlug === true && !placeholder(title))
          : placeholder(title);
        if (!slug || (existing?.slugPending && !pending)) {
          const base = words(title).slice(0, 48).replace(/-$/, "") || "note";
          // One index range read: a query per suffix makes same-titled notes quadratic.
          // "." is the character after "-"; the base holds only [a-z0-9-].
          const taken = new Set(
            (
              await this.store.db
                .prepare(
                  "SELECT slug FROM notes WHERE slug=? UNION ALL SELECT slug FROM notes WHERE slug>=? AND slug<? AND slug GLOB ?",
                )
                .all(base, `${base}-`, `${base}.`, `${base}-[0-9]*`)
            ).map((row) => row.slug),
          );
          slug = base;
          for (let index = 1; taken.has(slug); index++)
            slug = index < 1000 ? `${base}-${index + 1}` : `${base}-${now}-${index}`;
        }
        const sourceCwd =
          typeof v.sourceCwd === "string" && v.sourceCwd.trim()
            ? v.sourceCwd.trim()
            : existing?.sourceCwd;
        const requestedSession =
          (typeof v.sourceSessionId === "string" && v.sourceSessionId.trim()) || undefined;
        // Ordinary saves keep the link; only an explicit link replaces it, never with nothing.
        const sourceSessionId =
          existing && !(v.linkSession === true && requestedSession)
            ? existing.sourceSessionId
            : requestedSession;
        const contentChanged =
          !existing ||
          title !== existing.title ||
          body !== existing.body ||
          JSON.stringify(tags) !== JSON.stringify(existing.tags);
        const changed =
          !existing ||
          contentChanged ||
          slug !== existing.slug ||
          pending !== existing.slugPending ||
          sourceCwd !== existing.sourceCwd ||
          sourceSessionId !== existing.sourceSessionId;
        const note: HostNote = {
          id,
          slug,
          title,
          body,
          tags,
          ...(sourceCwd ? { sourceCwd } : {}),
          ...(sourceSessionId ? { sourceSessionId } : {}),
          slugPending: pending,
          createdAt: existing?.createdAt ?? now,
          contentUpdatedAt:
            contentChanged || !existing
              ? Math.max(now, (existing?.contentUpdatedAt ?? 0) + 1)
              : existing.contentUpdatedAt,
          updatedAt:
            changed || !existing
              ? Math.max(now, (existing?.updatedAt ?? 0) + 1)
              : existing.updatedAt,
        };
        effectiveChange = changed;
        await this.store.db
          .prepare(
            "INSERT INTO notes(id,slug,title,body,tags_json,source_session_id,source_cwd,slug_pending,created_at,updated_at,content_updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET slug=excluded.slug,title=excluded.title,body=excluded.body,tags_json=excluded.tags_json,source_session_id=excluded.source_session_id,source_cwd=excluded.source_cwd,slug_pending=excluded.slug_pending,updated_at=excluded.updated_at,content_updated_at=excluded.content_updated_at",
          )
          .run(
            id,
            slug,
            title,
            body,
            JSON.stringify(tags),
            sourceSessionId ?? null,
            sourceCwd ?? null,
            pending ? 1 : 0,
            note.createdAt,
            note.updatedAt,
            note.contentUpdatedAt!,
          );
        return note;
      },
      scopedCwd,
    );
    if (effectiveChange) this.version++;
    return result;
  }

  async delete(
    raw: unknown,
    expectedUpdatedAt: unknown,
    scopedCwd?: string,
    authorize?: Authorization,
  ) {
    const id = noteIdentifier(raw);
    let deleted: HostNoteDeleted | undefined;
    const result = await this.mutate(
      id,
      expectedUpdatedAt,
      authorize,
      async (existing) => {
        if (!existing) throw noteConflict("Note no longer exists.");
        await this.store.db.prepare("DELETE FROM notes WHERE id=?").run(id);
        deleted = {
          id,
          sourceCwd: existing.sourceCwd,
          sourceSessionId: existing.sourceSessionId,
        };
        return { deleted: true as const };
      },
      scopedCwd,
    );
    this.version++;
    if (deleted) {
      // The row is gone; its images are best-effort cleanup that must not fail the delete.
      if (this.dataDir)
        void discardNoteImages(this.dataDir, id).catch((error) => {
          console.warn("[bycoda] could not remove the images of a deleted note", error);
        });
      try {
        this.onDelete?.(deleted);
      } catch (cause) {
        // The deletion has committed: report it honestly and never replay the mutation.
        throw Object.assign(
          new Error(
            "The note was deleted, but its update notification failed. Refresh before continuing.",
            { cause },
          ),
          { code: "NOTES_DELETE_NOTIFICATION_FAILED", committed: true, uncertain: true },
        );
      }
    }
    return result;
  }
}
import type { WorkVisibility } from "../domains/projects/work-visibility";
