import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { StoreDatabase } from "../store-db";
import { PushDeviceStore, type PushRecipient } from "./push-store";
import { PushNotifications } from "./push-service";

function recipient(patch: Partial<PushRecipient["events"]>): PushRecipient {
  return {
    pushToken: "ExponentPushToken[abcdefghij123]",
    platform: "android",
    title: "bycoda",
    texts: { finished: "Done", input: "Input", failed: "Failed", assistant: "A", approvals: "B" },
    events: {
      finished: false,
      input: false,
      failed: false,
      assistant: true,
      approvals: true,
      ...patch,
    },
    assistantUrgentDuringQuiet: true,
    deviceHash: "device-a",
  } as PushRecipient;
}

/** A mock device store whose fingerprint and recipient list the test controls directly. */
function mockStore(initial: PushRecipient[]) {
  const state = { recipients: initial, fingerprint: "1:1", recipientReads: 0 };
  const store = {
    recipientsFingerprint: async () => state.fingerprint,
    recipients: async () => {
      state.recipientReads += 1;
      return state.recipients;
    },
  } as unknown as PushDeviceStore;
  return { state, store };
}

function service(store: PushDeviceStore) {
  return new PushNotifications({
    store,
    environmentId: "env",
    sessions: async () => [],
  });
}

describe("ownedEvents heartbeat lookup", () => {
  it("reuses the owned set while the recipient fingerprint is unchanged", async () => {
    const { state, store } = mockStore([recipient({ finished: true })]);
    const push = service(store);

    expect(await push.ownedEvents()).toEqual(["finished"]);
    expect(await push.ownedEvents()).toEqual(["finished"]);
    expect(state.recipientReads).toBe(1);
  });

  it("recomputes when a registration write changes the fingerprint", async () => {
    const { state, store } = mockStore([recipient({ finished: true })]);
    const push = service(store);
    await push.ownedEvents();

    // A phone registered again with input on: the store bumps its revision.
    state.recipients = [recipient({ finished: true, input: true })];
    state.fingerprint = "2:1";
    expect(await push.ownedEvents()).toEqual(["finished", "input"]);
    expect(state.recipientReads).toBe(2);
  });

  it("drops a revoked phone's events once the live count changes", async () => {
    // Revocation deletes the devices row; the joined count falls even though no push write happened.
    const { state, store } = mockStore([recipient({ failed: true })]);
    const push = service(store);
    expect(await push.ownedEvents()).toEqual(["failed"]);

    state.recipients = [];
    state.fingerprint = "1:0";
    expect(await push.ownedEvents()).toEqual([]);
  });

  it("reads recipientsFingerprint and recipients beside a held writer queue on WAL", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-push-read-"));
    const db = new StoreDatabase(join(dir, "host.db"));
    try {
      await db.scope(() =>
        db.exec(
          "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE); INSERT INTO devices VALUES ('d1', 'Phone', 'device-a');",
        ),
      );
      const store = new PushDeviceStore(db);
      await store.prepare();
      await store.register("device-a", recipient({ finished: true }));

      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const writer = db.scope(async () => {
        entered.resolve();
        await release.promise;
      });
      await entered.promise;
      try {
        const [fingerprint, list] = await Promise.race([
          Promise.all([store.recipientsFingerprint(), store.recipients()]),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("push store read waited behind writer")), 1_000),
          ),
        ]);
        expect(fingerprint).toBe("1:1");
        expect(list).toHaveLength(1);
      } finally {
        release.resolve();
        await writer;
      }
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("avoids repeated SQLite reads when no push devices are registered and wakes on register", async () => {
    const db = new StoreDatabase(":memory:");
    try {
      await db.scope(() =>
        db.exec(
          "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE); INSERT INTO devices VALUES ('d1', 'Phone', 'device-a');",
        ),
      );
      const store = new PushDeviceStore(db);
      await store.prepare();
      // First read learns push_devices is empty.
      expect(await store.recipients()).toEqual([]);
      const prepare = vi.spyOn(db, "prepare");
      for (let i = 0; i < 10; i++) {
        expect(await store.recipients()).toEqual([]);
        expect(await store.recipientsFingerprint()).toBe("0:0");
      }
      expect(prepare).not.toHaveBeenCalled();

      // Registering a phone immediately resumes live reads.
      await store.register("device-a", recipient({ finished: true }));
      expect(await store.recipientsFingerprint()).toBe("1:1");
      expect(await store.recipients()).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
