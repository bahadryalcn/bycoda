// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { saveNotificationEvent } from "./notificationEvents";
import { readNotificationHistory, type NotificationHistoryEntry } from "./notificationHistory";
import { updateNotificationPreferences } from "./notificationPreferences";
import {
  announceSessionFinished,
  announceSessionIssue,
  notifyAssistant,
  notifyBackground,
  notifyDailySummary,
  notifyServerItem,
  pendingInputNotifications,
  saveNotificationsEnabled,
  setNotificationBatchDelay,
  setWindowFocused,
} from "./notifications";
import { pendingApprovalNotices } from "./approvalToast";

const { invoke, locked } = vi.hoisted(() => ({
  invoke: vi.fn(),
  locked: new Set<string>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../group-lock/model/groupLock", () => ({
  isProjectLocked: (path: string) => locked.has(path),
  subscribeGroupLock: () => () => undefined,
}));

const logged = async (count: number): Promise<NotificationHistoryEntry[]> => {
  await vi.waitFor(() => expect(readNotificationHistory().length).toBeGreaterThanOrEqual(count));
  return readNotificationHistory();
};
const banners = () => invoke.mock.calls.filter(([command]) => command === "show_notification");

function finishedSession(path = "/work/app"): Session {
  const session = newSession("claude", path);
  return {
    ...session,
    title: "Fix tests",
    blocks: [
      { id: "u", role: "user", text: "go" },
      { id: "a", role: "assistant", text: "All green" },
    ],
  };
}

beforeEach(() => {
  localStorage.clear();
  locked.clear();
  invoke.mockReset();
  invoke.mockResolvedValue(true);
  saveNotificationsEnabled(true);
  setWindowFocused(false);
  setNotificationBatchDelay(0);
});

it("records a finished turn once, with a conversation target, even when the window is focused", async () => {
  setWindowFocused(true);
  const session = finishedSession();
  await announceSessionFinished(session, false);
  const [entry, ...rest] = await logged(1);
  expect(rest).toEqual([]);
  expect(entry).toMatchObject({
    kind: "finished",
    sessionId: session.id,
    cwd: "/work/app",
    label: "All green",
  });
  expect(banners()).toEqual([]);
});

it("records a failed turn even when banners are off", async () => {
  saveNotificationsEnabled(false);
  const session = {
    ...finishedSession(),
    blocks: [
      { id: "u", role: "user" as const, text: "go" },
      { id: "e", role: "system" as const, text: "Crashed", notice: "error" as const },
    ],
  };
  await announceSessionIssue(session, "failed", false);
  const [entry] = await logged(1);
  expect(entry).toMatchObject({ kind: "failed", sessionId: session.id, label: "Crashed" });
  expect(banners()).toEqual([]);
});

it("does not record an event whose setting is off or whose project is muted", async () => {
  saveNotificationEvent("finished", false);
  await announceSessionFinished(finishedSession(), false);
  saveNotificationEvent("finished", true);
  updateNotificationPreferences(["local:/private"], { mutedUntil: null });
  await announceSessionFinished(finishedSession("/private"), false);
  await notifyBackground({ target: "tasks", kind: "failed", message: "x" }); // recorded below
  saveNotificationEvent("failed", false);
  await notifyBackground({ target: "tasks", kind: "failed", message: "off" });
  const entries = await logged(1);
  expect(entries.map((entry) => entry.title)).toEqual(["x"]);
});

it("masks a conversation in a locked group instead of recording its text", async () => {
  locked.add("/work/app");
  const session = finishedSession();
  await announceSessionFinished(session, false);
  const [entry] = await logged(1);
  expect(entry).toMatchObject({ kind: "finished", sessionId: session.id, title: "" });
  expect(JSON.stringify(entry)).not.toContain("All green");
  expect(entry.label).toBe("A session in a locked group needs attention");
});

it("does not log a daily summary the focused window suppressed, and dedupes its retries", async () => {
  setWindowFocused(true);
  expect(await notifyDailySummary("Summary")).toBe(false);
  expect(await logged(0)).toEqual([]);
  setWindowFocused(false);
  await notifyDailySummary("Summary", 1_800_000_000_000);
  await notifyDailySummary("Summary", 1_800_000_000_000);
  expect(await logged(1)).toHaveLength(1);
});

it("logs a retried account item once, even when no banner goes out", async () => {
  setWindowFocused(true);
  const item = {
    title: "New sign-in",
    body: "A new device",
    createdAt: "2026-12-04T08:00:00.000Z",
  };
  expect(await notifyServerItem(item)).toBe(false);
  expect(await notifyServerItem(item)).toBe(false);
  expect(await notifyServerItem({ ...item, createdAt: undefined }, { log: false })).toBe(false);
  const entries = await logged(1);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ kind: "account", occurredAt: Date.parse(item.createdAt) });
  expect(entries[0]).not.toHaveProperty("count");
});

it("records background work, the summary, account items and assistant messages with their targets", async () => {
  await notifyBackground({ target: "automations", kind: "finished", message: "Nightly ran" });
  await notifyDailySummary("3 tasks done");
  await notifyServerItem({ title: "New sign-in", body: "A new device" });
  await notifyAssistant({
    title: "Job waiting",
    body: "Needs you",
    kind: "input",
    occurredAt: 1_800_000_000_000,
  });
  const entries = await logged(4);
  expect(entries.map((entry) => [entry.kind, entry.target, entry.sessionId])).toEqual(
    expect.arrayContaining([
      ["background", "background:automations", ""],
      ["background", "background:summary", ""],
      ["account", "background:account", ""],
      ["assistant", "background:assistant", ""],
    ]),
  );
  // The same assistant event delivered again is one entry.
  await notifyAssistant({
    title: "Job waiting",
    body: "Needs you",
    kind: "input",
    occurredAt: 1_800_000_000_000,
  });
  expect(readNotificationHistory()).toHaveLength(4);
});

it("masks an assistant message that touches a locked project", async () => {
  locked.add("/work/app");
  await notifyAssistant({
    title: "Secret job",
    body: "Private text",
    kind: "finished",
    projectPath: "/work/app",
    occurredAt: Date.now(),
  });
  const [entry] = await logged(1);
  expect(JSON.stringify(entry)).not.toContain("Private");
  expect(banners()).toEqual([]);
});

it("matches the request center on which sessions wait for input", () => {
  const ask = (id: string, patch: Partial<Session> = {}): Session => ({
    ...newSession("claude", "/work/app"),
    id,
    blocks: [{ id: `b${id}`, role: "approval", text: "Run", approval: { requestId: 1 } }],
    ...patch,
  });
  const sessions = [
    ask("plain"),
    ask("worker", { orchestrationLeadId: "lead" }),
    ask("inbox", { inboxAsk: { provider: "github" } as never }),
    ask("removed", { worktreeRemoved: true }),
  ];
  const ids = [...pendingInputNotifications(sessions).values()].map((item) => item.session.id);
  expect(new Set(ids)).toEqual(new Set(pendingApprovalNotices(sessions).map((n) => n.sessionId)));
  expect(ids).toEqual(expect.arrayContaining(["plain", "worker", "inbox"]));
  expect(ids).not.toContain("removed");
});

it("keeps the turn end time for a failure written after a reconnect, and the announcement time apart", async () => {
  const endedAt = Date.now() - 3_600_000;
  const session = {
    ...finishedSession(),
    blocks: [
      {
        id: "u",
        role: "user" as const,
        text: "go",
        startedAt: endedAt - 60_000,
        durationMs: 60_000,
      },
      { id: "e", role: "system" as const, text: "Crashed", notice: "error" as const },
    ],
  };
  await announceSessionIssue(session, "failed", false);
  const [entry] = await logged(1);
  expect(entry.occurredAt).toBe(endedAt);
  expect(entry.announcedAt).toBeGreaterThan(endedAt);
});

it("records two different errors of one turn as two entries", async () => {
  const turn = (id: string, text: string): Session => ({
    ...finishedSession(),
    id: "same",
    blocks: [
      { id: "u", role: "user", text: "go" },
      { id, role: "system", text, notice: "error" },
    ],
  });
  await announceSessionIssue(turn("e1", "Rate limited"), "failed", false);
  await announceSessionIssue(turn("e2", "Disk full"), "failed", false);
  // The same error block again, even with reworded text, is not a new event.
  await announceSessionIssue(turn("e2", "Disk is full"), "failed", false);
  const entries = await logged(2);
  expect(entries.map((entry) => entry.label).sort()).toEqual(["Disk full", "Rate limited"]);
});

it("records an exhausted model credit balance as a warning", async () => {
  const session = {
    ...finishedSession(),
    blocks: [
      { id: "u", role: "user" as const, text: "go" },
      {
        id: "e",
        role: "system" as const,
        notice: "error" as const,
        text: "Fable 5.2 requires usage credits.",
      },
    ],
  };
  await announceSessionIssue(session, "usage-limited", false);
  const [entry] = await logged(1);
  expect(entry).toMatchObject({ kind: "notice", tone: "warning" });
});

it("treats a Host summary failure and the opened session's error block as one event", async () => {
  const blocks = (error: Session["blocks"][number]) => [
    { id: "turn-1", role: "user" as const, text: "go" },
    error,
  ];
  await announceSessionIssue(
    {
      ...finishedSession(),
      id: "remote",
      blocks: blocks({ id: "issue", role: "system", text: "Failed", notice: "error" }),
    },
    "failed",
    false,
    "summary",
  );
  await announceSessionIssue(
    {
      ...finishedSession(),
      id: "remote",
      blocks: blocks({ id: "real", role: "system", text: "Rate limited", notice: "error" }),
    },
    "failed",
    false,
  );
  expect(await logged(1)).toHaveLength(1);
});

it("does not announce an old failure again after the app restarts", async () => {
  const failed = (turn: string, error = "issue"): Session => ({
    ...finishedSession(),
    id: "long-failed",
    blocks: [
      { id: turn, role: "user", text: "" },
      { id: error, role: "system", text: "Claude Code exited", notice: "error" },
    ],
  });
  const restart = async () => {
    vi.resetModules();
    const app = await import("./notifications");
    app.setWindowFocused(false);
    app.setNotificationBatchDelay(0);
    invoke.mockClear();
    return app;
  };
  await announceSessionIssue(failed("turn-1"), "failed", false, "summary");
  expect(banners()).toHaveLength(1);

  let app = await restart();
  await app.announceSessionIssue(failed("turn-1"), "failed", false, "summary");
  // Opening it shows the real error block of the same event.
  await app.announceSessionIssue(failed("turn-1", "real"), "failed", false);
  app = await restart();
  await app.announceSessionIssue(failed("turn-1", "real"), "failed", false);
  expect(banners()).toEqual([]);

  await app.announceSessionIssue(failed("turn-2"), "failed", false, "summary");
  expect(banners()).toHaveLength(1);
});

it("records only warnings, errors and notices that ask for it, never a transient confirmation", async () => {
  const { logToastAnnouncement } = await import("./notificationLog");
  const toast = (id: string, tone: "info" | "success" | "warning" | "danger" | "neutral") => ({
    id,
    title: "",
    message: `Message ${id}`,
    tone,
    occurredAt: Date.now(),
  });
  logToastAnnouncement(toast("saved", "success"));
  logToastAnnouncement(toast("copied", "info"));
  logToastAnnouncement(toast("plain", "neutral"));
  logToastAnnouncement({ ...toast("kept", "info"), persist: true });
  logToastAnnouncement({ ...toast("action", "success"), hasAction: true });
  logToastAnnouncement(toast("warn", "warning"));
  logToastAnnouncement(toast("fail", "danger"));
  const entries = await logged(4);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(
    readNotificationHistory()
      .map((entry) => [entry.key, entry.kind, entry.tone])
      .sort(),
  ).toEqual([
    ["action", "notice", undefined],
    ["fail", "failed", "danger"],
    ["kept", "notice", undefined],
    ["warn", "notice", "warning"],
  ]);
  expect(entries.some((entry) => entry.kind === "background")).toBe(false);
});

it("folds the same toast repeated five times into one counted row", async () => {
  const { logToastAnnouncement } = await import("./notificationLog");
  for (let i = 0; i < 5; i += 1) {
    logToastAnnouncement({
      id: `queue-${i}`,
      title: "Could not load queued messages",
      message: "Reload the queue",
      tone: "danger",
      occurredAt: 1_800_000_000_000 + i * 1000,
    });
  }
  await vi.waitFor(() => expect(readNotificationHistory()[0]?.count).toBe(5));
  expect(readNotificationHistory()).toHaveLength(1);
});

it("never shows the same sentence as title and description", async () => {
  const { logToastAnnouncement, logNotification } = await import("./notificationLog");
  logToastAnnouncement({
    id: "t1",
    title: "",
    message: "Saved offline",
    tone: "warning",
    occurredAt: 5,
  });
  logNotification({ kind: "background", key: "b", title: "Same", label: "Same", occurredAt: 6 });
  const entries = await logged(2);
  for (const entry of entries) expect(entry.label).not.toBe(entry.title);
  expect(entries.find((entry) => entry.key === "t1")).toMatchObject({
    title: "Saved offline",
    label: "",
  });
});
