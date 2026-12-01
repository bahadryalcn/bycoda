import { expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { recordSessionCaller } from "../sessions/session-caller";
import {
  beginOperatorRun,
  endOperatorRun,
  hasOperator,
  isOperatorRun,
  operatorRunId,
} from "./operator-grant";

function chat(patch: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
  return {
    status: "running",
    runId: "run",
    ...patch,
    session: { id: "chat", blocks: [], ...session },
  } as unknown as HostSession;
}
function caller(runId?: string, sessionId = "chat") {
  const principal = { kind: "session", sessionId };
  recordSessionCaller(principal, runId ? { sessionId, runId } : undefined);
  return principal;
}

it("belongs to one running run of one Host", () => {
  const store = {};
  expect(operatorRunId(store, chat())).toBeUndefined();
  beginOperatorRun(store, "chat", "run", true);
  expect(operatorRunId(store, chat())).toBe("run");
  expect(isOperatorRun(store, "chat", "run")).toBe(true);
  expect(isOperatorRun(store, "chat", "next")).toBe(false);
  for (const value of [
    chat({ runId: "next" }),
    chat({ runId: undefined }),
    chat({ status: "idle" }),
    chat({ status: "interrupted" }),
    // Another chat, such as a branch, an import or a handoff.
    chat({}, { id: "branch" }),
  ])
    expect(operatorRunId(store, value)).toBeUndefined();
  // A restart opens a new store.
  expect(operatorRunId({}, chat())).toBeUndefined();

  beginOperatorRun(store, "chat", "next", false);
  expect(operatorRunId(store, chat())).toBeUndefined();
});

it("ends only the named run, and stays ended", () => {
  const store = {};
  beginOperatorRun(store, "chat", "run", true);
  // A Stop for an earlier run leaves the current one alone.
  expect(endOperatorRun(store, "chat", "earlier")).toBe(false);
  expect(operatorRunId(store, chat())).toBe("run");
  expect(endOperatorRun(store, "chat", "run")).toBe(true);
  expect(endOperatorRun(store, "chat", "run")).toBe(false);
  expect(operatorRunId(store, chat())).toBeUndefined();
});

it("covers only a request from the run's own process", () => {
  const store = {};
  beginOperatorRun(store, "chat", "run", true);
  const own = caller("run");
  expect(hasOperator(store, chat(), own)).toBe(true);
  for (const principal of [
    caller(), // Voice, native or unknown.
    caller("earlier"), // An old process, or one that a later run uses again.
    caller("run", "child"), // A subagent in its own chat.
    { ...own, runId: "run" }, // A copy, or an id the caller chose.
  ])
    expect(hasOperator(store, chat(), principal)).toBe(false);
  endOperatorRun(store, "chat", "run");
  expect(hasOperator(store, chat(), own)).toBe(false);
});

it("gives nothing for old marks, or when the run holds an agent's text", () => {
  const start = { id: "m2", role: "user", text: "/operator sort", bycoda: true };
  const steer = { id: "m3", role: "user", text: "Check", continuationOf: "m2" };
  const agent = { agentText: true };
  const store = {};
  const run = (...blocks: object[]) => operatorRunId(store, chat({}, { blocks }));
  expect(run(start)).toBeUndefined();
  beginOperatorRun(store, "chat", "run", true);
  // Only messages of the current run count.
  expect(run({ id: "m1", role: "user", text: "Old", ...agent }, start, steer)).toBe("run");
  expect(run({ ...start, ...agent })).toBeUndefined();
  expect(run(start, { ...steer, ...agent })).toBeUndefined();
  expect(run(start, { ...steer, author: { kind: "conversation" } })).toBeUndefined();
  // A saved draft is not in the run. A steer that is still being delivered is.
  expect(run(start, { id: "d", role: "user", text: "x", draft: true, ...agent })).toBe("run");
  expect(
    run(start, { ...steer, draft: true, followUpDelivery: "pending", ...agent }),
  ).toBeUndefined();
});
