import { describe, expect, it } from "vitest";
import { getHostRpcMethod, hostRpcHasEffect } from "./index";
import {
  SIDE_THREADS_CAPABILITY,
  SIDE_THREADS_RPC,
  SIDE_THREAD_LIMITS,
  SideThreadsReadResultSchema,
  type SideThreadsChange,
} from "./side-threads";

const threadId = "11111111-1111-4111-8111-111111111111";
const requestId = "0192f0c1-7b3a-7c21-9a55-0123456789ab";
const change = SIDE_THREADS_RPC["sessions.sideThreads.change"].params;
const read = SIDE_THREADS_RPC["sessions.sideThreads.read"].params;
const ask: SideThreadsChange = {
  action: "ask",
  sessionId: "chat",
  threadId,
  requestId,
  messageId: "22222222-2222-4222-8222-222222222222",
  text: "Why?",
};

describe("side thread contracts", () => {
  it("registers a read without effects and a change with effects behind the capability", () => {
    for (const [method, effect] of [
      ["sessions.sideThreads.read", false],
      ["sessions.sideThreads.change", true],
    ] as const) {
      const definition = getHostRpcMethod(method)!;
      expect(definition.requiredCapability).toBe(SIDE_THREADS_CAPABILITY);
      expect(hostRpcHasEffect(method, definition.kind)).toBe(effect);
    }
  });

  it("accepts each change with exactly its own fields", () => {
    const target = { sessionId: "chat", threadId };
    for (const value of [
      ask,
      { action: "retry", ...target, requestId },
      { action: "stop", ...target, runId: threadId },
      { action: "delete", ...target },
      { action: "model", ...target, model: "claude:sonnet", modelSettings: {} },
    ])
      expect(change.parse(value)).toEqual(value);
    for (const value of [
      { ...ask, cwd: "/work" },
      { ...ask, text: "" },
      { ...ask, text: "x".repeat(SIDE_THREAD_LIMITS.text + 1) },
      { ...ask, requestId: "request" },
      { action: "stop", ...target },
      { action: "retry", ...target },
      { action: "send", ...target },
    ])
      expect(change.safeParse(value).success).toBe(false);
  });

  it("sends a live answer with its run and nothing else of the thread", () => {
    const update = { threadId, runId: threadId, pendingBlocks: [{ id: "answer" }] };
    const result = (live: unknown[]) => ({
      epoch: "epoch",
      revision: 1,
      ids: [threadId],
      threads: [],
      live,
    });
    expect(SideThreadsReadResultSchema.parse(result([update]))).toEqual(result([update]));
    for (const value of [
      { ...update, messages: [] },
      { ...update, runId: undefined },
    ])
      expect(SideThreadsReadResultSchema.safeParse(result([value])).success).toBe(false);
  });

  it("keeps a held read below the response limit", () => {
    expect(read.safeParse({ sessionId: "chat", waitMs: SIDE_THREAD_LIMITS.waitMs }).success).toBe(
      true,
    );
    expect(read.safeParse({ sessionId: "chat", waitMs: 12_000 }).success).toBe(false);
  });
});
