import { expect, it, vi } from "vitest";
import type { Block } from "../../sessions/model/session";
import { requestSessionContext, sharedCheckout } from "./contextPreview";
import type { HostDescriptor, HostSession } from "./protocol";

const turn: Block[] = [
  { id: "ask", role: "user", text: "Add filters" },
  { id: "reply", role: "assistant", text: "Filters added." },
  { id: "late-draft", role: "assistant", text: "Unsent", draft: true },
];
const target = { harness: "codex" as const, model: "codex:test", modelSettings: {} };
const snapshot = {
  revision: 7,
  session: {
    id: "host-chat",
    harness: "claude",
    title: "Claude · Shop search",
    cwd: "/shop",
    worktreeCwd: "/shop-filters",
    branch: "filters",
  },
} as unknown as HostSession;
const descriptor = (...capabilities: string[]) => ({ capabilities }) as unknown as HostDescriptor;

it("asks the owning Host for the context of the completed reply", async () => {
  const preview = { contextText: "Summary" };
  const request = vi.fn(async () => preview) as never;
  const result = await requestSessionContext(
    { mode: "handoff", target, turn },
    {
      descriptor: descriptor("sessions.contextual", "sessions.handoffCard.v1"),
      snapshot,
      capability: "sessions.handoffCard.v1",
      request,
    },
  );
  expect(request).toHaveBeenCalledWith("sessions.contextual.preview", {
    sessionId: "host-chat",
    sourceBlockId: "reply",
    expectedRevision: 7,
    mode: "handoff",
    ...target,
  });
  expect(result).toMatchObject({
    preview,
    source: { sessionId: "host-chat", blockId: "reply", title: "Shop search" },
    checkout: { cwd: "/shop-filters", branch: "filters" },
  });
});

it("asks nothing of a Host that is not loaded or cannot take the result", async () => {
  const request = vi.fn() as never;
  const ask = (owner: { descriptor?: HostDescriptor; snapshot?: HostSession }, blocks = turn) =>
    requestSessionContext(
      { mode: "handoff", target, turn: blocks },
      {
        descriptor: owner.descriptor,
        snapshot: owner.snapshot,
        capability: "sessions.handoffCard.v1",
        request,
      },
    );
  const ready = descriptor("sessions.contextual", "sessions.handoffCard.v1");
  await expect(ask({ descriptor: ready })).rejects.toThrow(/load/);
  await expect(ask({ descriptor: descriptor("sessions.contextual"), snapshot })).rejects.toThrow(
    /Update bycoda/,
  );
  await expect(ask({ descriptor: ready, snapshot }, turn.slice(0, 1))).rejects.toThrow(/reply/);
  expect(request).not.toHaveBeenCalled();
});

it("never shares a managed workspace", () => {
  expect(sharedCheckout({ workspaceId: "w", worktreeCwd: "/managed" })).toBeUndefined();
  expect(sharedCheckout({ worktreeCwd: "/shop-filters" })).toEqual({ cwd: "/shop-filters" });
});
