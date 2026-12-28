// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { HostSessionSummary } from "../../connections/model/protocol";
import { sessionNeedsInput } from "../../sessions/model/session";
import { sessionTurnStatus } from "../../sessions/model/sessionIssue";
import { syncDockBadge } from "./dockBadge";
import { saveNotificationsEnabled } from "./notifications";
import {
  listedNotificationSession,
  publishUnopenedAttention,
  subscribeUnopenedAttention,
  unopenedAttention,
} from "./unopenedSessions";

const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const listed = (patch: Partial<HostSessionSummary> = {}) =>
  listedNotificationSession(
    {
      id: "s",
      projectId: "p",
      revision: 1,
      status: "idle",
      updatedAt: 1,
      title: "Shop",
      harness: "claude",
      ...patch,
    },
    "/shop",
  );

afterEach(() => publishUnopenedAttention([]));

it("reads a listed row's question, approval, failure and usage limit without a transcript", () => {
  const asking = { status: "running" as const, needsInput: true };
  expect(sessionNeedsInput(listed({ ...asking, inputKind: "question" }))).toBe(true);
  expect(sessionNeedsInput(listed({ ...asking, inputKind: "approval" }))).toBe(true);
  expect(sessionNeedsInput(listed({ status: "running" }))).toBe(false);
  expect(sessionTurnStatus(listed({ issue: "failed", issueMessage: "Boom" }))).toBe("failed");
  expect(sessionTurnStatus(listed({ widgetContext: { failureCategory: "rate_limited" } }))).toBe(
    "usage-limited",
  );
  expect(sessionTurnStatus(listed())).toBeUndefined();
});

it("counts a session without a tab on the dock once, also just after it is opened", () => {
  const asking = listed({ status: "running", needsInput: true, inputKind: "question" });
  saveNotificationsEnabled(true);
  syncDockBadge([]);
  publishUnopenedAttention([asking]);
  syncDockBadge([]);
  expect(invoke).toHaveBeenLastCalledWith("set_dock_badge", { count: 1 });
  const calls = invoke.mock.calls.length;
  syncDockBadge([asking]);
  expect(invoke).toHaveBeenCalledTimes(calls);
  expect(unopenedAttention([asking])).toEqual([]);
});

it("tells the counters only when what they show changes", () => {
  const changed = vi.fn();
  const off = subscribeUnopenedAttention(changed);
  publishUnopenedAttention([listed()]);
  publishUnopenedAttention([listed({ updatedAt: 2 })]);
  expect(changed).toHaveBeenCalledTimes(1);
  publishUnopenedAttention([]);
  expect(changed).toHaveBeenCalledTimes(2);
  off();
});
