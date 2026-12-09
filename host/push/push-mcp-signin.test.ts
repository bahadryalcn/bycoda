import { afterEach, expect, it } from "vitest";
import { ApprovalRegistry } from "../approvals/approval-registry";
import { StoreDatabase } from "../store-db";
import type { ExpoPushMessage } from "./expo-push";
import { PushNotifications } from "./push-service";
import { parsePushRegistration, PushDeviceStore } from "./push-store";

const databases: StoreDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

async function setup() {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  await db.exec(
    "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)",
  );
  const store = new PushDeviceStore(db);
  for (const [id, approvals] of [
    ["phone", true],
    ["quiet", false],
  ] as const) {
    await db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run(id, id, id);
    await store.register(
      id,
      parsePushRegistration({
        pushToken: `ExponentPushToken[${id}abcdefghij]`,
        platform: "ios",
        title: "bycoda · Office",
        texts: { finished: "Agent finished", input: "Needs your input", failed: "Turn failed" },
        events: { finished: true, input: true, failed: true, approvals },
      }),
    );
  }
  const sent: ExpoPushMessage[] = [];
  const service = new PushNotifications({
    store,
    approvals: new ApprovalRegistry(),
    environmentId: "env-1",
    sessions: async () => [],
    send: async (messages) => {
      sent.push(...messages);
      return { unregistered: [], failed: 0 };
    },
  });
  return { service, sent };
}

it("tells approval phones about a sign-in request without naming the connection or its address", async () => {
  const { service, sent } = await setup();
  await service.mcpSignIn("7c4b1f0e-2f61-4c0b-9d7e-3f3a1d2c5b6a");
  expect(sent).toHaveLength(1);
  const [message] = sent;
  expect(message).toMatchObject({
    to: "ExponentPushToken[phoneabcdefghij]",
    title: "bycoda · Office",
    priority: "high",
    ttl: 300,
    data: {
      kind: "mcp-signin",
      signInId: "7c4b1f0e-2f61-4c0b-9d7e-3f3a1d2c5b6a",
      environmentId: "env-1",
    },
  });
  expect(Object.keys(message!.data ?? {}).sort()).toEqual(["environmentId", "kind", "signInId"]);
  // The body is the phone's own approval text; nothing in the message comes from the server.
  expect(JSON.stringify(message)).not.toMatch(/https?:|linear|oauth|state=/i);
});
