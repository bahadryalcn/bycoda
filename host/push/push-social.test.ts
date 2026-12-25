import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreDatabase } from "../store-db";
import { HostStore } from "../store";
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
});
