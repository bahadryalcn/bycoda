// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { saveNotificationEvent } from "../model/notificationEvents";
import * as activityDock from "../../sessions/model/activityDock";
import {
  probeNotificationPermission,
  saveNotificationsEnabled,
  setNotificationBatchDelay,
  setWindowFocused,
} from "../model/notifications";
import {
  publishUnseenFinished,
  unseenFinishedSnapshot,
} from "../../sessions/public/unseenFinished";
import { newSession, type Session } from "../../sessions/model/session";
import { publishUnopenedAttention } from "../model/unopenedSessions";
import { useAttentionNotifications, type ListedSessionRun } from "./useAttentionNotifications";

const invoke = vi.hoisted(() =>
  vi.fn(async (command: string) => {
    if (command === "notification_permission") return "granted";
  }),
);
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../connections/public/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/connections")>()),
  remoteSessionFor: (id: string) => (id === "shell" ? "host-parent" : undefined),
}));

function Harness({
  sessions,
  activeSessionId,
  listed,
}: {
  sessions: Session[];
  activeSessionId?: string;
  listed?: readonly ListedSessionRun[];
}) {
  useAttentionNotifications(sessions, activeSessionId, listed);
  return null;
}

const calls = (command: string) =>
  invoke.mock.calls
    .filter(([name]) => name === command)
    .map(([, args]) => args as Record<string, unknown>);

let root: Root;
let container: HTMLDivElement;

async function render(
  sessions: Session[],
  activeSessionId?: string,
  listed?: readonly ListedSessionRun[],
) {
  await act(async () => root.render(createElement(Harness, { sessions, activeSessionId, listed })));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
  });
  invoke.mockClear();
  saveNotificationsEnabled(true);
  setWindowFocused(false);
  setNotificationBatchDelay(0);
  publishUnseenFinished(new Set());
  await probeNotificationPermission();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function session(patch: Partial<Session>): Session {
  return {
    ...newSession("claude", "/work/app"),
    id: "s1",
    blocks: [
      { id: "u1", role: "user", text: "go" },
      { id: "a1", role: "assistant", text: "Server is up." },
    ],
    ...patch,
  };
}

it("waits for the turn to end even when only background commands are running", async () => {
  const working = session({ busy: true });
  await render([working]);
  expect(calls("show_notification")).toEqual([]);

  // Yielding to a subagent is not a finish.
  const waiting = {
    ...working,
    backgroundTasks: ["agent"],
    backgroundAgents: 1,
  };
  await render([waiting]);
  expect(calls("show_notification")).toEqual([]);

  const background = {
    ...working,
    backgroundTasks: ["dev server"],
    backgroundAgents: 0,
  };
  await render([background]);
  await render([working]);
  await render([background]);
  expect(calls("show_notification")).toEqual([]);

  const done = { ...working, busy: false };
  await render([done]);
  expect(calls("show_notification")).toEqual([
    expect.objectContaining({
      sessionId: "s1",
      title: "Finished, app",
      body: "Server is up.",
    }),
  ]);
  await render([{ ...done }]);
  expect(calls("show_notification")).toHaveLength(1);
});

it("announces a turn that ended normally exactly once", async () => {
  const working = { ...session({ busy: true }), id: "turn-end" };
  await render([working], "other");
  expect(calls("show_notification")).toEqual([]);

  const done = { ...working, busy: false };
  await render([done], "other");
  expect(calls("show_notification")).toEqual([
    expect.objectContaining({ sessionId: "turn-end", title: "Finished, app" }),
  ]);
  // A later render of the same idle turn says nothing new.
  await render([{ ...done, title: "renamed" }], "other");
  expect(calls("show_notification")).toHaveLength(1);
});

it("does not announce finished while delegated child sessions are still running", async () => {
  const parent = { ...session({ busy: true }), id: "parent-1" };
  const childRunning: Session = {
    ...session({ busy: true }),
    id: "child-1",
    modelSettings: {
      delegationParent: JSON.stringify({
        parentSessionId: "parent-1",
        runId: "run-1",
        kind: "subagent",
        model: "gemini-3",
        startedAt: 1,
      }),
    },
  };
  await render([parent, childRunning], "other");
  expect(calls("show_notification")).toEqual([]);

  // Parent yields while the delegated child is still working: no finish banner.
  const parentYielded = { ...parent, busy: false };
  await render([parentYielded, childRunning], "other");
  expect(calls("show_notification")).toEqual([]);

  // Parent wakes up on an internal child result, then yields again while another child runs.
  const parentWoken = {
    ...parent,
    busy: true,
    blocks: [
      ...parent.blocks,
      { id: "u-internal", role: "user" as const, text: "child report", internal: true },
    ],
  };
  await render([parentWoken, childRunning], "other");
  await render([{ ...parentWoken, busy: false }, childRunning], "other");
  expect(calls("show_notification")).toEqual([]);

  // Once the delegated child completes and parent is idle, finish is announced once.
  await render(
    [
      { ...parentWoken, busy: false },
      { ...childRunning, busy: false },
    ],
    "other",
  );
  expect(calls("show_notification")).toHaveLength(1);
  expect(calls("show_notification")[0]).toMatchObject({
    sessionId: "parent-1",
    title: "Finished, app",
  });
});

it("stays quiet between the subagent reports of another computer's conversation", async () => {
  // The Host leaves the children out of its list, and says that an idle row waits for them.
  const row = (status: string, children = 0, fresh = true): ListedSessionRun => ({
    session: {
      id: "host-parent",
      status,
      ...(children ? { waiting: { kind: "delegated" as const, count: children } } : {}),
    },
    fresh,
  });
  const turn = (id: string, busy: boolean) =>
    session({
      id: "shell",
      busy,
      blocks: [
        { id, role: "user", text: "Subagent completion" },
        { id: `${id}-reply`, role: "assistant", text: "Noted." },
      ],
    });
  // No child is known here: only the Host's list says that one still runs.
  await render([turn("report-1", true)], "other", [row("running")]);
  // The transcript ends first, then the list follows.
  await render([turn("report-1", false)], "other", [row("running")]);
  await render([turn("report-1", false)], "other", [row("idle", 2)]);
  // A lost connection does not turn the wait into a finish.
  await render([turn("report-1", false)], "other", [row("idle", 0, false)]);
  await render([turn("report-2", true)], "other", [row("running")]);
  await render([turn("report-2", false)], "other", [row("idle", 1)]);
  expect(calls("show_notification")).toEqual([]);

  await render([turn("report-3", true)], "other", [row("running")]);
  await render([turn("report-3", false)], "other", [row("running")]);
  expect(calls("show_notification")).toEqual([]);
  await render([turn("report-3", false)], "other", [row("idle")]);
  expect(calls("show_notification")).toHaveLength(1);
});

it("announces the finish although the held copy of an ended child still says it runs", async () => {
  const parent = session({ id: "stale-parent", busy: true });
  const staleChild = session({
    id: "stale-child",
    busy: true,
    modelSettings: {
      delegationParent: JSON.stringify({
        parentSessionId: "stale-parent",
        runId: "run-1",
        kind: "subagent",
        model: "gemini-3",
        startedAt: 1,
      }),
    },
  });
  const row = (status: string) => ({ session: { id: "stale-parent", status }, fresh: true });
  await render([parent, staleChild], "other", [row("running")]);
  await render([{ ...parent, busy: false }, staleChild], "other", [row("idle")]);
  expect(calls("show_notification")).toHaveLength(1);
});

it("badges the taskbar for a session that needs input and clears it once viewed", async () => {
  const asking = session({
    busy: true,
    blocks: [
      { id: "u1", role: "user", text: "go" },
      { id: "p", role: "approval", text: "Run it", approval: { requestId: 1 } },
    ],
  });
  await render([asking], "other");
  expect(calls("set_taskbar_attention").at(-1)).toEqual({
    count: 1,
    flash: "critical",
  });

  // Looking at it in a focused window clears the badge.
  await act(async () => setWindowFocused(true));
  await render([asking], "s1");
  expect(calls("set_taskbar_attention").at(-1)).toMatchObject({ count: 0 });
});

it("leaves the taskbar alone when the taskbar setting is off", async () => {
  localStorage.setItem("bycoda.notifications.events.v1", JSON.stringify({ taskbar: false }));
  await render(
    [
      session({
        busy: true,
        blocks: [
          {
            id: "p",
            role: "approval",
            text: "Run it",
            approval: { requestId: 1 },
          },
        ],
      }),
    ],
    "other",
  );
  expect(calls("set_taskbar_attention")).toEqual([]);
});

it.each([
  [true, true],
  [true, false],
  [false, true],
])("routes retry and failure by app focus (focused: %s, visible: %s)", async (focused, visible) => {
  const working = { ...session({ busy: true }), id: `retry-warning-${focused}-${visible}` };
  setWindowFocused(focused);
  const activeId = visible ? working.id : "another-chat";
  await render([working], activeId);
  const retry = { ...working, retryMessage: "Reconnecting... 1/5" };
  await render([retry], activeId);
  await render([{ ...retry, retryMessage: "Reconnecting... 2/5" }], activeId);
  expect(calls("show_notification")).toEqual(
    focused
      ? []
      : [
          expect.objectContaining({
            title: "Retrying, app",
            body: "Reconnecting... 1/5",
          }),
        ],
  );
  const failed = {
    ...working,
    busy: false,
    blocks: [
      ...working.blocks,
      {
        id: "failure",
        role: "system" as const,
        notice: "error" as const,
        text: "Connection failed",
      },
    ],
  };
  await render([failed], activeId);
  await render([{ ...failed, title: "renamed" }], activeId);
  expect(calls("show_notification")).toEqual(
    focused
      ? []
      : [
          expect.objectContaining({ title: "Retrying, app", body: "Reconnecting... 1/5" }),
          expect.objectContaining({ title: "Failed, app", body: "Connection failed" }),
        ],
  );
});

const askingSession = () =>
  session({
    busy: true,
    blocks: [
      { id: "u1", role: "user", text: "go" },
      { id: "p", role: "approval", text: "Run it", approval: { requestId: 1 } },
    ],
  });

it("clears stale taskbar attention when the taskbar preference changes without a session update", async () => {
  await render([askingSession()], "other");
  expect(calls("set_taskbar_attention").at(-1)).toEqual({ count: 1, flash: "critical" });

  await act(async () => {
    saveNotificationEvent("taskbar", false);
  });
  expect(calls("set_taskbar_attention").at(-1)).toMatchObject({ count: 0 });

  await act(async () => {
    saveNotificationsEnabled(false);
  });
  await act(async () => {
    saveNotificationEvent("taskbar", true);
  });
  // Desktop notifications are off, so re-enabling the taskbar flag shows nothing.
  expect(calls("set_taskbar_attention").at(-1)).toMatchObject({ count: 0 });
});

it("resends an unchanged taskbar count after the native call failed", async () => {
  let failNext = true;
  invoke.mockImplementation(async (command: string) => {
    if (command === "set_taskbar_attention" && failNext) {
      failNext = false;
      throw new Error("taskbar unavailable");
    }
    if (command === "notification_permission") return "granted";
  });
  try {
    const asking = askingSession();
    await render([asking], "other");
    expect(calls("set_taskbar_attention")).toHaveLength(1);

    await render([{ ...asking }], "other");
    expect(calls("set_taskbar_attention")).toHaveLength(2);
    expect(calls("set_taskbar_attention").at(-1)).toEqual({ count: 1, flash: "critical" });
  } finally {
    invoke.mockImplementation(async (command: string) => {
      if (command === "notification_permission") return "granted";
    });
  }
});

it("counts an unseen finished or failed session on the taskbar, and clears it once viewed", async () => {
  const done = session({ id: "done" });
  const failed = session({ id: "failed" });
  await render([done, failed], "other");
  expect(calls("set_taskbar_attention")).toEqual([]);
  await act(async () => publishUnseenFinished(new Set(["done", "failed"])));
  expect(calls("set_taskbar_attention").at(-1)).toMatchObject({ count: 2 });
  setWindowFocused(true);
  await render([done, failed], "done");
  expect(calls("set_taskbar_attention").at(-1)).toMatchObject({ count: 1 });
  // The sidebar store is untouched by the taskbar view rules.
  expect(unseenFinishedSnapshot().has("done")).toBe(true);
});

it("does not count a muted question without a tab as a finished turn", async () => {
  localStorage.setItem("bycoda.notifications.events.v1", JSON.stringify({ input: false }));
  const pendingQuestion = { requestId: 0, title: "Which?", questions: [] };
  await render([]);
  await act(async () => publishUnopenedAttention([session({ id: "asking", pendingQuestion })]));
  expect(calls("set_taskbar_attention")).toEqual([]);
  await act(async () => publishUnopenedAttention([]));
});

it("counts a finished session without a tab on the taskbar", async () => {
  await render([]);
  await act(async () => publishUnopenedAttention([session({ id: "host-only" })]));
  expect(calls("set_taskbar_attention").at(-1)).toMatchObject({ count: 1 });
  await act(async () => publishUnopenedAttention([]));
  expect(calls("set_taskbar_attention").at(-1)).toMatchObject({ count: 0 });
});

it("hides unseen finishes from the taskbar when the taskbar setting is off, but keeps the shared set", async () => {
  localStorage.setItem("bycoda.notifications.events.v1", JSON.stringify({ taskbar: false }));
  await render([session({ id: "done" })], "other");
  await act(async () => publishUnseenFinished(new Set(["done"])));
  expect(calls("set_taskbar_attention")).toEqual([]);
  expect(unseenFinishedSnapshot().has("done")).toBe(true);
});

it("rescans only the session whose transcript changed on a sessions update", async () => {
  const quiet = session({ id: "quiet", busy: true });
  const streaming = session({ id: "streaming", busy: true });
  const scans = vi.spyOn(activityDock, "deriveActivityDock");
  onTestFinished(() => {
    scans.mockRestore();
  });
  const scansFor = (blocks: typeof quiet.blocks) =>
    scans.mock.calls.filter(([input]) => input.blocks === blocks);
  await render([quiet, streaming], "other");
  expect(scansFor(quiet.blocks)).toHaveLength(1);

  // A streaming flush replaces only the streaming session's blocks.
  const flushed = {
    ...streaming,
    blocks: [...streaming.blocks, { id: "a2", role: "assistant" as const, text: "more" }],
  };
  await render([quiet, flushed], "other");
  expect(scansFor(flushed.blocks)).toHaveLength(1);
  expect(scansFor(quiet.blocks)).toHaveLength(1);

  // The cache never hides a phase change: the quiet session now waits for approval.
  const asking = {
    ...quiet,
    blocks: [
      ...quiet.blocks,
      { id: "p", role: "approval" as const, text: "Run", approval: { requestId: 3 } },
    ],
  };
  await render([asking, flushed], "other");
  expect(calls("set_taskbar_attention").at(-1)).toEqual({ count: 1, flash: "critical" });
});
