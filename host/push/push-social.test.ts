import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreDatabase } from "../store-db";
import { HostStore } from "../store";
import { ReminderDelivery, deliverSessionReminders } from "../reminders/reminder-delivery";
import { SessionReminders } from "../reminders/session-reminders";
import { PushNotifications } from "./push-service";
import { parsePushRegistration, PushDeviceStore } from "./push-store";
import { createPushRuntime } from "../server/push";
import type { ExpoPushMessage } from "./expo-push";

const registration = {
  pushToken: "ExponentPushToken[abcdefghij123]",
  platform: "android",
  title: "bycoda · Home PC",
  texts: { finished: "Agent finished", input: "Needs your input", failed: "Turn failed" },
  events: { finished: true, input: true, failed: true },
};

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("desktop-only Social notifications and canonical project push ids", () => {
  it("never sends Expo phone pushes for desktop-only Social waiting items", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-push-no-social-"));
    const store = new HostStore(join(dir, "host.db"));
    cleanups.push(async () => {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await store.ready;

    let socialCalled = false;
    const runtime = createPushRuntime({
      engine: { store } as never,
      desktop: {} as never,
      projectSessionList: async () => ({ list: [], etag: "e", bytes: 0 }),
      projectSessionTree: async () => [],
      social: {
        call: async () => {
          socialCalled = true;
          return { items: [{ id: "r1", platform: "x", status: "pending", createdAt: Date.now() }] };
        },
        accounts: async () => {
          socialCalled = true;
          return [];
        },
      } as never,
      assistant: {
        profile: async () => ({}),
        notifications: async () => [],
        narrationHeard: async () => false,
      } as never,
      assistantPorts: {} as never,
      executeBackgroundEffect: async () => ({}) as never,
      assistantBackgroundEffect: { status: async () => ({}) } as never,
    });
    cleanups.push(() => runtime.pushNotifications.stop());

    await store.db
      .prepare("INSERT INTO devices (id, name, hash) VALUES (?, ?, ?)")
      .run("phone", "Phone", "phone-hash");
    await runtime.pushDevices.register("phone-hash", parsePushRegistration(registration));

    await runtime.pushNotifications.tick();
    expect(socialCalled).toBe(false);
  });

  it("canonicalizes folded alias projectIds on reminder pushes", async () => {
    const db = new StoreDatabase(":memory:");
    cleanups.push(async () => await db.close());
    await db.exec(
      "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)",
    );
    await db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("phone", "phone", "phone");
    const pushStore = new PushDeviceStore(db);
    await pushStore.register("phone", parsePushRegistration(registration));

    const sent: ExpoPushMessage[] = [];
    const service = new PushNotifications({
      store: pushStore,
      environmentId: "env-1",
      sessions: async () => [],
      canonicalProjectId: async (id) => (id === "wallet-alias" ? "wallet-canonical" : id),
      send: async (messages) => {
        sent.push(...messages);
        return { unregistered: [], failed: 0 };
      },
    });

    await service.remind([
      { sessionId: "s-1", projectId: "wallet-alias", title: "Follow up on wallet" },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.data).toMatchObject({
      kind: "reminder",
      sessionId: "s-1",
      projectId: "wallet-canonical",
      environmentId: "env-1",
    });
  });

  it("sends a reminder's session title only for a project known to be visible", async () => {
    const db = new StoreDatabase(":memory:");
    cleanups.push(async () => await db.close());
    await db.exec(
      "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)",
    );
    await db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("phone", "phone", "phone");
    const pushStore = new PushDeviceStore(db);
    const sent: ExpoPushMessage[] = [];
    const service = new PushNotifications({
      store: pushStore,
      environmentId: "env-1",
      sessions: async () => [],
      projectVisible: async (id) => {
        if (id === "unknown") throw new Error("No desktop answered.");
        return id === "open";
      },
      send: async (messages) => {
        sent.push(...messages);
        return { unregistered: [], failed: 0 };
      },
    });
    const due = ["open", "locked", "unknown"].map((projectId) => ({
      sessionId: `s-${projectId}`,
      projectId,
      title: `Secret ${projectId}`,
    }));

    await pushStore.register("phone", parsePushRegistration(registration));
    await service.remind(due);
    expect(sent.map((message) => message.body)).toEqual([
      "Secret open",
      "A reminder is due",
      "A reminder is due",
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/Secret (locked|unknown)/);

    sent.length = 0;
    await pushStore.register(
      "phone",
      parsePushRegistration({
        ...registration,
        texts: { ...registration.texts, reminder: "Hatırlatmanın zamanı geldi" },
      }),
    );
    await service.remind(due.slice(1, 2));
    expect(sent.map((message) => message.body)).toEqual(["Hatırlatmanın zamanı geldi"]);
  });

  it("delivers five due reminders over ticks with a transient lookup error and never replays an ambiguous push", async () => {
    const db = new StoreDatabase(":memory:");
    const store = new HostStore(":memory:");
    cleanups.push(async () => {
      await store.close();
      await db.close();
    });
    await db.exec(
      "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)",
    );
    await db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("phone", "phone", "phone");
    const pushStore = new PushDeviceStore(db);
    await pushStore.register("phone", parsePushRegistration(registration));

    const sendBatches: string[][] = [];
    let failSend = false;
    const service = new PushNotifications({
      store: pushStore,
      environmentId: "env-1",
      sessions: async () => [],
      projectVisible: async () => true,
      send: async (messages) => {
        sendBatches.push(messages.map((message) => String(message.data.sessionId)));
        if (failSend) throw new Error("Socket closed after write");
        return { unregistered: [], failed: 0 };
      },
    });

    const clock = 10 * 24 * 60 * 60_000;
    const reminders = new SessionReminders(store, () => clock);
    await reminders.set(["s1", "s2", "s3", "s4", "s5", "z-missing"], clock - 1_000);

    let failS2Lookup = true;
    const lookup = vi.fn(async (id: string) => {
      if (id === "z-missing") throw new Error("Session not found on this machine");
      if (id === "s2" && failS2Lookup) {
        failS2Lookup = false;
        throw new Error("SQLITE_BUSY: database is locked");
      }
      return { projectId: "open", session: { title: `Title ${id}` } };
    });

    const delivery = new ReminderDelivery(
      reminders,
      (due) => deliverSessionReminders(due, { session: lookup }, service),
      () => clock,
    );

    const revisionBefore = reminders.revision;
    await delivery.tick();
    const revisionAfterClaim = reminders.revision;
    await delivery.tick();
    await delivery.tick();
    await delivery.tick();

    // Every due row was claimed once on tick 1; revision moved once and never reset.
    expect(revisionAfterClaim).toBe(revisionBefore + 1);
    expect(reminders.revision).toBe(revisionAfterClaim);
    expect((await reminders.list()).reminders.every((entry) => entry.firedAt === clock)).toBe(true);
    // All five readable rows were attempted over ticks, at most three per tick, missing never retried.
    expect(sendBatches).toEqual([["s1", "s3"], ["s4", "s5"], ["s2"]]);
    expect(sendBatches.every((batch) => batch.length <= 3)).toBe(true);
    expect(lookup.mock.calls.filter(([id]) => id === "z-missing")).toHaveLength(1);

    // An ambiguous push send error is never replayed on a subsequent tick.
    sendBatches.length = 0;
    failSend = true;
    await reminders.set(["s-ambiguous"], clock);
    await delivery.tick();
    await delivery.tick();
    expect(sendBatches).toEqual([["s-ambiguous"]]);
  });
});
