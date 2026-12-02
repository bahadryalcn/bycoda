import { expect, it } from "vitest";
import { summary } from "../store";
import { newSession } from "../../src/features/sessions/model/session";
import {
  appendUser,
  applyHarnessEvent,
  stopStreaming,
} from "../../src/integrations/harness/core/apply";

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
