import { ORCHESTRATION_RUN_MAX_BYTES } from "../../src/shared/model/host-contracts/orchestration-runs";
import type { HostStore } from "../store";

/** One orchestration run state per lead conversation, durable in host.db. The shape is the renderer's. */
export class OrchestrationRuns {
  declare private readonly store: HostStore;
  readonly ready: Promise<void>;
  constructor(store: HostStore) {
    this.store = store;
    this.ready = store.db.scope(() =>
      store.db.exec(`CREATE TABLE IF NOT EXISTS orchestration_runs (
        run_id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`),
    );
    void this.ready.catch(() => undefined);
  }

  async save(runId: string, state: Record<string, unknown>): Promise<void> {
    await this.ready;
    const json = JSON.stringify(state);
    if (Buffer.byteLength(json) > ORCHESTRATION_RUN_MAX_BYTES)
      throw new Error("The orchestration run is too large to save.");
    await this.store.transaction(async () => {
      await this.store.db
        .prepare(
          "INSERT INTO orchestration_runs(run_id,state,updated_at) VALUES(?,?,?) ON CONFLICT(run_id) DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at",
        )
        .run(runId, json, Date.now());
    });
  }

  async load(runId: string): Promise<Record<string, unknown> | null> {
    await this.ready;
    const row = await this.store.db
      .prepare("SELECT state FROM orchestration_runs WHERE run_id=?")
      .get(runId);
    if (!row) return null;
    try {
      const value: unknown = JSON.parse(String(row.state));
      return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
}
