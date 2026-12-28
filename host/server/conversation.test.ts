import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { invalidateHostFilePaths } from "../workspaces/workspace";
import { createConversationRuntime } from "./conversation";
import { memberAskTaskId } from "../crews/crew-member-ask";
import { taskWords } from "../sessions/saved-words";
import { createSessionQueueRuntime } from "./session-queue";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import { DELEGATION_PARENT_KEY } from "../../src/shared/model/host-contracts/delegation";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const author = {
  kind: "conversation",
  id: "other-chat",
  name: "Other chat",
  reason: "message",
  operationId: "op",
} as const;

async function chat() {
  const context = await setup("claude");
  const member = { id: "member-1", name: "Reviewer", handle: "reviewer" };
  const crews = {
    list: vi.fn(async () => ({
      agents: [member],
      definitions: [{ id: "host:release", name: "Release Team", agents: [member] }],
    })),
    call: vi.fn(async (..._args: unknown[]) => ({ taskId: "task-1" })),
    startRun: vi.fn(
      async (
        ..._args: unknown[]
      ): Promise<{ id: string; error?: string; routingWait?: object }> => ({ id: "run-1" }),
    ),
  };
  createConversationRuntime({ engine: context.engine, crews } as never);
  const send = (text: string, extra: Record<string, unknown> = {}) => ({
    type: "send",
    commandId: "message",
    sessionId: context.id,
    text,
    ...extra,
  });
  return { ...context, crews, send };
}

describe("crews in the owner's message", () => {
  it.each([
    ["/crew:release-team Ship it", "Ship it"],
    ["Ship it with @crews:release-team", "Ship it with @crews:release-team"],
  ])("starts the saved crew for %s in its own conversation", async (text, prompt) => {
    const t = await chat();
    await t.engine.command(t.send(text), undefined, { ownerClient: true });
    await t.waitForTurnStart();
    expect(t.crews.startRun).toHaveBeenCalledExactlyOnceWith(
      t.project.id,
      "host:release",
      prompt,
      // The saved id has a colon, which `crews.start` refuses in a request id.
      expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/),
      undefined,
      undefined,
      true,
      undefined,
      undefined,
    );
    expect(t.turns[0].input.text).toContain("(run run-1)");
    t.turns[0].finish();
  });

  it("asks a member on behalf of this chat", async () => {
    const t = await chat();
    await t.engine.command(t.send("Ask @reviewer"), undefined, { ownerClient: true });
    await t.waitForTurnStart();
    expect(t.crews.call).toHaveBeenCalledExactlyOnceWith(
      "crews.member.ask",
      expect.objectContaining({
        memberId: "member-1",
        parentSessionId: t.id,
        prompt: "Ask @reviewer",
      }),
      t.project.id,
    );
    t.turns[0].finish();
  });

  it("keeps the owner's words for the crew and the member of a message", async () => {
    const t = await chat();
    await t.engine.command(
      t.send("Ask @reviewer and @crews:release-team to use /lint now"),
      undefined,
      { ownerClient: true },
    );
    await t.waitForTurnStart();
    const asked = t.crews.call.mock.calls[0]![1] as { requestId: string; prompt: string };
    const [, , prompt, runId] = t.crews.startRun.mock.calls[0]! as string[];
    expect(asked.prompt).toContain("use /lint now");
    const words = (id: string, text: string) => taskWords(t.store.db, { id, prompt: text });
    expect(await words(memberAskTaskId(t.project.id, asked.requestId), asked.prompt)).toEqual([
      asked.prompt,
    ]);
    expect(await words(`crew-${runId}`, prompt!)).toEqual([prompt]);
    t.turns[0].finish();
  });

  it("starts nothing for a bare name when the project's file list is not complete", async () => {
    const t = await chat();
    const shop = mkdtempSync(join(tmpdir(), "bycoda-crew-files-"));
    cleanups.push(() => rmSync(shop, { recursive: true, force: true }));
    mkdirSync(join(shop, "project"));
    mkdirSync(join(shop, "elsewhere"));
    const cwd = join(shop, "project");
    const ask = (id: string) =>
      t.engine.messageReferences!.crews(
        { id, text: "Ask @reviewer" },
        { id: t.id, projectId: t.project.id, cwd, isCurrent: () => true },
      );
    expect(await ask("complete")).toContain("(task task-1)");
    t.crews.call.mockClear();
    invalidateHostFilePaths(cwd);
    symlinkSync(join(shop, "elsewhere"), join(cwd, "docs"), "junction");
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    expect(await ask("linked")).toContain("could not be compared");
    expect(t.crews.call).not.toHaveBeenCalled();
  });

  it("starts once when the reply is lost and the same message arrives again", async () => {
    const t = await chat();
    const message = t.send("/crew:release-team Ship it");
    await t.engine.command(message, undefined, { ownerClient: true });
    await t.waitForTurnStart();
    await t.engine.command(message, undefined, { ownerClient: true });
    expect(t.crews.startRun).toHaveBeenCalledOnce();
    t.turns[0].finish();
  });

  it("sends the message and says why when the crew waits or cannot start", async () => {
    const t = await chat();
    t.crews.startRun
      .mockResolvedValueOnce({ id: "run-1", routingWait: {}, error: "Waiting for a model." })
      .mockRejectedValueOnce(new Error("No eligible model for Lead."));
    const text = "/crew:release-team Ship it";
    await t.engine.command(t.send(text), undefined, { ownerClient: true });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain("It has not begun yet: Waiting for a model.");
    t.turns[0].finish();
    await vi.waitFor(async () => expect((await t.store.session(t.id)).status).toBe("idle"));

    await t.engine.command(t.send(text, { commandId: "second" }), undefined, {
      ownerClient: true,
    });
    await t.waitForTurnStart(2);
    expect(t.turns[1].input.text).toContain("No eligible model for Lead.");
    t.turns[1].finish();
  });

  it.each(["/crew:release-team Ship it", "Ask @reviewer"])(
    "starts nothing for %s in Plan mode",
    async (text) => {
      const t = await chat();
      await t.engine.command(t.send(text, { intent: "plan" }), undefined, { ownerClient: true });
      await t.waitForTurnStart();
      expect(t.turns[0].input.text).toContain("do not start in Plan mode");
      expect(t.crews.startRun).not.toHaveBeenCalled();
      expect(t.crews.call).not.toHaveBeenCalled();
      t.turns[0].finish();
    },
  );

  it("starts nothing for text the owner did not write", async () => {
    const t = await chat();
    const text = "/crew:release-team Ship it with @reviewer";
    await t.engine.withMessageAuthor(author, () =>
      t.engine.command(t.send(text), undefined, { ownerClient: true }),
    );
    await t.waitForTurnStart();
    expect(t.crews.list).not.toHaveBeenCalled();
    t.turns[0].finish();
  });
});

it("does not start the crew again when a row sent by hand fails and is retried", async () => {
  const t = await chat();
  const text = "/crew:release-team Ship it";
  await t.queues.park(t.id, undefined, { id: "row", text, attachments: [] });
  vi.mocked(t.provider.send).mockRejectedValueOnce(new Error("Lost connection"));
  const queued = { id: "row", clientId: "remote:a", revision: 1 };
  const { runId } = await t.engine.command(t.send(text, { queued }), undefined, {
    ownerClient: true,
  });
  await t.engine.waitForRun(t.id, runId);
  const { blocks } = (await t.store.session(t.id)).session;
  expect(blocks.find(({ id }) => id === "message")).toMatchObject({ ownerMessageId: "row" });
  // The same send again, after the queue moved on, gets its receipt and starts nothing.
  await expect(
    t.engine.command(t.send(text, { queued: { ...queued, revision: 9 } }), undefined, {
      ownerClient: true,
    }),
  ).resolves.toMatchObject({ runId });
  expect(t.crews.startRun).toHaveBeenCalledOnce();

  await t.engine.command(t.send(text, { commandId: "retry" }), undefined, { ownerClient: true });
  await t.waitForTurnStart();
  const [first, again] = t.crews.startRun.mock.calls;
  expect(again).toEqual(first);
  t.turns[0].finish();
});

it("starts no crew when Stop comes while the crews are read", async () => {
  const t = await chat();
  let answer!: () => void;
  const library = await t.crews.list();
  t.crews.list.mockClear();
  t.crews.list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = () => resolve(library);
      }),
  );
  const { runId } = await t.engine.command(t.send("/crew:release-team Ship it"), undefined, {
    ownerClient: true,
  });
  await vi.waitFor(() => expect(t.crews.list).toHaveBeenCalledOnce());
  // Stop is accepted while the turn still waits for the crews.
  await t.engine.command({ type: "cancel", commandId: "stop", sessionId: t.id, runId });
  answer();
  await t.engine.waitForRun(t.id, runId);
  expect(t.crews.startRun).not.toHaveBeenCalled();
  expect(t.provider.send).not.toHaveBeenCalled();
});

describe("crews in a queued row", () => {
  async function drain(row: Record<string, unknown>) {
    const t = await chat();
    const runtime = await createSessionQueueRuntime(
      {
        engine: t.engine,
        sessionQueues: t.queues,
        queueSessionKnown: async () => "idle",
        touchSessionWorkspace: async () => {},
        inHost: async () => true,
        featureMeta: async (id: string) => await t.store.session(id),
      } as never,
      () => {},
    );
    cleanups.push(() => runtime.queueDrainer.close());
    const queued = { id: "row", text: "/crew:release-team Ship it", attachments: [], ...row };
    await t.queues.change(t.id, { messages: [] }, { messages: [queued], status: "active" });
    runtime.queueDrainer.start();
    runtime.queueDrainer.kick(t.id);
    await t.waitForTurnStart();
    return t;
  }

  it("starts the crew for a row the owner typed", async () => {
    const t = await drain({});
    expect(t.crews.startRun).toHaveBeenCalledOnce();
    expect(t.crews.startRun.mock.calls[0]![1]).toBe("host:release");
    t.turns[0].finish();
  });
});

describe("a queued message while delegated subagents run", () => {
  async function waitingBehindChild(steered = false) {
    const t = await setup("claude");
    const child = await t.engine.command({
      type: "create",
      commandId: "create-child",
      workspaceMode: "current",
      projectId: (await t.store.session(t.id)).projectId,
      harness: "claude",
      model: "claude:test",
      runtimeMode: "supervised",
    });
    const value = await t.store.session(child.sessionId);
    await t.store.save(
      {
        ...value,
        revision: value.revision + 1,
        session: {
          ...value.session,
          modelSettings: {
            ...value.session.modelSettings,
            [DELEGATION_PARENT_KEY]: JSON.stringify({
              kind: "subagent",
              parentSessionId: t.id,
              runId: "run",
              model: "claude:test",
              startedAt: 1,
            }),
          },
        },
      },
      { type: "test" },
    );
    const runtime = await createSessionQueueRuntime(
      {
        engine: t.engine,
        sessionQueues: t.queues,
        queueSessionKnown: async (id: string) => await t.store.sessionStatus(id),
        touchSessionWorkspace: async () => {},
        inHost: async () => true,
        featureMeta: async (id: string) => await t.store.session(id),
        tasks: { list: async () => [] },
        epics: { list: async () => [] },
        stewards: { list: async () => [] },
        automations: { list: async () => [], runs: async () => [] },
      } as never,
      () => {},
    );
    cleanups.push(() => runtime.queueDrainer.close());
    await runtime.queueDrainer.start();
    await t.engine.command({
      type: "send",
      commandId: "child-work",
      sessionId: child.sessionId,
      text: "work",
    });
    await t.waitForTurnStart();
    const row = { id: "row", text: "after the subagents", attachments: [] };
    if (steered) {
      await t.queues.park(t.id, "ended-run", row);
      await t.queues.clearRun(t.id, "ended-run");
    } else await t.queues.change(t.id, { messages: [] }, { messages: [row], status: "active" });
    await runtime.queueDrainer.idle();
    return t;
  }

  it("waits for the last one to end and is then sent", async () => {
    const t = await waitingBehindChild();
    expect(t.turns).toHaveLength(1);
    expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual(["row"]);
    t.turns[0].finish();
    await t.waitForTurnStart(2);
    expect(t.turns[1].input.text).toContain("after the subagents");
    t.turns[1].finish();
  });

  it("does not hold a steer its turn could not take", async () => {
    const t = await waitingBehindChild(true);
    await t.waitForTurnStart(2);
    expect(t.turns[1].input.text).toContain("after the subagents");
    t.turns[1].finish();
    t.turns[0].finish();
  });
});

describe("saved servers in the owner's message", () => {
  it.each([
    [async () => ({ id: "build", kind: "ssh", sshEndpoint: { host: "private" } }), "Saved server"],
    [async () => ({ id: "build", kind: "host" }), "do not exist"],
    [() => Promise.reject(new Error("Server no longer exists")), "do not exist"],
    [() => Promise.reject(new Error("Desktop relay is offline.")), "could not be checked"],
  ])("checks the id with the desktop and keeps its record out (%#)", async (answer, expected) => {
    const context = await setup("claude");
    const call = vi.fn(answer as (...args: unknown[]) => Promise<unknown>);
    createConversationRuntime({
      engine: context.engine,
      crews: {},
      conversationDesktop: { call },
    } as never);
    const text = await context.engine.messageReferences!.servers(
      "On @srv:build",
      { id: context.id, cwd: "/shop" },
      new AbortController().signal,
    );
    expect(text).toContain(expected);
    expect(text).not.toContain("private");
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "servers.get",
      { id: "build" },
      "/shop",
      {
        kind: "session",
        sessionId: context.id,
        projectId: context.project.id,
        provider: "claude",
      },
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
  });
});

describe("work items in the owner's message", () => {
  it("reads selected mail once as the current session and treats the body as data", async () => {
    const context = await setup("claude");
    const call = vi.fn(async () => [
      { title: "Subject", body: "Hello @file:test <tag> $skill", secret: "private" },
    ]);
    createConversationRuntime({
      engine: context.engine,
      crews: {},
      conversationDesktop: { call },
      workspace: { gh: {} },
    } as never);
    const chat = {
      id: context.id,
      cwd: "/shop",
      projectId: context.project.id,
      harness: "claude" as const,
    };
    const ref = "01234567-abcd-4321-abcd-012345678901_42_" + "a".repeat(32);
    const lookup = context.engine.messageReferences!;
    const signal = new AbortController().signal;
    expect(await lookup.workItems("> @mail:" + ref + "\n`@email:" + ref + "`", chat, signal)).toBe(
      "",
    );
    expect(call).not.toHaveBeenCalled();
    const text = await lookup.workItems(
      "Summarize @mail:" + ref + " and @email:" + ref + ".",
      chat,
      signal,
    );
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "mailMentions.read",
      { refs: [ref] },
      chat.cwd,
      expect.objectContaining({ sessionId: chat.id, provider: "claude" }),
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
    expect(text).toContain("Hello");
    expect(text).not.toMatch(/private|@file|<tag>|\$skill/);
  });

  async function read(answer: (...args: unknown[]) => Promise<unknown>, projectId?: string) {
    const context = await setup("claude");
    const call = vi.fn(answer);
    const run = vi.fn();
    createConversationRuntime({
      engine: context.engine,
      crews: {},
      conversationDesktop: { call },
      workspace: { gh: { run } },
    } as never);
    const chat = {
      id: context.id,
      cwd: "/shop/worktree",
      harness: "claude" as const,
      projectId: projectId ?? context.project.id,
    };
    const text = await context.engine.messageReferences!.workItems(
      projectId ? "Fix @jira:SHOP-12 and @gh:acme/shop#7" : "Fix @jira:SHOP-12",
      chat,
      new AbortController().signal,
    );
    return { context, call, run, text };
  }

  it("asks the app as this chat and keeps other fields out", async () => {
    const { context, call, text } = await read(async () => [
      { kind: "issue", body: "Description", token: "private" },
    ]);
    expect(text).toContain("Description");
    expect(text).not.toContain("private");
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "workItems.read",
      { cwd: context.project.cwd, items: [{ provider: "jira", ref: "SHOP-12" }] },
      "/shop/worktree",
      {
        kind: "session",
        sessionId: context.id,
        projectId: context.project.id,
        provider: "claude",
      },
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
  });

  it("reads no code host for a chat without a project", async () => {
    const { call, run, text } = await read(
      async () => [{ kind: "issue", body: "Description" }],
      PROJECTLESS_PROJECT_ID,
    );
    expect(text).toContain("Description");
    expect(text).toContain("are missing");
    expect(call.mock.calls[0]![1]).toEqual({
      cwd: null,
      items: [{ provider: "jira", ref: "SHOP-12" }],
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("still gives the name when no app is connected", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { text } = await read(() => Promise.reject(new Error("Desktop relay is offline.")));
    expect(text).toContain("are missing");
    expect(text).toContain("@jira:SHOP-12");
    vi.restoreAllMocks();
  });
});

it("takes a server check out of the relay when the message is stopped", async () => {
  const context = await setup("claude");
  let relay: AbortSignal | undefined;
  const call = vi.fn((...args: unknown[]) => {
    relay = args[6] as AbortSignal;
    return new Promise(() => {});
  });
  createConversationRuntime({
    engine: context.engine,
    crews: {},
    conversationDesktop: { call },
  } as never);
  const stop = new AbortController();
  const check = context.engine.messageReferences!.servers(
    "On @srv:build",
    { id: context.id, cwd: "/shop" },
    stop.signal,
  );
  await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
  expect(relay?.aborted).toBe(false);
  stop.abort();
  expect(relay?.aborted).toBe(true);
  await check;
});

it("takes a server check out of the relay at its time limit and after an answer", async () => {
  const context = await setup("claude");
  const signals: AbortSignal[] = [];
  let answer: () => Promise<unknown> = () => new Promise(() => {});
  let reached!: () => void;
  const asked = new Promise<void>((resolve) => (reached = resolve));
  const call = vi.fn((...args: unknown[]) => {
    signals.push(args[6] as AbortSignal);
    reached();
    return answer();
  });
  createConversationRuntime({
    engine: context.engine,
    crews: {},
    conversationDesktop: { call },
  } as never);
  const check = () =>
    context.engine.messageReferences!.servers(
      "On @srv:build",
      { id: context.id, cwd: "/shop" },
      new AbortController().signal,
    );
  // The desktop is a mock, so only the check's own time limit runs on fake time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const unanswered = check();
    await asked;
    await vi.advanceTimersByTimeAsync(1_499);
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await unanswered).toContain("could not be checked");
  } finally {
    vi.useRealTimers();
  }
  expect(signals[0]!.aborted).toBe(true);
  answer = async () => ({ kind: "ssh" });
  expect(await check()).toContain("Saved server");
  expect(signals[1]!.aborted).toBe(true);
});
