import { beforeEach, expect, it, vi } from "vitest";
import type { HostCommand } from "./protocol";
import type { OptimisticTurn } from "./remoteSessionTypes";

const outbox = vi.hoisted(() => ({
  command: undefined as unknown,
  entries: {} as Record<string, { followup?: unknown }>,
  resolved: new Set<string>(),
}));
vi.mock("./remoteOutbox", () => ({
  readDurableRemoteCommand: async () => ({ command: outbox.command, revision: 1 }),
  readDurableRemoteEntry: async (_project: string, _environment: string, id: string) => ({
    entry: outbox.entries[id],
    record: { resolved: outbox.resolved.has(id) },
  }),
}));

import { unsentFate } from "./unsentFate";

const status = vi.fn();
const fate = (turn: Partial<OptimisticTurn> = {}) =>
  unsentFate({
    project: "shop",
    environmentId: "env",
    sessionId: null,
    shellId: "tab",
    turn: { commandId: "message", ...turn } as OptimisticTurn,
    status,
  });

beforeEach(() => {
  outbox.command = undefined;
  outbox.entries = {};
  outbox.resolved.clear();
  status.mockReset().mockResolvedValue(null);
});

it("finds a message that waits in the outbox, also inside the request that creates its chat", async () => {
  outbox.entries = { message: {} };
  expect(await fate()).toBe("pending");
  const create = { type: "create", commandId: "create" };
  outbox.command = { ...create, firstTurn: { commandId: "message" } } as HostCommand;
  outbox.entries = { create: {} };
  expect(await fate({ refused: true })).toBe("pending");
  outbox.command = create;
  outbox.entries = { create: { followup: { commandId: "message" } } };
  expect(await fate()).toBe("pending");
  expect(status).not.toHaveBeenCalled();
});

it("asks the Host unless it already refused the message", async () => {
  expect(await fate({ refused: true })).toBe("unused");
  expect(status).not.toHaveBeenCalled();
  expect(await fate()).toBe("unused");
  status.mockResolvedValue({ sessionId: "chat" });
  expect(await fate()).toBe("sent");
});

it("never takes a missing receipt or a failed check as proof that nothing was sent", async () => {
  outbox.resolved.add("message");
  expect(await fate()).toBe("unclear");
  status.mockRejectedValue(new Error("offline"));
  await expect(fate()).rejects.toThrow("offline");
});
