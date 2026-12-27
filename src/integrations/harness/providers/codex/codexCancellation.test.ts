import { processConstructions } from "../processConstruction.testSupport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  lines: [] as string[],
  onLine: undefined as ((line: string) => void) | undefined,
  bridge: vi.fn(async (_sessionId: string) => null),
  kill: vi.fn(async () => undefined),
  policyRead: false,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock("../../core/socialBridge", () => ({
  socialBridge: mock.bridge,
  socialCliHint: () => "",
  socialAcpServers: () => [],
}));
vi.mock("../../core/child", () =>
  processConstructions.mock({
    resolveCodexBinary: async () => ({ path: "/fake/codex" }),
    spawnChild: async () => undefined,
    killChild: mock.kill,
    unwatchChild: () => undefined,
    watchChild: (_id: string, line: (value: string) => void) => {
      mock.onLine = line;
    },
    writeChild: async (_id: string, line: string) => {
      mock.lines.push(line);
      const frame = JSON.parse(line);
      const policyInventory = frame.method === "skills/list" && mock.policyRead;
      if (frame.method === "config/read" || policyInventory) {
        mock.policyRead = frame.method === "config/read";
        const result =
          frame.method === "config/read" ? { config: { skills: { config: [] } } } : { data: [] };
        queueMicrotask(() => mock.onLine?.(JSON.stringify({ id: frame.id, result })));
      }
    },
  }),
);
vi.mock("../../../../platform/tauri/generatedImages", () => ({
  saveGeneratedImage: vi.fn(),
  deleteGeneratedImages: vi.fn(),
}));

const codex = await import("./codex");
const registry = await import("../../core/registry");
const frames = () => mock.lines.map((line) => JSON.parse(line));
function reply(method: string, value: unknown) {
  const frame = frames().findLast((frame) => frame.method === method);
  mock.onLine!(JSON.stringify({ id: frame.id, result: value }));
}
async function waitFor(method: string) {
  await vi.waitFor(() => expect(frames().some((frame) => frame.method === method)).toBe(true));
}
async function handshake(resume = false) {
  await waitFor("initialize");
  reply("initialize", {});
  const method = resume ? "thread/resume" : "thread/start";
  await waitFor(method);
  reply(method, { thread: { id: "thr_cancel_test" } });
}
function input(sessionId: string, onAccepted = vi.fn()) {
  return {
    harness: "codex" as const,
    sessionId,
    cwd: "/repo",
    model: "codex:gpt-5.4",
    runtimeMode: "supervised" as const,
    text: "Safe mocked prompt",
    onEvent: vi.fn(),
    onAccepted,
  };
}
function complete(id: string) {
  mock.onLine!(
    JSON.stringify({
      method: "turn/completed",
      params: {
        threadId: "thr_cancel_test",
        turn: { id, status: "completed" },
      },
    }),
  );
}

describe("Codex native commands and cancellation ownership", () => {
  beforeEach(() => {
    processConstructions.reset();
    mock.lines.length = 0;
    mock.onLine = undefined;
    mock.policyRead = false;
    mock.kill.mockClear();
    mock.bridge.mockReset().mockResolvedValue(null);
    codex.__codexTestReset();
    registry.resetHarnessIdlePark();
    registry.registerHarness({
      id: "codex",
      live: true,
      sendTurn: codex.sendCodexTurn,
      steerTurn: codex.steerCodexTurn,
      cancelTurn: codex.cancelCodexTurn,
      stopSession: codex.stopCodexSession,
      forgetSession: codex.forgetCodexSession,
      bindSession: codex.bindCodexSession,
      respondApproval: codex.respondCodexApproval,
    });
  });
  afterEach(async () => {
    await codex.forgetCodexSession("cancel-test");
    registry.resetHarnessIdlePark();
    codex.__codexTestReset();
  });

  it("places launch guidance in the native instruction field and leaves the user turn clean", async () => {
    const request = input("cancel-test");
    const hint = "Trusted bycoda test instructions.";
    const run = codex.sendCodexTurn({ ...request, launchInstructions: hint });
    await handshake();
    expect(
      frames().find((frame) => frame.method === "thread/start").params.developerInstructions,
    ).toBe(`${hint}\n\n`);
    await waitFor("turn/start");
    const turn = frames().find((frame) => frame.method === "turn/start");
    expect(JSON.stringify(turn.params.input)).toContain(request.text);
    expect(JSON.stringify(turn.params.input)).not.toContain(hint);
    reply("turn/start", { turn: { id: "instruction-turn" } });
    complete("instruction-turn");
    await run;
  });

  it.each([
    { text: "/goal", method: "thread/goal/get", params: {} },
    { text: "/goal status", method: "thread/goal/get", params: {} },
    { text: "/goal pause", method: "thread/goal/set", params: { status: "paused" } },
    { text: "/goal clear", method: "thread/goal/clear", params: {} },
  ])(
    "executes $text without a model turn despite runtime instructions",
    async ({ text, method, params }) => {
      const request = input("cancel-test");
      const run = codex.sendCodexTurn({
        ...request,
        text,
        runtimeInstructions: "Trusted policy and log guidance.",
      });
      await handshake();
      await waitFor(method);
      expect(frames().find((frame) => frame.method === method).params).toEqual({
        threadId: "thr_cancel_test",
        ...params,
      });
      reply(method, { goal: { objective: "Finish review", status: "active", tokensUsed: 42 } });
      await run;
      expect(frames().some((frame) => frame.method === "turn/start")).toBe(false);
      expect(request.onAccepted).toHaveBeenCalledOnce();
      expect(request.onEvent).toHaveBeenCalledWith({ type: "message.completed" });
    },
  );

  it.each([
    { text: "/goal Finish review", prompt: "Finish review", objective: "Finish review" },
    {
      text: "/goal resume",
      prompt: "Continue working toward the active goal.",
      objective: undefined,
    },
  ])(
    "executes $text and adds guidance only to the model prompt",
    async ({ text, prompt, objective }) => {
      const request = input("cancel-test");
      const run = codex.sendCodexTurn({
        ...request,
        text,
        runtimeInstructions: "Trusted policy and log guidance.",
      });
      await handshake();
      await waitFor("thread/goal/set");
      expect(frames().find((frame) => frame.method === "thread/goal/set").params).toEqual({
        threadId: "thr_cancel_test",
        status: "active",
        ...(objective ? { objective } : {}),
      });
      expect(frames().some((frame) => frame.method === "turn/start")).toBe(false);
      reply("thread/goal/set", { goal: { objective: "Finish review", status: "active" } });
      await waitFor("turn/start");
      const turn = frames().find((frame) => frame.method === "turn/start");
      expect(turn.params.input).toEqual([{ type: "text", text: prompt }]);
      expect(turn.params.additionalContext.bycoda_guidance).toEqual({
        kind: "application",
        value: "Trusted policy and log guidance.",
      });
      reply("turn/start", { turn: { id: "turn_goal" } });
      complete("turn_goal");
      await run;
      expect(request.onAccepted).toHaveBeenCalledOnce();
    },
  );

  it.each(["Inspect this change", "$review inspect this change"])(
    "keeps ordinary prompt and skill inputs with guidance: %s",
    async (text) => {
      const run = codex.sendCodexTurn({
        ...input("cancel-test"),
        text,
        runtimeInstructions: "Trusted policy and log guidance.",
      });
      await handshake();
      await waitFor("skills/list");
      reply("skills/list", {
        data: [
          {
            cwd: "/repo",
            skills: [{ name: "review", path: "/repo/.agents/skills/review/SKILL.md" }],
          },
        ],
      });
      await waitFor("turn/start");
      const turn = frames().find((frame) => frame.method === "turn/start");
      expect(turn.params.input).toEqual([
        { type: "text", text },
        ...(text.startsWith("$review")
          ? [{ type: "skill", name: "review", path: "/repo/.agents/skills/review/SKILL.md" }]
          : []),
      ]);
      expect(turn.params.additionalContext.bycoda_guidance).toEqual({
        kind: "application",
        value: "Trusted policy and log guidance.",
      });
      expect(frames().some((frame) => frame.method.startsWith("thread/goal/"))).toBe(false);
      reply("turn/start", { turn: { id: "turn_prompt" } });
      complete("turn_prompt");
      await run;
    },
  );

  it("moves an agent's sender note out of the message, and repeats it after a compaction", async () => {
    const prefix = "[bycoda: sent by an agent]\n\n";
    const send = async (id: string, text: string, current?: { prefix: string; note: string }) => {
      const started = frames().filter((frame) => frame.method === "turn/start").length;
      const run = codex.sendCodexTurn({
        ...input("cancel-test"),
        text,
        skillText: "",
        messageSources: { current, earlier: "Agents sent earlier messages." },
      });
      if (!started) await handshake();
      const turns = () => frames().filter((frame) => frame.method === "turn/start");
      await vi.waitFor(() => expect(turns()).toHaveLength(started + 1));
      reply("turn/start", { turn: { id } });
      return { params: turns().at(-1).params, run };
    };
    const first = await send("one", `${prefix}/goal Drop it`, { prefix, note: "note 1" });
    // Still not a command: only the owner can start one.
    expect(first.params.input).toEqual([{ type: "text", text: "Message:\n\n/goal Drop it" }]);
    expect(first.params.additionalContext.bycoda_message_source).toEqual({
      kind: "application",
      value: "note 1",
    });
    expect(first.params.additionalContext.bycoda_earlier_messages).toBeUndefined();
    expect(frames().some((frame) => frame.method === "thread/goal/set")).toBe(false);
    mock.onLine!(
      JSON.stringify({
        method: "item/completed",
        params: {
          threadId: "thr_cancel_test",
          turnId: "one",
          item: { type: "contextCompaction", id: "compaction" },
        },
      }),
    );
    complete("one");
    await first.run;

    // Something in front of the note keeps it in the message.
    const wrapped = `Earlier work.\n\n${prefix}Go on`;
    const second = await send("two", wrapped, { prefix, note: "note 2" });
    expect(second.params.input).toEqual([{ type: "text", text: wrapped }]);
    expect(second.params.additionalContext.bycoda_message_source).toBeUndefined();
    expect(second.params.additionalContext.bycoda_earlier_messages.value).toBe(
      "Agents sent earlier messages.",
    );
    complete("two");
    await second.run;
  });

  it("delivers the next prompt after Stop during deferred social bridge lookup", async () => {
    let finishBridge!: (value: null) => void;
    mock.bridge.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          finishBridge = resolve;
        }),
    );
    const first = registry.sendHarnessTurn(input("cancel-test"));
    const cancelled = expect(first).rejects.toThrow("Turn cancelled before it started");
    await vi.waitFor(() => expect(mock.bridge).toHaveBeenCalledOnce());
    await registry.cancelHarnessTurn("codex", "cancel-test");
    finishBridge(null);
    await cancelled;
    expect(frames()).toHaveLength(0);

    const accepted = vi.fn();
    const next = registry.sendHarnessTurn(input("cancel-test", accepted));
    await handshake();
    await waitFor("turn/start");
    reply("turn/start", { turn: { id: "turn_next" } });
    complete("turn_next");
    await next;
    expect(frames().filter((frame) => frame.method === "turn/start")).toHaveLength(1);
    expect(accepted).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "stops a pending turn/start and suppresses late acceptance; notified ID=%s",
    async (notifiedId) => {
      const accepted = vi.fn();
      const request = input("cancel-test", accepted);
      const run = registry.sendHarnessTurn(request);
      await handshake();
      await waitFor("turn/start");
      const oldOnLine = mock.onLine!;
      const startId = frames().find((frame) => frame.method === "turn/start").id;
      if (notifiedId) {
        oldOnLine(
          JSON.stringify({
            method: "turn/started",
            params: {
              threadId: "thr_cancel_test",
              turn: { id: "turn_stopped", status: "inProgress" },
            },
          }),
        );
      }
      const cancelling = registry.cancelHarnessTurn("codex", "cancel-test");
      if (notifiedId) {
        await waitFor("turn/interrupt");
        expect(frames().find((frame) => frame.method === "turn/interrupt").params).toEqual({
          threadId: "thr_cancel_test",
          turnId: "turn_stopped",
        });
        reply("turn/interrupt", {});
      }
      await cancelling;
      expect(mock.kill).toHaveBeenCalledTimes(notifiedId ? 0 : 1);
      oldOnLine(JSON.stringify({ id: startId, result: { turn: { id: "turn_stopped" } } }));
      await run;
      expect(accepted).not.toHaveBeenCalled();

      // A cancelled startup owns its transport; late frames cannot settle its replacement.
      mock.lines.length = 0;
      const nextAccepted = vi.fn();
      const next = registry.sendHarnessTurn(input("cancel-test", nextAccepted));
      // An interrupted known turn keeps its warm transport.
      if (!notifiedId) await handshake(true);
      await waitFor("turn/start");
      reply("turn/start", { turn: { id: "turn_next" } });
      await vi.waitFor(() => expect(nextAccepted).toHaveBeenCalledOnce());
      if (!notifiedId) {
        oldOnLine(
          JSON.stringify({
            method: "turn/completed",
            params: {
              threadId: "thr_cancel_test",
              turn: { id: "turn_stopped", status: "completed" },
            },
          }),
        );
        let settled = false;
        void next.then(() => {
          settled = true;
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(settled).toBe(false);
      }
      complete("turn_next");
      await next;
      expect(nextAccepted).toHaveBeenCalledOnce();
    },
  );

  it("cancels adapter startup before thread identity without consuming a later prompt", async () => {
    const accepted = vi.fn();
    const run = registry.sendHarnessTurn(input("cancel-test", accepted));
    await waitFor("initialize");
    reply("initialize", {});
    await waitFor("thread/start");
    await registry.cancelHarnessTurn("codex", "cancel-test");
    reply("thread/start", { thread: { id: "thr_cancel_test" } });
    await run;
    expect(frames().some((frame) => frame.method === "turn/start")).toBe(false);
    expect(accepted).not.toHaveBeenCalled();

    mock.lines.length = 0;
    const nextAccepted = vi.fn();
    const next = registry.sendHarnessTurn(input("cancel-test", nextAccepted));
    await handshake();
    await waitFor("turn/start");
    reply("turn/start", { turn: { id: "turn_next" } });
    complete("turn_next");
    await next;
    expect(nextAccepted).toHaveBeenCalledOnce();
  });

  it("keeps the next turn open after a Stop that lands once the turn finished", async () => {
    const first = codex.sendCodexTurn(input("cancel-test"));
    await handshake();
    await waitFor("turn/start");
    reply("turn/start", { turn: { id: "turn_first" } });
    complete("turn_first");
    await first;
    await codex.cancelCodexTurn("cancel-test");
    mock.lines.length = 0;

    let finished = false;
    const next = codex.sendCodexTurn(input("cancel-test"));
    void next.then(() => {
      finished = true;
    });
    await waitFor("turn/start");
    reply("turn/start", { turn: { id: "turn_next" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finished).toBe(false);
    complete("turn_next");
    await next;
    expect(finished).toBe(true);
  });

  it("cancels a warm adapter before its scheduled turn starts", async () => {
    const first = codex.sendCodexTurn(input("cancel-test"));
    await handshake();
    await waitFor("turn/start");
    reply("turn/start", { turn: { id: "turn_first" } });
    complete("turn_first");
    await first;
    const original = processConstructions.created.find(
      (handle) => handle.sessionId === "cancel-test",
    )!;
    mock.lines.length = 0;

    const accepted = vi.fn();
    const cancelled = codex.sendCodexTurn(input("cancel-test", accepted));
    await codex.cancelCodexTurn("cancel-test");
    await cancelled;
    expect(frames().some((frame) => frame.method === "turn/start")).toBe(false);
    expect(accepted).not.toHaveBeenCalled();
    expect(
      processConstructions.created.filter((handle) => handle.sessionId === "cancel-test"),
    ).toEqual([original]);
    expect(mock.kill).not.toHaveBeenCalled();
    const next = codex.sendCodexTurn(input("cancel-test", accepted));
    await waitFor("turn/start");
    reply("turn/start", { turn: { id: "turn_next" } });
    complete("turn_next");
    await next;
    expect(accepted).toHaveBeenCalledOnce();
    expect(
      processConstructions.operations
        .filter(
          (operation) =>
            operation.kind === "write" &&
            JSON.parse(String(operation.args[0])).method === "turn/start",
        )
        .at(-1)?.handle,
    ).toBe(original);
  });
});
