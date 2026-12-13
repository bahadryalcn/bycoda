import { expect, it } from "vitest";
import { summary } from "../store";
import { newSession } from "../../src/features/sessions/model/session";
import {
  appendUser,
  applyHarnessEvent,
  stopStreaming,
} from "../../src/integrations/harness/core/apply";

it("keeps the last known owner clock for untimed legacy continuations and drafts", () => {
  const session = newSession("codex", "/repo");
  const host = {
    session,
    projectId: "project",
    revision: 2,
    updatedAt: 500,
    status: "running" as const,
  };
  session.blocks = [{ id: "owner", role: "user", text: "go", startedAt: 100 }];
  session.blocks.push({ id: "first", role: "user", text: "also", continuationOf: "owner" });
  expect(summary(host).widgetContext?.startedAt).toBe(100);
  session.blocks = [
    ...session.blocks,
    { id: "second", role: "user", text: "again", continuationOf: "first" },
    { id: "draft", role: "user", text: "unsent", draft: true },
  ];
  expect(summary(host).widgetContext?.startedAt).toBe(100);
  session.blocks = [
    ...session.blocks,
    { id: "next", role: "user", text: "new turn", startedAt: 500 },
  ];
  expect(summary(host).widgetContext?.startedAt).toBe(500);
});

it("times work from the last owner message across delegation, automatic wakes and question replies", () => {
  const session = newSession("codex", "/repo");
  const host = {
    session,
    projectId: "project",
    revision: 3,
    updatedAt: 900,
    status: "running" as const,
  };
  session.blocks = [
    { id: "owner", role: "user", text: "go", startedAt: 100, durationMs: 90 },
    { id: "auto", role: "user", text: "resume", startedAt: 200, internal: true },
    { id: "restart", role: "user", text: "Continue from where you left off.", startedAt: 250 },
    {
      id: "notice",
      role: "user",
      text: "done",
      startedAt: 300,
      author: { kind: "delegation", reason: "completion", runId: "worker", title: "worker" },
    },
    { id: "answer", role: "user", text: "yes", continuationOf: "notice", questionAnswers: [] },
  ];
  expect(summary(host).widgetContext?.startedAt).toBe(100);
  const steer = {
    id: "steer",
    role: "user" as const,
    text: "add tests",
    continuationOf: "notice",
    ownerSubmittedAt: 400,
  };
  session.blocks = [...session.blocks, { ...steer, draft: true, followUpDelivery: "pending" }];
  expect(summary(host).widgetContext?.startedAt).toBe(100);
  session.blocks = [
    ...session.blocks.slice(0, -1),
    steer,
    { id: "wake", role: "user", text: "resume", startedAt: 500, durationMs: 20, agentText: true },
  ];
  expect(summary(host).widgetContext?.startedAt).toBe(400);
  expect(summary({ ...host, status: "idle" }).widgetContext?.completedAt).toBe(520);
});

it("includes retry and failure attention in host summaries and clears it after recovery", () => {
  const working = appendUser(newSession("codex", "/repo"), "go");
  const retry = applyHarnessEvent(working, {
    type: "status",
    key: "provider-retry",
    text: "Reconnecting... 1/5",
  });
  const host = {
    session: retry,
    projectId: "project",
    revision: 2,
    updatedAt: 100,
    status: "running" as const,
  };
  expect(summary(host)).toMatchObject({
    issue: "retrying",
    issueTurnId: working.blocks[0].id,
    issueMessage: "Reconnecting... 1/5",
  });
  const recovered = applyHarnessEvent(retry, { type: "message.delta", text: "Recovered" });
  expect(summary({ ...host, session: recovered }).issue).toBeUndefined();
  const failed = stopStreaming(
    applyHarnessEvent(retry, { type: "session.error", message: "Connection failed" }),
  );
  expect(summary({ ...host, session: failed, status: "idle" })).toMatchObject({
    issue: "failed",
    issueMessage: "Connection failed",
  });
});

it.each([
  [
    "Fable 5.2 requires usage credits. Switch to another model to continue. (HTTP 429)",
    "rate_limited",
  ],
  ["Stopped by you.", "stopped"],
] as const)("projects %s without a generic failed issue", (message, failureCategory) => {
  const running = appendUser(newSession("claude", "/repo"), "go");
  const settled = stopStreaming(applyHarnessEvent(running, { type: "session.error", message }));
  const host = {
    session: settled,
    projectId: "project",
    revision: 2,
    updatedAt: 100,
    status: "idle" as const,
  };
  expect(summary(host)).toMatchObject({ widgetContext: { failureCategory } });
  expect(summary(host).issue).toBeUndefined();
});

it("keeps the owner stop on an execution with a later steer", () => {
  const session = newSession("claude", "/repo");
  session.blocks = [
    { id: "prompt", role: "user", text: "go", turnOutcome: "stopped" },
    { id: "steer", role: "user", text: "focus", continuationOf: "prompt" },
    { id: "error", role: "system", text: "Cancelled mid-request", notice: "error" },
  ];
  const host = {
    session,
    projectId: "project",
    revision: 2,
    updatedAt: 100,
    status: "idle" as const,
  };
  expect(summary(host)).toMatchObject({ widgetContext: { failureCategory: "stopped" } });
  expect(summary(host).issue).toBeUndefined();
});
