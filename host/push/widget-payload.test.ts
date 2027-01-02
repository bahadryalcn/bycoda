import { describe, expect, it } from "vitest";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import type { PushDeviceStore, PushRecipient } from "./push-store";
import { widgetPushIdentity, widgetPushPayload } from "./widget-payload";
import { PushNotifications } from "./push-service";
import type { ExpoPushMessage } from "./expo-push";

const now = 1_800_000_000_000;
function session(id: string, patch: Partial<HostSessionSummary> = {}): HostSessionSummary {
  return {
    id,
    projectId: "p",
    status: "running",
    updatedAt: now,
    title: "Secret",
    issueMessage: "secret token /path",
    widgetContext: { questionPrompt: "Secret question" },
    ...patch,
  } as HostSessionSummary;
}
describe("widget metadata push", () => {
  it("does not block ordinary notifications when widget delivery fails", async () => {
    let sessions = [session("s", { status: "idle" })];
    const sent: ExpoPushMessage[] = [];
    const recipient = {
      widgetUpdates: true,
      pushToken: "ExpoPushToken[token1234]",
      title: "bycoda",
      texts: { input: "Waiting", finished: "Finished", failed: "Failed" },
      events: { input: true, finished: true, failed: true, assistant: false, approvals: false },
    } as PushRecipient;
    const service = new PushNotifications({
      store: { recipients: async () => [recipient] } as unknown as PushDeviceStore,
      environmentId: "env",
      sessions: async () => sessions,
      send: async (messages) => {
        if (messages[0]?.data.kind === "widget") throw new Error("relay unavailable");
        sent.push(...messages);
        return { failed: 0, unregistered: [] };
      },
    });
    await service.tick();
    sessions = [session("s", { needsInput: true })];
    await service.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0].data.kind).toBe("input");
  });
  it("allowlists metadata, orders attention first, counts all eligible sessions and bounds provider bytes", () => {
    const payload = widgetPushPayload(
      [
        session("running"),
        session("failed", { status: "idle", issue: "failed" }),
        session("question", { needsInput: true }),
        session("archived", { archived: true }),
        session("draft", { draft: true, status: "idle" }),
      ],
      now,
    );
    expect(payload.sessions.map((s) => s.kind)).toEqual(["question", "running", "failed"]);
    expect(payload.counts).toEqual({ running: 1, needsInput: 1, failed: 1 });
    expect(JSON.stringify(payload)).not.toMatch(/Secret|token|path|questionPrompt|issueMessage/);
    const large = widgetPushPayload(
      Array.from({ length: 40 }, (_, i) => session(`${i}${"😀".repeat(45)}`)),
      now,
    );
    expect(Buffer.byteLength(JSON.stringify(large))).toBeLessThan(3000);
    expect(large.complete).toBe(false);
  });
  it("ignores incidental timing changes, detects started/finished/question answered/failure transitions", () => {
    const identity = (patch: Partial<HostSessionSummary>) =>
      widgetPushIdentity(widgetPushPayload([session("s", patch)], now));
    expect(identity({ updatedAt: now + 1000 })).toBe(identity({}));
    expect(identity({ needsInput: true, inputKind: "approval" })).not.toBe(
      identity({ needsInput: true, inputKind: "question" }),
    );
    for (const patch of [
      { status: "idle" as const },
      { needsInput: true },
      { status: "idle" as const, issue: "failed" as const },
    ])
      expect(identity(patch)).not.toBe(identity({}));
  });
  it("keeps every session the phone shows as working, with its start time", () => {
    const idle = { status: "idle" as const, widgetContext: undefined };
    const payload = widgetPushPayload(
      [
        session("drafting", { draft: true, widgetContext: { startedAt: now - 1000 } }),
        session("delegating", {
          ...idle,
          waiting: { kind: "delegated", count: 1, since: now - 2000 },
        }),
        session("watching", {
          ...idle,
          wakeSources: [
            { kind: "pull-request", label: "acme/app#12", since: now - 3000, until: now + 1000 },
          ],
        }),
        session("expired", {
          ...idle,
          wakeSources: [{ kind: "pull-request", label: "acme/app#13", until: now - 1000 }],
        }),
        session("retrying", { ...idle, issue: "retrying" }),
        // A new turn after a failed one is work, not a failure.
        session("resumed", { issue: "failed" }),
        session("limited", { ...idle, widgetContext: { failureCategory: "rate_limited" } }),
      ],
      now,
    );
    const rows = Object.fromEntries(payload.sessions.map((row) => [row.id, row]));
    expect(payload.counts).toEqual({ running: 5, needsInput: 0, failed: 1 });
    expect(rows.expired).toBeUndefined();
    expect(rows.drafting).toMatchObject({ kind: "running", startedAt: now - 1000 });
    // Installed phones refuse a whole update with a running row that is not `running`.
    expect(rows.delegating).toMatchObject({
      kind: "running",
      status: "running",
      waiting: true,
      startedAt: now - 2000,
    });
    expect(rows.watching).toMatchObject({ status: "running", waiting: true });
    expect(rows.retrying).toMatchObject({ kind: "running", status: "running" });
    expect(rows.resumed.kind).toBe("running");
    expect(rows.limited.kind).toBe("failed");
    expect(JSON.stringify(payload)).not.toContain("acme");
  });
  it("does not let old failures push working sessions out of a full update", () => {
    const failed = Array.from({ length: 12 }, (_, i) =>
      session(`failed-${i}`, { status: "idle", issue: "failed" }),
    );
    const payload = widgetPushPayload([...failed, session("work", { updatedAt: now - 1000 })], now);
    expect(payload.sessions[0].id).toBe("work");
    expect(payload.complete).toBe(false);
  });
  it("sends localized approval and question bodies without changing the input route", async () => {
    const sent: ExpoPushMessage[] = [];
    let sessions = [session("s")];
    const recipient = {
      deviceHash: "phone",
      pushToken: "ExpoPushToken[token1234]",
      title: "bycoda",
      texts: { input: "Waiting", question: "Answer needed", sessionApproval: "Approval needed" },
      events: { input: true },
    } as PushRecipient;
    const service = new PushNotifications({
      store: { recipients: async () => [recipient] } as unknown as PushDeviceStore,
      environmentId: "env",
      sessions: async () => sessions,
      send: async (messages) => {
        sent.push(...messages);
        return { failed: 0, unregistered: [] };
      },
    });
    await service.tick();
    sessions = [session("s", { needsInput: true, inputKind: "approval" })];
    await service.tick();
    sessions = [session("s", { needsInput: true, inputKind: "question" })];
    await service.tick();
    expect(sent).toMatchObject([
      { body: "Approval needed", data: { kind: "input", inputKind: "approval" } },
      { body: "Answer needed", data: { kind: "input", inputKind: "question" } },
    ]);
  });
  it("saves an iPhone's few background wake-ups for real changes", async () => {
    let wall = now;
    let sessions = [session("s")];
    const sent: string[] = [];
    const phone = (platform: "ios" | "android") =>
      ({
        pushToken: platform,
        platform,
        events: {},
        widgetUpdates: true,
      }) as unknown as PushRecipient;
    const service = new PushNotifications({
      store: {
        recipients: async () => [phone("ios"), phone("android")],
      } as unknown as PushDeviceStore,
      environmentId: "env",
      sessions: async () => sessions,
      wallNow: () => wall,
      send: async (messages) => {
        sent.push(...messages.map((message) => message.to));
        return { failed: 0, unregistered: [] };
      },
    });
    service.desktopPresence("desktop", true);
    const minutes = async (count: number) => {
      sent.length = 0;
      for (let i = 0; i < count; i++) {
        wall += 60_000;
        await service.tick();
      }
      return sent.filter((to) => to === "ios").length;
    };
    await service.tick();
    expect(sent).toEqual(["ios", "android"]);
    expect(await minutes(60)).toBe(0);
    expect(sent).toHaveLength(15);
    sessions = [session("s", { needsInput: true })];
    expect(await minutes(1)).toBe(1);
    // One refresh before the widget drops content that is two hours old.
    expect(await minutes(119)).toBe(1);
  });
  it("coalesces ticks, sends while desktop active, heartbeats and respects legacy/event gates", async () => {
    let wall = now;
    let sessions = [session("s")];
    const sent: ExpoPushMessage[] = [];
    const base = {
      pushToken: "ExpoPushToken[token1234]",
      platform: "android",
      events: { finished: true, input: true, failed: true, assistant: false, approvals: false },
      widgetUpdates: true,
    } as PushRecipient;
    let recipients = [base];
    const service = new PushNotifications({
      store: { recipients: async () => recipients } as unknown as PushDeviceStore,
      environmentId: "env",
      sessions: async () => sessions,
      wallNow: () => wall,
      send: async (messages) => {
        sent.push(...messages);
        return { failed: 0, unregistered: [] };
      },
    });
    service.desktopPresence("desktop", true);
    await service.tick();
    await service.tick();
    expect(sent).toHaveLength(1);
    sessions = [session("s", { needsInput: true })];
    await service.tick();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      _contentAvailable: true,
      data: { kind: "widget", environmentId: "env" },
    });
    expect(sent[1].title).toBeUndefined();
    expect(sent[1].sound).toBeUndefined();
    wall += 4 * 60_000;
    await service.tick();
    expect(sent).toHaveLength(3);
    recipients = [{ ...base, widgetUpdates: undefined }];
    wall += 4 * 60_000;
    await service.tick();
    expect(sent).toHaveLength(3);
    recipients = [
      { ...base, events: { ...base.events, finished: false, input: false, failed: false } },
    ];
    wall += 4 * 60_000;
    await service.tick();
    // Switched-off banners leave the silent widget update on, and nothing else is sent.
    expect(sent).toHaveLength(4);
    expect(sent[3].data.kind).toBe("widget");
    expect(sent[3].title).toBeUndefined();
  });
});
