import { afterEach, describe, expect, it } from "vitest";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import type { AssistantNotification } from "../../src/shared/model/host-contracts/assistant";
import { ownerApprovalSignature } from "../../src/shared/model/ownerApprovalSignature";
import { ApprovalRegistry } from "../approvals/approval-registry";
import { StoreDatabase } from "../store-db";
import type { ExpoPushMessage } from "./expo-push";
import { AssistantPushLedger } from "./push-assistant";
import { inQuietHours, parsePushQuietHours } from "./push-quiet-hours";
import { PushNotifications } from "./push-service";
import { parsePushRegistration, PushDeviceStore } from "./push-store";

const night = { start: "22:00", end: "07:00", timeZone: "Europe/Istanbul" };
const at = (iso: string) => Date.parse(iso);
/** Istanbul is UTC+3 all year. */
const NIGHT = at("2026-12-25T00:30:00Z");
const MORNING = at("2026-12-25T04:00:00Z");

describe("quiet hours", () => {
  it("covers a window that crosses midnight, start included and end excluded", () => {
    expect(inQuietHours(night, at("2026-12-24T18:59:00Z"))).toBe(false);
    expect(inQuietHours(night, at("2026-12-24T19:00:00Z"))).toBe(true);
    expect(inQuietHours(night, at("2026-12-24T21:00:00Z"))).toBe(true);
    expect(inQuietHours(night, at("2026-12-25T03:59:00Z"))).toBe(true);
    expect(inQuietHours(night, MORNING)).toBe(false);
  });

  it("covers a window inside one day", () => {
    const nap = { start: "13:00", end: "14:30", timeZone: "UTC" };
    expect(inQuietHours(nap, at("2026-12-25T12:59:00Z"))).toBe(false);
    expect(inQuietHours(nap, at("2026-12-25T13:00:00Z"))).toBe(true);
    expect(inQuietHours(nap, at("2026-12-25T14:30:00Z"))).toBe(false);
  });

  it("follows the owner's wall clock through daylight saving changes", () => {
    const berlin = { ...night, timeZone: "Europe/Berlin" };
    // 07:00 is 06:00 UTC in winter and 05:00 UTC from the morning of 2026-03-29.
    expect(inQuietHours(berlin, at("2026-03-28T05:30:00Z"))).toBe(true);
    expect(inQuietHours(berlin, at("2026-03-29T04:59:00Z"))).toBe(true);
    expect(inQuietHours(berlin, at("2026-03-29T05:00:00Z"))).toBe(false);
    // The repeated hour of 2026-10-25 is quiet both times.
    expect(inQuietHours(berlin, at("2026-10-25T00:30:00Z"))).toBe(true);
    expect(inQuietHours(berlin, at("2026-10-25T01:30:00Z"))).toBe(true);
    expect(inQuietHours(berlin, at("2026-10-25T05:30:00Z"))).toBe(true);
    expect(inQuietHours(berlin, at("2026-10-25T06:00:00Z"))).toBe(false);
  });

  it("refuses a malformed window instead of reading it as none", () => {
    expect(parsePushQuietHours(null)).toBeNull();
    expect(parsePushQuietHours(night)).toEqual(night);
    for (const bad of [
      "22-07",
      {},
      { ...night, start: "24:00" },
      { ...night, end: "7:00" },
      { ...night, end: "22:00" },
      { ...night, timeZone: "Mars/Olympus" },
    ])
      expect(() => parsePushQuietHours(bad)).toThrow("Invalid push quiet hours");
  });
});

const registration = {
  pushToken: "ExponentPushToken[abcdefghij123]",
  platform: "android",
  title: "bycoda · Home PC",
  texts: { finished: "Agent finished", input: "Needs your input", failed: "Turn failed" },
  events: { finished: true, input: true, failed: true },
};

const databases: StoreDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

async function setup(phones: Record<string, Record<string, unknown>>) {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  await db.exec(
    "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)",
  );
  const store = new PushDeviceStore(db);
  for (const [hash, settings] of Object.entries(phones)) {
    await db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run(hash, hash, hash);
    await store.register(
      hash,
      parsePushRegistration({
        ...registration,
        pushToken: `ExponentPushToken[${hash}1234567890]`,
        ...settings,
      }),
    );
  }
  const approvals = new ApprovalRegistry();
  approvals.noteDesktop("desk");
  const state = {
    wall: NIGHT,
    sessions: [] as HostSessionSummary[],
    pending: [] as AssistantNotification[],
  };
  const sent: ExpoPushMessage[] = [];
  const service = new PushNotifications({
    store,
    approvals,
    environmentId: "env-1",
    sessions: async () => state.sessions,
    assistant: async () => state.pending,
    assistantLedger: new AssistantPushLedger(db),
    wallNow: () => state.wall,
    send: async (messages) => {
      sent.push(...messages);
      return { unregistered: [], failed: 0 };
    },
  });
  const approve = async (id: string) => {
    const item = {
      id,
      title: "Title",
      message: "Message",
      confirmLabel: "Yes",
      cancelLabel: "No",
      deadline: Date.now() + 200_000,
      remote: true,
    };
    await approvals.mirror("desk", {
      upsert: [{ ...item, signature: await ownerApprovalSignature(item) }],
      remove: [],
    });
  };
  return { store, state, sent, service, approve };
}

const session = (id: string, patch: Partial<HostSessionSummary>) =>
  ({
    id,
    projectId: "p1",
    title: "Title",
    harness: "claude",
    status: "idle",
    updatedAt: 1,
    ...patch,
  }) as HostSessionSummary;

async function transitions(t: Awaited<ReturnType<typeof setup>>) {
  t.state.sessions = ["done", "bad", "ask"].map((id) => session(id, { status: "running" }));
  await t.service.tick();
  t.state.sessions = [
    session("done", {}),
    session("bad", { issue: "failed", issueTurnId: "t1" }),
    session("ask", { status: "running", needsInput: true, inputKind: "question" }),
  ];
  await t.service.tick();
}
const kinds = (sent: ExpoPushMessage[]) => sent.map((message) => message.data.kind).sort();

describe("pushes during a phone's quiet hours", () => {
  it("holds session events, lets a question through only with the urgent choice", async () => {
    const urgent = await setup({ phone: { quietHours: night } });
    await transitions(urgent);
    expect(kinds(urgent.sent)).toEqual(["input"]);

    const silent = await setup({
      phone: { quietHours: night, assistantUrgentDuringQuiet: false },
    });
    await transitions(silent);
    expect(silent.sent).toEqual([]);
    // What ended during the night stays in the Inbox; the morning does not replay it.
    silent.state.wall = MORNING;
    await silent.service.tick();
    expect(silent.sent).toEqual([]);
  });

  it("sends everything outside the window and to a phone without quiet hours", async () => {
    const t = await setup({ phone: { quietHours: night } });
    t.state.wall = MORNING;
    await transitions(t);
    expect(kinds(t.sent)).toEqual(["failed", "finished", "input"]);
    for (const settings of [{}, { quietHours: null }]) {
      const open = await setup({ phone: settings });
      await transitions(open);
      expect(open.sent).toHaveLength(3);
    }
  });

  it("owes a quiet phone the approval until the window ends, without delaying another phone", async () => {
    const t = await setup({
      quiet: { quietHours: night, assistantUrgentDuringQuiet: false },
      awake: {},
    });
    for (const id of ["a", "b", "c", "d"]) await t.approve(id);
    for (let tick = 0; tick < 4; tick++) await t.service.tick();
    expect(t.sent.map((message) => [message.to, message.data.approvalId])).toEqual(
      ["a", "b", "c", "d"].map((id) => ["ExponentPushToken[awake1234567890]", id]),
    );
    t.sent.length = 0;
    t.state.wall = MORNING;
    for (let tick = 0; tick < 4; tick++) await t.service.tick();
    expect(t.sent.map((message) => [message.to, message.data.approvalId])).toEqual(
      ["a", "b", "c", "d"].map((id) => ["ExponentPushToken[quiet1234567890]", id]),
    );
  });

  it("holds an ordinary assistant update until the window ends", async () => {
    const t = await setup({ phone: { quietHours: night } });
    t.state.pending = [
      {
        id: "n1",
        kind: "job.done",
        title: "Title",
        body: "Body",
        createdAt: 1,
        eligible: true,
        deferredReason: null,
      } as AssistantNotification,
    ];
    await t.service.tick();
    expect(t.sent).toEqual([]);
    t.state.wall = MORNING;
    await t.service.tick();
    expect(kinds(t.sent)).toEqual(["assistant"]);
  });

  it("keeps MCP requests and reminders behind the same choice", async () => {
    const run = async (assistantUrgentDuringQuiet: boolean) => {
      const t = await setup({ phone: { quietHours: night, assistantUrgentDuringQuiet } });
      await t.service.mcpConsent("c1");
      await t.service.mcpSignIn("s1");
      await t.service.remind([{ sessionId: "s", projectId: "p", title: "Title" }]);
      return kinds(t.sent);
    };
    expect(await run(true)).toEqual(["mcp-consent", "mcp-signin", "reminder"]);
    expect(await run(false)).toEqual([]);
  });
});

it("keeps the saved window when a phone could not read its setting, and clears it on request", async () => {
  const { store } = await setup({ phone: { quietHours: night } });
  const again = (patch: Record<string, unknown>) =>
    store.register(
      "phone",
      parsePushRegistration({
        ...registration,
        pushToken: "ExponentPushToken[phone1234567890]",
        ...patch,
      }),
    );
  await again({ title: "bycoda · Renamed" });
  expect((await store.recipients())[0]).toMatchObject({
    title: "bycoda · Renamed",
    quietHours: night,
  });
  await again({ quietHours: null });
  expect((await store.recipients())[0]!.quietHours).toBeNull();
  await again({});
  expect((await store.recipients())[0]!.quietHours).toBeNull();
});
