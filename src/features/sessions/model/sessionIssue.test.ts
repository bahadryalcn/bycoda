import { expect, it, vi } from "vitest";
import { newSession } from "./session";
import { sessionErrorPresentation } from "./sessionErrorPresentation";

vi.mock("./sessionErrorPresentation", async (importActual) => {
  const actual = await importActual<typeof import("./sessionErrorPresentation")>();
  return { ...actual, sessionErrorPresentation: vi.fn(actual.sessionErrorPresentation) };
});

it("classifies the latest reply once per transcript, not on every status read", () => {
  const session = {
    ...newSession("codex", "/p"),
    blocks: [
      { id: "u", role: "user" as const, text: "go" },
      { id: "a", role: "assistant" as const, text: "Done. ".repeat(4000) },
    ],
  };
  vi.mocked(sessionErrorPresentation).mockClear();
  for (let read = 0; read < 5; read++) expect(sessionTurnStatus(session)).toBeUndefined();
  expect(sessionErrorPresentation).toHaveBeenCalledTimes(1);
});
import {
  listedSessionTurnStatus,
  sessionIssue,
  sessionRetryNotice,
  sessionTurnStatus,
  shouldInheritStoredIssue,
} from "./sessionIssue";
import { liveAgentsFromSessions } from "./liveAgents";
import { liveSessionInfos } from "./recentSessions";
import { historyWithLiveSessions, summaryFromSession } from "../data/sessionHistory";
import {
  appendUser,
  applyHarnessEvent,
  applyHarnessEvents,
  stopStreaming,
} from "../../../integrations/harness/core/apply";

it.each([
  ["Reconnecting... 3/5", true, "3/5"],
  ["Reconnecting… 2/5", true, "2/5"],
  ["Reconnecting…", true, undefined],
  ["Retrying (2/3)…", false, "2/3"],
  ["Retrying (1/3)...", false, "1/3"],
  ["Retrying (attempt 2): Service unavailable", false, "Retrying (attempt 2): Service unavailable"],
  ["Reconnecting to the MCP server failed", false, "Reconnecting to the MCP server failed"],
  ["Temporary service interruption", false, "Temporary service interruption"],
] as const)(
  "formats provider retry notice %s without losing error details",
  (message, reconnecting, detail) => {
    expect(sessionRetryNotice(message)).toEqual({ reconnecting, detail });
  },
);

it("shows retries without interrupting the transcript and clears them on streaming progress", () => {
  const working = appendUser(newSession("codex", "/repo"), "go");
  const retry = applyHarnessEvent(working, {
    type: "status",
    key: "provider-retry",
    text: "Reconnecting... 1/5",
  });
  expect(retry.blocks).toBe(working.blocks);
  expect(sessionIssue(retry)).toBe("retrying");
  expect(liveAgentsFromSessions([retry])[0]).toMatchObject({
    issue: "retrying",
    activity: "Retrying",
    done: false,
  });
  expect(liveSessionInfos([retry])[0].status).toBe("retrying");
  expect(
    sessionIssue(applyHarnessEvents(retry, [{ type: "message.delta", text: "recovered" }])),
  ).toBeUndefined();
  expect(stopStreaming(retry).retryMessage).toBeUndefined();
  expect(appendUser(retry, "new turn").retryMessage).toBeUndefined();
});

it("keeps failures distinct from Done and overlays existing history until a new prompt", () => {
  const working = appendUser(newSession("codex", "/repo"), "go");
  const stored = summaryFromSession(working);
  const failed = stopStreaming(
    applyHarnessEvent(working, { type: "session.error", message: "Service unavailable" }),
  );
  expect(sessionIssue(failed)).toBe("failed");
  expect(liveAgentsFromSessions([failed])).toEqual([]);
  expect(liveAgentsFromSessions([failed], new Set([failed.id]))[0]).toMatchObject({
    issue: "failed",
    activity: "Failed",
    done: true,
  });
  expect(liveSessionInfos([failed], new Set([failed.id]))[0].status).toBe("failed");
  const listed = new Set([failed.id]);
  expect(historyWithLiveSessions([stored], [failed], "/repo", undefined, [], listed)[0].issue).toBe(
    "failed",
  );
  expect(sessionIssue(appendUser(failed, "try again"))).toBeUndefined();
});

it.each([
  ["Stopped by you.", "stopped"],
  ["Fable 5.2 requires usage credits. Switch to another model to continue.", "usage-limited"],
  ["You've hit your weekly limit · resets 8am", "usage-limited"],
] as const)("classifies saved provider text %s without a generic failure", (message, status) => {
  const working = appendUser(newSession("claude", "/repo"), "go");
  const settled = stopStreaming(applyHarnessEvent(working, { type: "session.error", message }));
  expect(sessionTurnStatus(settled)).toBe(status);
  expect(sessionIssue(settled)).toBeUndefined();
  expect(sessionTurnStatus(appendUser(settled, "new turn"))).toBeUndefined();
});

it("reads semantic states from current and older Host summaries", () => {
  expect(
    listedSessionTurnStatus({ status: "idle", issue: "failed", issueMessage: "Stopped by you." }),
  ).toBe("stopped");
  expect(
    listedSessionTurnStatus({
      status: "idle",
      issue: "failed",
      issueMessage: "Fable 5.2 requires usage credits.",
    }),
  ).toBe("usage-limited");
  expect(
    listedSessionTurnStatus({ status: "idle", widgetContext: { failureCategory: "rate_limited" } }),
  ).toBe("usage-limited");
  expect(
    listedSessionTurnStatus({ status: "idle", widgetContext: { failureCategory: "stopped" } }),
  ).toBe("stopped");
  expect(
    listedSessionTurnStatus({
      status: "interrupted",
      widgetContext: { failureCategory: "stopped" },
    }),
  ).toBeUndefined();
  expect(
    listedSessionTurnStatus({
      status: "idle",
      issue: "failed",
      issueMessage: "HTTP 429 Too many requests",
    }),
  ).toBe("failed");
});

it("clears stopped status after a later user message even on a continued turn", () => {
  const session = newSession("claude", "/repo");
  session.blocks = [
    { id: "p1", role: "user", text: "first", turnOutcome: "stopped" },
    { id: "s1", role: "system", notice: "interrupt", text: "Stopped by you." },
    { id: "p2", role: "user", text: "keep going", continuationOf: "p1" },
    { id: "a2", role: "assistant", text: "Done." },
  ];
  expect(sessionTurnStatus(session)).toBeUndefined();
});

it("does not inherit a stale stored issue once the latest root prompt is loaded or busy", () => {
  const loadedTail = {
    ...appendUser(newSession("claude", "/repo"), "follow-up"),
    historyPartial: true,
    busy: false,
  };
  expect(shouldInheritStoredIssue(loadedTail)).toBe(false);
  expect(shouldInheritStoredIssue({ ...loadedTail, blocks: [], busy: true })).toBe(false);
  expect(shouldInheritStoredIssue({ ...loadedTail, blocks: [], busy: false })).toBe(true);
  expect(shouldInheritStoredIssue({ ...loadedTail, historyLoading: true, busy: false })).toBe(true);
});
