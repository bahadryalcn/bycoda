import { expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  BACKGROUND_OWNER_KEY,
  DELEGATION_PARENT_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import { startSession, type SessionStartPorts } from "./conversation-session-start";
import { sessionConversationToolCatalog } from "./conversation-tools";

function setup(runtimeMode = "auto") {
  const sender = {
    projectId: "project",
    session: {
      id: "sender",
      title: "Checkout",
      harness: "codex",
      providerAccountId: "work",
      model: "codex:default",
      modelSettings: {
        effort: "high",
        [DELEGATION_PARENT_KEY]: "parent",
        [BACKGROUND_OWNER_KEY]: "task",
      },
      runtimeMode,
    },
  } as unknown as HostSession;
  const ports = {
    session: vi.fn(async () => sender),
    reachable: vi.fn(async (_id: string) => {}),
    owned: vi.fn(async () => false),
    offered: vi.fn(async (_harness: string, model: string) => model === "claude:fast"),
    create: vi.fn<SessionStartPorts["create"]>(async () => ({ sessionId: "new" })),
    link: async (id: string) => `link:${id}`,
  };
  const principal = { projectId: "project", sessionId: "sender" };
  const start = (input: Record<string, unknown>, authorized = async () => true) =>
    startSession(
      { requestId: "r", prompt: "Fix the cart totals", ...input },
      principal,
      authorized,
      ports,
    );
  return { sender, ports, start };
}

it("offers the action to coding sessions as a write", () => {
  const tool = sessionConversationToolCatalog().find((entry) => entry.action === "sessions.start");
  expect(tool?.annotations?.readOnlyHint).toBe(false);
});

it("starts a conversation with the starter's model and access, and names the starter", async () => {
  const f = setup();
  expect(await f.start({})).toEqual({ delivery: "started", sessionId: "new", link: "link:new" });
  const [command, author] = f.ports.create.mock.calls[0]!;
  expect(command).toMatchObject({
    type: "create",
    projectId: "project",
    harness: "codex",
    providerAccountId: "work",
    model: "codex:default",
    // Nothing that would make the new conversation another work's own.
    modelSettings: { effort: "high", startedBy: "sender" },
    runtimeMode: "auto",
    firstTurn: { type: "send", text: "Fix the cart totals" },
  });
  expect(command).not.toHaveProperty("workspaceMode");
  expect(command.firstTurn.commandId).toBe(`${command.commandId}_send`);
  expect(author).toEqual({
    kind: "conversation",
    id: "sender",
    name: "Checkout",
    reason: "kickoff",
    operationId: "r",
  });
  // The same request is the same command, which the engine accepts once.
  await f.start({});
  expect(f.ports.create.mock.calls[1]![0].commandId).toBe(command.commandId);
  await f.start({ requestId: "other" });
  expect(f.ports.create.mock.calls[2]![0].commandId).not.toBe(command.commandId);
  expect(f.ports.reachable).not.toHaveBeenCalled();
});

it("starts in a reachable destination with a fresh visibility check before create", async () => {
  const f = setup();
  await expect(f.start({ projectId: "other", runtimeMode: "supervised" })).resolves.toMatchObject({
    delivery: "started",
  });
  expect(f.ports.reachable.mock.calls).toEqual([["other"], ["other"]]);
  expect(f.ports.create.mock.calls[0]![0]).toMatchObject({
    projectId: "other",
    runtimeMode: "supervised",
  });
});

it.each([0, 1])(
  "refuses start when visibility fails after %i successful checks",
  async (allowed) => {
    const f = setup();
    let reads = 0;
    f.ports.reachable.mockImplementation(async () => {
      if (reads++ >= allowed) throw new Error("Project is not reachable.");
    });
    await expect(f.start({ projectId: "other" })).rejects.toThrow("Project is not reachable.");
    expect(f.ports.create).not.toHaveBeenCalled();
  },
);

it("takes another model only when the owner enabled it, with that model's own defaults", async () => {
  const f = setup();
  await f.start({ harness: "claude", model: "claude:fast" });
  const [command] = f.ports.create.mock.calls[0]!;
  expect(command).toMatchObject({ harness: "claude", model: "claude:fast" });
  expect(command.modelSettings).toEqual({ startedBy: "sender" });
  expect(command).not.toHaveProperty("providerAccountId");
  await expect(f.start({ model: "codex:other" })).rejects.toThrow("not one the owner enabled");
  await expect(f.start({ harness: "claude" })).rejects.toThrow("Name the model");
  // The starter's own model needs no lookup.
  await f.start({ requestId: "own", harness: "codex", model: "codex:default" });
  expect(f.ports.offered).toHaveBeenCalledTimes(2);
  expect(f.ports.create).toHaveBeenCalledTimes(2);
});

it("may lower the access and never raises it", async () => {
  const f = setup("auto");
  await f.start({ runtimeMode: "supervised" });
  expect(f.ports.create.mock.calls[0]![0].runtimeMode).toBe("supervised");
  await expect(f.start({ runtimeMode: "full-access" })).rejects.toThrow("more access");
  await expect(setup("unknown").start({})).rejects.toThrow("more access");
  expect(f.ports.create).toHaveBeenCalledOnce();
});

it.each(["revoked", "project", "blank", "owned"])("starts nothing when %s", async (reason) => {
  const f = setup();
  if (reason === "project") f.sender.projectId = "other";
  if (reason === "owned") f.ports.owned.mockResolvedValue(true);
  await expect(
    f.start(reason === "blank" ? { prompt: "  " } : {}, async () => reason !== "revoked"),
  ).rejects.toThrow();
  expect(f.ports.create).not.toHaveBeenCalled();
});
