import { expect, it, vi } from "vitest";
import { BranchCommandSchema } from "../../../shared/model/host-contracts/session-branch";
import type { Block } from "../../sessions/model/session";
import { createBranchAttempt } from "./branchRequest";
import type { HostDescriptor, HostSession } from "./protocol";

const turn: Block[] = [
  { id: "ask", role: "user", text: "Add filters" },
  { id: "reply", role: "assistant", text: "Filters added." },
];
const snapshot = {
  revision: 7,
  projectId: "shop",
  authorityGeneration: 2,
  session: { id: "host-chat" },
} as unknown as HostSession;
const ready = { capabilities: ["sessions.branch.v1"] } as unknown as HostDescriptor;
const machine = { id: "machine", environmentId: "environment" };

type Command = { commandId: string };
function attemptWith(answer: (method: string, command: Command) => unknown) {
  const request = vi.fn(async (method: string, params: unknown) =>
    answer(method, params as Command),
  );
  const attempt = createBranchAttempt(turn, {
    descriptor: ready,
    snapshot,
    machine,
    request: request as never,
  });
  return { attempt, request };
}
const accepted = (command: Command) => ({
  commandId: command.commandId,
  sessionId: "branch",
  revision: 2,
});

it("asks the owning Host for a branch up to the completed reply", async () => {
  const { attempt, request } = attemptWith((_method, command) => accepted(command));
  await expect(attempt.run()).resolves.toEqual({
    machineId: "machine",
    environmentId: "environment",
    projectId: "shop",
    sessionId: "branch",
  });
  const [method, command] = request.mock.calls[0];
  expect(method).toBe("commands.dispatch");
  expect(BranchCommandSchema.parse(command)).toMatchObject({
    type: "branch",
    sessionId: "host-chat",
    blockId: "reply",
    expectedRevision: 7,
    authorityGeneration: 2,
  });
});

it("asks nothing of a Host that is not loaded or cannot branch", () => {
  const request = vi.fn();
  const create = (descriptor?: HostDescriptor, value?: HostSession, blocks = turn) =>
    createBranchAttempt(blocks, {
      descriptor,
      snapshot: value,
      machine,
      request: request as never,
    });
  expect(() => create(undefined, snapshot)).toThrow("Wait for this conversation");
  expect(() => create(ready)).toThrow("Wait for this conversation");
  expect(() =>
    create({ capabilities: ["sessions.contextual"] } as unknown as HostDescriptor, snapshot),
  ).toThrow("Update bycoda");
  expect(() => create(ready, snapshot, [turn[0]])).toThrow("Select a completed reply");
  expect(request).not.toHaveBeenCalled();
});

it("uses the recorded answer of a request whose reply was lost", async () => {
  let lost = true;
  const { attempt, request } = attemptWith((method, command) => {
    if (method === "commands.dispatch" && lost) {
      lost = false;
      throw new Error("HOST_RPC_DEADLINE: the outcome is unknown");
    }
    return accepted(command);
  });
  await expect(attempt.run()).rejects.toThrow("HOST_RPC_DEADLINE");
  expect(attempt.uncertain()).toBe(true);
  await expect(attempt.run()).resolves.toMatchObject({ sessionId: "branch" });
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "commands.dispatch",
    "commands.status",
  ]);
});

it("repeats the same request when the Host has no record of it", async () => {
  let sent = 0;
  const { attempt, request } = attemptWith((method, command) => {
    if (method === "commands.status") return null;
    if (++sent === 1) throw new Error("HOST_RPC_DEADLINE: the outcome is unknown");
    return accepted(command);
  });
  await expect(attempt.run()).rejects.toThrow();
  await attempt.run();
  expect(attempt.uncertain()).toBe(false);
  expect(request.mock.calls[2]).toEqual(request.mock.calls[0]);
});

it("stays uncertain when only the check of an earlier request fails", async () => {
  const { attempt } = attemptWith((method) => {
    throw new Error(
      method === "commands.status"
        ? "Host rejected request: not now"
        : "HOST_RPC_DEADLINE: the outcome is unknown",
    );
  });
  await expect(attempt.run()).rejects.toThrow("HOST_RPC_DEADLINE");
  await expect(attempt.run()).rejects.toThrow("Host rejected request");
  expect(attempt.uncertain()).toBe(true);
});

it("is not uncertain after a refusal", async () => {
  const { attempt } = attemptWith(() => {
    throw new Error("Host rejected request: This reply changed.");
  });
  await expect(attempt.run()).rejects.toThrow("This reply changed");
  expect(attempt.uncertain()).toBe(false);
});
