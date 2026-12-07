import { basename, isAbsolute } from "node:path";
import { parseRemotePath } from "../../src/features/connections/model/remoteProjects";
import type {
  HostSession,
  HostSessionSummary,
} from "../../src/features/connections/model/protocol";
import type { Session } from "../../src/features/sessions/model/session";
import {
  hasImportableMessages,
  SESSION_IMPORT_MAX_BYTES,
  type SessionsImportParams,
} from "../../src/shared/model/host-contracts/session-import";
import { summary, type HostStore } from "../store";

const IMPORT_ID = /^imp-[A-Za-z0-9_-]{1,190}$/;

/**
 * Stores a conversation the desktop built from a provider's own history. The provider readers stay
 * native; this only files the result. Idempotent: the id (`imp-<provider>-<providerSessionId>`) and
 * the provider conversation (`harness:providerSessionId`) each admit one stored copy, and an id
 * the user deleted is never brought back.
 */
export class SessionImport {
  declare private readonly store: HostStore;
  declare private readonly bind: (ids: string[]) => Promise<void>;
  /** Serializes imports so two racing copies of one conversation cannot both pass the check. */
  private queue: Promise<unknown> = Promise.resolve();
  constructor(store: HostStore, bind: (ids: string[]) => Promise<void>) {
    this.store = store;
    this.bind = bind;
  }

  /** `harness:providerSessionId` of every stored conversation bound to a provider one, plus the ids earlier imports created. */
  async keys(): Promise<string[]> {
    const keys = new Set<string>();
    const rows = await this.store.db
      .prepare("SELECT id, harness, provider_session_id FROM session_state")
      .all();
    for (const row of rows) {
      if (row.provider_session_id) keys.add(`${row.harness}:${row.provider_session_id}`);
      if (String(row.id).startsWith("imp-")) keys.add(String(row.id));
    }
    for (const row of await this.store.db
      .prepare("SELECT id FROM deleted_sessions WHERE id LIKE 'imp-%'")
      .all())
      keys.add(String(row.id));
    return [...keys];
  }

  import(input: SessionsImportParams): Promise<HostSessionSummary | null> {
    const work = this.queue.then(() => this.write(input));
    this.queue = work.catch(() => undefined);
    return work;
  }

  private async write(input: SessionsImportParams): Promise<HostSessionSummary | null> {
    if (Buffer.byteLength(JSON.stringify(input.session)) > SESSION_IMPORT_MAX_BYTES)
      throw new Error("The conversation is too large to import");
    const session = input.session as unknown as Session;
    if (typeof session.id !== "string" || !IMPORT_ID.test(session.id))
      throw new Error("Invalid session id");
    if (typeof session.harness !== "string" || !session.harness)
      throw new Error("The conversation has no provider");
    if (typeof session.cwd !== "string" || !isAbsolute(session.cwd) || parseRemotePath(session.cwd))
      throw new Error("The conversation has no local folder");
    if (!Array.isArray(session.blocks) || !hasImportableMessages(session.blocks))
      throw new Error("The conversation has no messages to import");
    const db = this.store.db;
    if (
      (await db.prepare("SELECT 1 FROM session_state WHERE id=?").get(session.id)) ||
      (await db.prepare("SELECT 1 FROM deleted_sessions WHERE id=?").get(session.id))
    )
      return null;
    if (
      session.providerSessionId &&
      (await db
        .prepare("SELECT 1 FROM session_state WHERE harness=? AND provider_session_id=?")
        .get(session.harness, session.providerSessionId))
    )
      return null;
    const project = await this.store.addProject(session.cwd, basename(session.cwd) || session.cwd);
    const value: HostSession = {
      session,
      projectId: project.id,
      revision: 1,
      status: "idle",
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
      lastActivityAt: input.updatedAt,
      archived: false,
      pinned: false,
    };
    const saved = await this.store.save(value, { type: "imported" });
    await this.bind([session.id]).catch(() => undefined);
    return summary(saved);
  }
}
