import { afterEach, expect, it } from "vitest";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import type { AssistantNotification } from "../../src/shared/model/host-contracts/assistant";
import { StoreDatabase } from "../store-db";
import type { ExpoPushMessage } from "./expo-push";
import { assistantPushMessage } from "./push-assistant";
import { PushNotifications } from "./push-service";
import { parsePushRegistration, PushDeviceStore } from "./push-store";

const registration = {
  pushToken: "ExponentPushToken[abcdefghij123]",
  platform: "android",
  title: "bycoda · Home PC",
  texts: { finished: "Agent finished", input: "Needs your input", failed: "Turn failed" },
  events: { finished: true, input: true, failed: true },
};
const session = (id: string, patch: Partial<HostSessionSummary>) =>
  ({
    id,
    projectId: "p1",
    repo: "Secret project",
    title: "Secret title",
    harness: "claude",
    status: "running",
    updatedAt: 1,
    ...patch,
  }) as HostSessionSummary;

const databases: StoreDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

async function sentTo(extra: Record<string, unknown>) {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  await db.exec(
    "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)",
  );
  await db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("phone", "phone", "phone");
  const store = new PushDeviceStore(db);
  // Stored and read back, as on a real Host.
  await store.register("phone", parsePushRegistration({ ...registration, ...extra }));
  const sent: ExpoPushMessage[] = [];
  let sessions = [session("a", {}), session("b", {})];
  const service = new PushNotifications({
    store,
    environmentId: "env-1",
    sessions: async () => sessions,
    projectVisible: async () => true,
    send: async (messages) => {
      sent.push(...messages);
      return { unregistered: [], failed: 0 };
    },
  });
  await service.tick();
  sessions = [session("a", { status: "idle" }), session("b", { needsInput: true })];
  await service.tick();
  await service.remind([{ sessionId: "a", projectId: "p1", title: "Secret title" }]);
  return sent;
}

it("sends only the phone's own wording when details are off", async () => {
  const sent = await sentTo({ showDetails: false });
  expect(sent.map((message) => [message.title, message.body])).toEqual([
    [registration.title, "Agent finished"],
    [registration.title, "Needs your input"],
    [registration.title, "A reminder is due"],
  ]);
  expect(JSON.stringify(sent)).not.toContain("Secret");
});

it("keeps names and the one old channel for a phone that says nothing", async () => {
  const sent = await sentTo({});
  expect(sent[0]).toMatchObject({ title: "Secret project · bycoda · Home PC" });
  expect(new Set(sent.map((message) => message.channelId))).toEqual(new Set(["bycoda"]));
});

it("picks the channel by urgency on a phone that has them", async () => {
  const sent = await sentTo({ channels: true });
  expect(sent.map((message) => message.channelId)).toEqual(["finished", "needs-you", "needs-you"]);
});

it("hides the Assistant's text when details are off", () => {
  const item = { id: "n1", kind: "job.failed", title: "Secret", body: "Secret" };
  const recipient = {
    ...parsePushRegistration({ ...registration, showDetails: false, channels: true }),
    deviceHash: "phone",
  };
  expect(
    assistantPushMessage(recipient, item as unknown as AssistantNotification, "env-1"),
  ).toMatchObject({
    title: registration.title,
    body: "Your assistant has an update",
    channelId: "assistant",
  });
});
