import { createHash } from "node:crypto";
import { join } from "node:path";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import type { SessionLifecycleStore as LifecycleStorePort } from "../domains/sessions/lifecycle-model";
import {
  isDefaultLifecycleRecord,
  normalizeAutoSettleSettings,
  normalizeLifecycleRecord,
  type AutoSettleSettings,
  type SessionLifecycleRecord,
} from "../domains/sessions/lifecycle-model";

export * from "../domains/sessions/lifecycle-model";
const parseRecords = (text: string): Record<string, unknown> => {
  const value = JSON.parse(text);
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
};

export type LifecycleStates = {
  etag: string;
  settled: ReadonlySet<string>;
  settling: readonly string[];
};

/** One state file; writes are serialized so concurrent changes never drop a row. */
export class SessionLifecycleStore implements LifecycleStorePort {
  private records?: Map<string, SessionLifecycleRecord>;
  private loading?: Promise<Map<string, SessionLifecycleRecord>>;
  private chain: Promise<unknown> = Promise.resolve();
  /** Derived from one `records` map, which is replaced and never edited. */
  private derived?: { records: unknown; states: LifecycleStates };
  /** Called after a saved change that moved a session into or out of the settled rows. */
  onSettledChange?: () => void;
  /** Settings live in their own file, so their writes never queue behind session rows. */
  private settingsChain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly directory: string,
    private readonly owner: () => string | null = () => null,
  ) {}

  private get file(): string {
    return join(this.directory, "sessions", "lifecycle.json");
  }

  /** One read for everyone who asks meanwhile: a second one would undo a change saved since. */
  private async load(): Promise<Map<string, SessionLifecycleRecord>> {
    if (this.records) return this.records;
    this.loading ??= readStateFile(this.file, parseRecords)
      .then((result) => {
        if (result.status === "corrupt")
          throw new Error("Session lifecycle state is corrupt; it was retained as evidence.");
        const raw = result.status === "ok" ? result.value : {};
        return (this.records = new Map(
          Object.entries(raw).map(([id, value]) => [
            id,
            normalizeLifecycleRecord(id, value, this.owner()),
          ]),
        ));
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }

  /** The stored record, or a default active one (not persisted until changed). */
  async get(sessionId: string): Promise<SessionLifecycleRecord> {
    const records = await this.snapshot();
    return structuredClone(
      records.get(sessionId) ?? normalizeLifecycleRecord(sessionId, undefined, this.owner()),
    );
  }

  async list(): Promise<SessionLifecycleRecord[]> {
    return structuredClone([...(await this.snapshot()).values()]);
  }

  /** Session ids by state, with an etag of exactly these ids; one object until a row changes. */
  async states(): Promise<LifecycleStates> {
    const records = await this.snapshot();
    if (this.derived?.records !== records) {
      const settled: string[] = [];
      const settling: string[] = [];
      for (const { sessionId, state } of records.values())
        if (state === "settled") settled.push(sessionId);
        else if (state === "settling") settling.push(sessionId);
      const etag = createHash("sha256")
        .update(JSON.stringify([settled, settling]))
        .digest("base64url");
      this.derived = { records, states: { etag, settled: new Set(settled), settling } };
    }
    return this.derived!.states;
  }

  /** The last saved rows; once loaded, reads never wait behind a write (`records` swaps after it lands). */
  private snapshot(): Promise<Map<string, SessionLifecycleRecord>> {
    return this.records ? Promise.resolve(this.records) : this.chain.then(() => this.load());
  }

  /** Serialized read-modify-write; the change returns the next record or undefined to drop it. */
  async update<T>(
    sessionId: string,
    change: (current: SessionLifecycleRecord) => {
      next?: SessionLifecycleRecord;
      result: T;
    },
  ): Promise<T> {
    const [result] = await this.updateMany([sessionId], change);
    return result as T;
  }

  /**
   * Applies the change to each session on one draft and writes the file once, so a throw or a
   * failed write leaves the saved rows untouched. Reads stay on the last saved snapshot meanwhile.
   */
  updateMany<T>(
    sessionIds: readonly string[],
    change: (current: SessionLifecycleRecord) => {
      next?: SessionLifecycleRecord;
      result: T;
    },
  ): Promise<T[]> {
    const run = this.chain.then(async () => {
      const records = await this.load();
      const draft = new Map(records);
      const results: T[] = [];
      let changed = false;
      for (const sessionId of sessionIds) {
        const current =
          draft.get(sessionId) ?? normalizeLifecycleRecord(sessionId, undefined, this.owner());
        const given = structuredClone(current);
        const { next, result } = change(given);
        results.push(result);
        if (next === given) continue;
        // Active records carry no information; keep the file small.
        if (next && !isDefaultLifecycleRecord(next)) draft.set(sessionId, next);
        else draft.delete(sessionId);
        changed = true;
      }
      if (changed) {
        await writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(draft)), {
          mode: 0o600,
        });
        this.records = draft;
        if (
          sessionIds.some(
            (id) => (records.get(id)?.state === "settled") !== (draft.get(id)?.state === "settled"),
          )
        )
          this.onSettledChange?.();
      }
      return results;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private get settingsFile(): string {
    return join(this.directory, "sessions", "auto-settle.json");
  }

  async autoSettleSettings(): Promise<AutoSettleSettings> {
    await this.settingsChain;
    const result = await readStateFile(this.settingsFile, (text) => JSON.parse(text) as unknown);
    return normalizeAutoSettleSettings(result.status === "ok" ? result.value : undefined);
  }

  updateAutoSettleSettings(
    change: (current: AutoSettleSettings) => AutoSettleSettings,
  ): Promise<AutoSettleSettings> {
    const run = this.settingsChain.then(async () => {
      const result = await readStateFile(this.settingsFile, (text) => JSON.parse(text) as unknown);
      const current = normalizeAutoSettleSettings(
        result.status === "ok" ? result.value : undefined,
      );
      const next = normalizeAutoSettleSettings(change(current));
      await writeFileAtomic(this.settingsFile, JSON.stringify(next), { mode: 0o600 });
      return next;
    });
    this.settingsChain = run.catch(() => undefined);
    return run;
  }

  /** Drops records of deleted sessions. */
  async prune(exists: (sessionId: string) => boolean | Promise<boolean>): Promise<number> {
    const stale: string[] = [];
    for (const record of await this.list())
      if (!(await exists(record.sessionId))) stale.push(record.sessionId);
    for (const id of stale) await this.update(id, () => ({ result: undefined }));
    return stale.length;
  }
}
