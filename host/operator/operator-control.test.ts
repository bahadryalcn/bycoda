import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { HostStore } from "../store";
import {
  assertOperatorMessage,
  endOperatorForStop,
  endOperatorOnStop,
  sessionOperatorRpc,
} from "./operator-control";
import { beginOperatorRun, isOperatorRun } from "./operator-grant";

let store: HostStore;
beforeEach(() => {
  store = new HostStore(":memory:");
});
afterEach(() => store.close());

const owner = { authorized: async () => true };
const revoked = { authorized: async () => false };
const chat = (session: object = {}) =>
  ({
    status: "running",
    runId: "run",
    session: { id: "chat", blocks: [], ...session },
  }) as unknown as HostSession;

it("shows the run that has Operator, and ends only that run", async () => {
  vi.spyOn(store, "session").mockResolvedValue(chat());
  const get = () => sessionOperatorRpc.get(store, { sessionId: "chat" }, owner);
  const end = (runId: string, context = owner) =>
    sessionOperatorRpc.end(store, { sessionId: "chat", runId }, context);
  expect(await get()).toEqual({ runId: null });
  beginOperatorRun(store, "chat", "run", true);
  expect(await get()).toEqual({ runId: "run" });
  expect(await end("earlier")).toEqual({ ended: false });
  await expect(end("run", revoked)).rejects.toThrow("revoked");
  expect(await get()).toEqual({ runId: "run" });
  expect(await end("run")).toEqual({ ended: true });
  expect(await end("run")).toEqual({ ended: false });
  expect(await get()).toEqual({ runId: null });
});

it("turns Operator off without storage", async () => {
  const blocked = {};
  beginOperatorRun(blocked, "chat", "run", true);
  expect(await sessionOperatorRpc.end(blocked, { sessionId: "chat", runId: "run" }, owner)).toEqual(
    { ended: true },
  );
});

it("ends Operator for an authorized Stop of its run, and for nothing else", async () => {
  const on = () => isOperatorRun(store, "chat", "run");
  const stop = { type: "cancel", sessionId: "chat", runId: "run" };
  beginOperatorRun(store, "chat", "run", true);
  await expect(endOperatorOnStop(store, stop, revoked)).rejects.toThrow("revoked");
  for (const other of [
    undefined,
    { ...stop, runId: "earlier" },
    { ...stop, runId: undefined },
    { ...stop, type: "stopItem" },
    { ...stop, sessionId: "other" },
  ])
    await endOperatorOnStop(store, other, owner);
  expect(on()).toBe(true);
  await endOperatorOnStop(store, stop, owner);
  expect(on()).toBe(false);

  beginOperatorRun(store, "chat", "run", true);
  endOperatorForStop(store, stop);
  expect(on()).toBe(false);
});

const text = "/operator sort the chats";
const prepare = (context = owner) =>
  sessionOperatorRpc.prepare(store, { sessionId: "chat", messageId: "m1", text }, context);
const message = { id: "m1", text, context: false };

it("takes only the exact message that a client prepared", async () => {
  await expect(assertOperatorMessage(store, chat(), message)).rejects.toThrow("Update this app");
  await expect(prepare(revoked)).rejects.toThrow("revoked");
  await expect(assertOperatorMessage(store, chat(), message)).rejects.toThrow("Update this app");
  await prepare();
  // A retry prepares the same message again.
  expect(await prepare()).toEqual({ prepared: true });
  await expect(assertOperatorMessage(store, chat(), message)).resolves.toBeUndefined();
  for (const other of [
    { ...message, id: "m2" },
    // An older client edited the same queued row.
    { ...message, text: "/operator send the plan" },
  ])
    await expect(assertOperatorMessage(store, chat(), other)).rejects.toThrow("Update this app");
  await expect(assertOperatorMessage(store, chat({ id: "branch" }), message)).rejects.toThrow(
    "Update this app",
  );
  // Preparing a message turns nothing on.
  expect(isOperatorRun(store, "chat", "run")).toBe(false);
});

it("takes no cards, waiting handoff, replayed context or running background work", async () => {
  await prepare();
  const handoff = {
    id: "h",
    role: "handoff",
    text: "Earlier work",
    handoff: { from: "codex", to: "claude", pending: true, status: "ready" },
  };
  await expect(assertOperatorMessage(store, chat(), { ...message, context: true })).rejects.toThrow(
    "cards or context",
  );
  for (const session of [{ pendingContextReplay: "Earlier" }, { blocks: [handoff] }])
    await expect(assertOperatorMessage(store, chat(session), message)).rejects.toThrow(
      "cards or context",
    );
  for (const session of [{ backgroundAgents: 1 }, { backgroundTasks: [{ id: "task" }] }])
    await expect(assertOperatorMessage(store, chat(session), message)).rejects.toThrow(
      "background work",
    );
});
