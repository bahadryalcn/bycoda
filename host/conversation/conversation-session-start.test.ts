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
    effortSetting: vi.fn(async (_provider: string, _model: string, effort: string) =>
      effort === "high" ? "reasoningEffort" : undefined,
    ),
    place: vi.fn<NonNullable<SessionStartPorts["place"]>>(),
    offered: vi.fn(async (_harness: string, model: string) => model === "claude:fast"),
    assertAccount: vi.fn<NonNullable<SessionStartPorts["assertAccount"]>>(
      async (harness, accountId) => {
        if (accountId === "default") return undefined;
        if (harness === "claude" && accountId === "claude-work") return accountId;
        throw new Error("Provider account is not available on this Host");
      },
    ),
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

it("refuses unavailable effort before creation and uses the model's setting key", async () => {
  const { ports, start } = setup();
  await expect(start({ effort: "low" })).rejects.toThrow("effort");
  expect(ports.create).not.toHaveBeenCalled();
  await start({ effort: "high", harness: "claude", model: "claude:fast" });
  expect(ports.create.mock.calls[0]![0].modelSettings).toEqual({
    reasoningEffort: "high",
    startedBy: "sender",
  });
});

it("returns the conversation even when desktop placement throws", async () => {
  const { ports, start } = setup();
  ports.place.mockRejectedValue(new Error("offline"));
  await expect(start({ folder: "  Cart  " })).resolves.toMatchObject({
    sessionId: "new",
    folder: { placed: false, folder: "Cart" },
  });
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

it("repeats a start from before a project merge as the command it was", async () => {
  const f = setup();
  await f.start({});
  f.sender.projectId = "survivor";
  await startSession(
    { requestId: "r", prompt: "Fix the cart totals" },
    { projectId: "survivor", sessionId: "sender" },
    async () => true,
    { ...f.ports, acceptedProjectId: async () => "project" },
  );
  const [first, repeated] = f.ports.create.mock.calls.map((call) => call[0]);
  // The engine compares the whole command, the project included.
  expect(repeated).toEqual(first);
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

it("validates an optional providerAccountId against the target harness and preserves defaults when omitted", async () => {
  const f = setup();
  // Cross-provider with an explicit registered account for the target harness.
  await f.start({
    requestId: "cross-acct",
    harness: "claude",
    model: "claude:fast",
    providerAccountId: "claude-work",
  });
  expect(f.ports.assertAccount).toHaveBeenCalledWith("claude", "claude-work");
  expect(f.ports.create.mock.calls[0]![0]).toMatchObject({
    harness: "claude",
    model: "claude:fast",
    providerAccountId: "claude-work",
  });

  // Explicit "default" clears the starter's inherited account on the same harness.
  await f.start({ requestId: "same-default", providerAccountId: "default" });
  expect(f.ports.assertAccount).toHaveBeenCalledWith("codex", "default");
  expect(f.ports.create.mock.calls[1]![0]).not.toHaveProperty("providerAccountId");

  // Unknown or wrong-provider account is rejected before creating a session.
  await expect(
    f.start({
      requestId: "bad-acct",
      harness: "claude",
      model: "claude:fast",
      providerAccountId: "work",
    }),
  ).rejects.toThrow("Provider account is not available on this Host");
  expect(f.ports.create).toHaveBeenCalledTimes(2);

  // Omitting providerAccountId keeps the default behavior without invoking assertAccount.
  f.ports.assertAccount.mockClear();
  await f.start({ requestId: "cross-default", harness: "claude", model: "claude:fast" });
  expect(f.ports.assertAccount).not.toHaveBeenCalled();
  expect(f.ports.create.mock.calls[2]![0]).not.toHaveProperty("providerAccountId");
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

it("refuses to start a conversation when the target account is at its usage limit", async () => {
  const f = setup();
  const checkQuota = vi.fn(async () => {
    throw new Error("codex:default is at its usage limit and resets at 2026-11-26T09:00:00.000Z.");
  });
  await expect(
    startSession(
      { requestId: "r-limit", prompt: "Fix the cart totals" },
      { projectId: "project", sessionId: "sender" },
      async () => true,
      { ...f.ports, checkQuota },
    ),
  ).rejects.toThrow(/usage limit/);
  expect(checkQuota).toHaveBeenCalledWith("codex", "codex:default", "work");
  expect(f.ports.create).not.toHaveBeenCalled();
});
