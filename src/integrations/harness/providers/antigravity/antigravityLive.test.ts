import { processConstructions } from "../processConstruction.testSupport";
import { requestedApproval } from "../approvalOccurrence.testSupport";
import {
  exerciseOverlappingApproval,
  exerciseApprovalActualWriteLifetime,
} from "../approvalOverlap.testSupport";
import {
  nativeOutputFrame,
  captureNativeOutputEvent,
  getNativeOutputEventOrigin,
} from "../../core/nativeOutputDelivery.testSupport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent, SendTurnInput } from "../../core/types";
import { modelsFor, resetHarnessModelOverlays } from "../../../../features/sessions/model/models";
import { configureAntigravitySkills } from "./antigravitySkills";

const mock = vi.hoisted(() => {
  const listeners = new Map<string, (line: string) => void>();
  const exits = new Map<string, (code: number | null) => void>();
  return {
    listeners,
    exits,
    sent: [] as {
      thread: string;
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
    }[],
    spawn: vi.fn(async () => undefined),
    // killChild unwatches in the real bridge; mirror that so a killed
    // generation can never deliver output again.
    kill: vi.fn(async (id: string) => {
      listeners.delete(id);
      exits.delete(id);
    }),
    fail: new Set<string>(),
    silent: new Set<string>(),
    autoPrompt: false,
    promptStop: "end_turn",
    blockWrites: false,
    heldApprovalWrite: null as (() => Promise<void>) | null,
    resolveGates: null as Array<() => void> | null,
    setupConfigOptions: null as unknown[] | null,
    setConfigResult: null as unknown,
    binaryArgs: null as string[] | null,
  };
});
vi.mock("../../../../platform/tauri/fs", () => ({ homeDir: async () => "/home/test" }));

beforeEach(() => processConstructions.reset());
vi.mock("../../core/child", () =>
  processConstructions.mock({
    resolveAntigravityBinary: async () => {
      if (mock.resolveGates) {
        await new Promise<void>((resolve) => mock.resolveGates.push(resolve));
      }
      return mock.binaryArgs
        ? { path: "/fake/agy", args: mock.binaryArgs }
        : { path: "/fake/agy_acp_server.par", args: ["--uid="] };
    },
    spawnChild: mock.spawn,
    killChild: mock.kill,
    unwatchChild: (id: string) => {
      mock.listeners.delete(id);
      mock.exits.delete(id);
    },
    watchChild: (
      id: string,
      line: (line: string) => void,
      exit?: (code: number | null) => void,
    ) => {
      mock.listeners.set(id, line);
      if (exit) mock.exits.set(id, exit);
    },
    writeChild: async (thread: string, line: string) => {
      const message = JSON.parse(line);
      mock.sent.push({ thread, ...message });
      if (message.id === 993 && message.result && mock.heldApprovalWrite)
        await mock.heldApprovalWrite();
      if (mock.blockWrites) return new Promise<void>(() => undefined);
      if (!message.method || message.id == null) return;
      if (mock.silent.has(message.method)) return;
      if (message.method === "session/prompt" && !mock.autoPrompt) return;
      queueMicrotask(() => {
        const method = message.method;
        if (mock.fail.has(method)) {
          mock.listeners.get(thread)?.(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: {
                code: -32601,
                message: method === "session/new" ? "Authentication required" : "unsupported",
              },
            }),
          );
          return;
        }
        if (method === "session/load") {
          mock.listeners.get(thread)?.(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                update: { sessionUpdate: "agent_message_chunk", content: { text: "OLD HISTORY" } },
              },
            }),
          );
        }
        const setup = {
          sessionId: "provider-session",
          configOptions: mock.setupConfigOptions ?? [
            {
              id: "model",
              category: "model",
              currentValue: "m1",
              options: [
                { value: "m1", name: "Model One" },
                { value: "m2", name: "Model Two" },
              ],
            },
            {
              id: "thinking",
              category: "thought_level",
              currentValue: "low",
              options: [
                { value: "low", name: "Low" },
                { value: "high", name: "High" },
              ],
            },
          ],
        };
        const result = ["session/new", "session/load", "session/resume"].includes(method)
          ? setup
          : method === "session/prompt"
            ? { stopReason: mock.promptStop }
            : method === "session/set_config_option" && mock.setConfigResult != null
              ? mock.setConfigResult
              : {};
        mock.listeners.get(thread)?.(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      });
    },
  }),
);

const { setAntigravityUsageReader } = await import("./antigravityUsage");
const agy = await import("./antigravity");
const { refreshAntigravityCatalog } = await import("./antigravityCatalog");

const providers = [
  {
    id: "antigravity",
    send: agy.sendAntigravityTurn,
    cancel: agy.cancelAntigravityTurn,
    stop: agy.stopAntigravitySession,
    forget: agy.forgetAntigravitySession,
    bind: agy.bindAntigravitySession,
    respond: agy.respondAntigravityApproval,
    refresh: refreshAntigravityCatalog,
    path: "/fake/agy_acp_server.par",
    args: ["--uid="] as string[],
    plan: "default",
    auth: "agy` once",
  },
] as const;

// Each spawned generation registers under a scoped child key `thread#n`.
const childKeys = () => [...mock.listeners.keys()].filter((key) => key.startsWith("thread#"));
const liveKey = () => childKeys().at(-1)!;
const childListener = () => mock.listeners.get(liveKey())!;
const genKey = expect.stringMatching(/^thread#\d+$/);

function permission(kind = "execute", id = 100, listener = childListener()) {
  listener(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "session/request_permission",
      params: {
        toolCall: { toolCallId: "tool-1", title: "Do work", kind },
        options: [
          { optionId: "yes", kind: "allow_once" },
          { optionId: "no", kind: "reject_once" },
        ],
      },
    }),
  );
}
function finishPrompt() {
  const prompt = mock.sent.findLast((message) => message.method === "session/prompt")!;
  childListener()(
    JSON.stringify({ jsonrpc: "2.0", id: prompt.id, result: { stopReason: mock.promptStop } }),
  );
}
const response = (id = 100) =>
  mock.sent.findLast((message) => message.id === id && message.result)?.result;
const waitPrompt = () =>
  vi.waitFor(() => expect(mock.sent.some((m) => m.method === "session/prompt")).toBe(true));
const flush = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};

describe.each(providers)("$id offline ACP transport", (provider) => {
  let events: HarnessEvent[];
  let input: SendTurnInput;
  beforeEach(() => {
    mock.sent.length = 0;
    mock.fail.clear();
    mock.silent.clear();
    mock.autoPrompt = false;
    mock.promptStop = "end_turn";
    mock.blockWrites = false;
    mock.heldApprovalWrite = null;
    mock.resolveGates = null;
    mock.setupConfigOptions = null;
    mock.setConfigResult = null;
    mock.binaryArgs = null;
    mock.spawn.mockClear();
    mock.kill.mockClear();
    events = [];
    input = {
      sessionId: "thread",
      cwd: "/repo",
      model: `${provider.id}:m1`,
      text: "hi",
      runtimeMode: "supervised",
      onEvent: (event) => {
        captureNativeOutputEvent("thread", event);
        events.push(event);
      },
    };
  });
  afterEach(async () => {
    setAntigravityUsageReader();
    await provider.forget("thread");
    resetHarnessModelOverlays();
  });

  it.each(["context", "direct", "cancelled"])("uses one usage source for %s", async (mode) => {
    const reader = vi.fn(async () => ({
      inputTokens: 120,
      cacheReadTokens: 200,
      outputTokens: 15,
    }));
    setAntigravityUsageReader(reader);
    const pending = provider.send({ ...input, providerAccountId: "work" });
    await waitPrompt();
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "provider-session",
          update: { sessionUpdate: "usage_update", used: 175, window: 100000 },
        },
      }),
    );
    const prompt = mock.sent.findLast((m) => m.method === "session/prompt")!;
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        id: prompt.id,
        result: {
          stopReason: mode === "cancelled" ? "cancelled" : "end_turn",
          ...(mode === "direct"
            ? { usage: { input_tokens: 12, cache_read_tokens: 20, output_tokens: 5 } }
            : {}),
        },
      }),
    );
    await pending;
    expect(reader).toHaveBeenCalledTimes(mode === "context" ? 1 : 0);
    if (mode === "context")
      expect(reader).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: "work", id: "provider-session", prompts: 1 }),
      );
    expect(events.filter((e) => e.type === "turn.metrics")).toEqual(
      mode === "cancelled"
        ? []
        : [
            mode === "direct"
              ? expect.objectContaining({ inputTokens: 12, cacheReadTokens: 20, outputTokens: 5 })
              : { type: "turn.metrics", inputTokens: 120, cacheReadTokens: 200, outputTokens: 15 },
          ],
    );
  });

  it("retains reported counters when the prompt ends with a partial usage update", async () => {
    const reader = vi.fn(async () => ({
      inputTokens: 120,
      cacheReadTokens: 200,
      outputTokens: 15,
    }));
    setAntigravityUsageReader(reader);
    const pending = provider.send(input);
    await waitPrompt();
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "provider-session",
          update: {
            sessionUpdate: "usage_update",
            usage: { inputTokens: 165, cachedReadTokens: 100, outputTokens: 10, totalTokens: 175 },
          },
        },
      }),
    );
    const prompt = mock.sent.findLast((m) => m.method === "session/prompt")!;
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        id: prompt.id,
        result: { stopReason: "end_turn", usage: { outputTokens: 12 } },
      }),
    );
    await pending;
    expect(reader).not.toHaveBeenCalled();
    expect(events.filter((e) => e.type === "turn.metrics")).toEqual([
      expect.objectContaining({ inputTokens: 65, cacheReadTokens: 100, outputTokens: 10 }),
      expect.objectContaining({ outputTokens: 12 }),
    ]);
  });

  it("prefers a direct snapshot received while local counters are pending", async () => {
    let finish!: () => void;
    const reader = vi.fn(
      () =>
        new Promise<{ inputTokens: number; outputTokens: number; cacheReadTokens: number }>(
          (resolve) => {
            finish = () => resolve({ inputTokens: 120, outputTokens: 15, cacheReadTokens: 200 });
          },
        ),
    );
    setAntigravityUsageReader(reader);
    const pending = provider.send(input);
    await waitPrompt();
    finishPrompt();
    await vi.waitFor(() => expect(reader).toHaveBeenCalledOnce());
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "provider-session",
          update: {
            sessionUpdate: "usage_update",
            usage: { inputTokens: 165, cachedReadTokens: 100, outputTokens: 10, totalTokens: 175 },
          },
        },
      }),
    );
    finish();
    await pending;
    expect(events.filter((e) => e.type === "turn.metrics")).toEqual([
      expect.objectContaining({ inputTokens: 65, cacheReadTokens: 100, outputTokens: 10 }),
    ]);
  });

  describe("steering a running turn", () => {
    const steer = (text = "also do b") =>
      agy.steerAntigravityTurn({ sessionId: "thread", cwd: "/repo", model: input.model, text });
    const prompts = () => mock.sent.filter((message) => message.method === "session/prompt");
    const reply = (id: number | undefined, stopReason = "end_turn") =>
      childListener()(JSON.stringify({ jsonrpc: "2.0", id, result: { stopReason } }));
    const completed = () => events.filter((event) => event.type === "message.completed");

    it("keeps the turn open until the last joined prompt answers", async () => {
      const turn = provider.send(input);
      await waitPrompt();
      expect(agy.antigravitySteerReady("thread")).toBe(true);
      await steer();
      const [first, second] = prompts();
      expect(second?.params).toMatchObject({ sessionId: "provider-session" });
      // The server answers the first prompt at once while the agent keeps working.
      reply(first.id);
      await flush();
      expect(completed()).toHaveLength(0);
      expect(agy.antigravitySteerReady("thread")).toBe(true);
      await steer("and c");
      reply(second.id);
      await flush();
      expect(completed()).toHaveLength(0);
      reply(prompts()[2].id);
      await turn;
      expect(completed()).toHaveLength(1);
      expect(agy.antigravitySteerReady("thread")).toBe(false);
    });

    it("surfaces the last prompt's stop reason", async () => {
      const turn = provider.send(input);
      await waitPrompt();
      await steer();
      const [first, second] = prompts();
      reply(first.id);
      reply(second.id, "max_tokens");
      await turn;
      expect(completed()).toHaveLength(0);
      expect(events).toContainEqual(expect.objectContaining({ type: "session.error" }));
    });

    it("is not ready without a running prompt", async () => {
      expect(agy.antigravitySteerReady("thread")).toBe(false);
      await expect(steer()).rejects.toThrow("waiting for the current turn");
      const turn = provider.send(input);
      await waitPrompt();
      finishPrompt();
      await turn;
      expect(agy.antigravitySteerReady("thread")).toBe(false);
      await expect(steer()).rejects.toThrow("waiting for the current turn");
    });

    it("cancel settles the turn and its outstanding steers", async () => {
      const turn = provider.send(input);
      await waitPrompt();
      await steer();
      await provider.cancel("thread");
      await turn;
      expect(completed()).toHaveLength(0);
      expect(agy.antigravitySteerReady("thread")).toBe(false);
    });
  });

  it.each([false, true])(
    "retains Antigravity actual approval writes after timeout (cancel first: %s)",
    async (cancelBeforeTimeout) => {
      const turn = provider.send(input);
      const outcome = turn.catch(() => undefined);
      await waitPrompt();
      const permissionListener = childListener();
      let frame = 0;
      await exerciseApprovalActualWriteLifetime({
        events,
        requestId: 993,
        cancelBeforeTimeout,
        closesOnUncancelledTimeout: true,
        ask: () =>
          nativeOutputFrame("thread", `actual-write-${++frame}`, () =>
            permission("execute", 993, permissionListener),
          ),
        approve: (nonce) => provider.respond("thread", 993, "allow", nonce),
        cancel: () => provider.cancel("thread"),
        holdWrites: (gate) => {
          mock.heldApprovalWrite = gate;
        },
        replies: () =>
          mock.sent
            .filter((message) => message.id === 993 && message.result)
            .map((message) => message.result),
      });
      await outcome;
    },
  );

  it.each([false, true])(
    "fails closed on an overlapping Antigravity permission (allow already queued: %s)",
    async (allowBeforeDuplicate) => {
      const turn = provider.send(input);
      await waitPrompt();
      const permissionListener = childListener();
      let frame = 0;
      await exerciseOverlappingApproval({
        events,
        requestId: 992,
        allowBeforeDuplicate,
        ask: () =>
          nativeOutputFrame("thread", `overlap-${++frame}`, () =>
            permission("execute", 992, permissionListener),
          ),
        approve: (nonce, decision) => provider.respond("thread", 992, decision, nonce),
        replies: () =>
          mock.sent
            .filter((message) => message.id === 992 && message.result)
            .map((message) => message.result),
        deniedResult: { outcome: { outcome: "selected", optionId: "no" } },
        // Ordinary subsequent activity retires the legitimate original-lineage watchdog.
        afterResponses: () =>
          permissionListener(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "Continuing" },
                },
              },
            }),
          ),
      });
      finishPrompt();
      await turn;
    },
  );

  it("never applies an earlier permission occurrence when the server reuses its RPC ID", async () => {
    const turn = provider.send(input);
    await waitPrompt();
    let previous: Extract<HarnessEvent, { type: "approval.requested" }> | undefined;
    for (let occurrence = 0; occurrence < 2; occurrence++) {
      permission("execute", 917);
      await vi.waitFor(() =>
        expect(
          events.filter((event) => event.type === "approval.requested" && event.requestId === 917),
        ).toHaveLength(occurrence + 1),
      );
      const asked = requestedApproval(events, 917);
      provider.respond("thread", 917, "allow");
      if (previous) {
        expect(asked.occurrenceId).not.toBe(previous.occurrenceId);
        provider.respond("thread", 917, "allow", previous.occurrenceId);
      }
      await flush();
      expect(mock.sent.filter((message) => message.id === 917 && message.result)).toHaveLength(
        occurrence,
      );
      provider.respond("thread", 917, "deny", asked.occurrenceId);
      await vi.waitFor(() =>
        expect(mock.sent.filter((message) => message.id === 917 && message.result)).toHaveLength(
          occurrence + 1,
        ),
      );
      expect(events).toContainEqual({
        type: "approval.resolved",
        requestId: 917,
        occurrenceId: asked.occurrenceId,
        decision: "deny",
      });
      provider.respond("thread", 917, "allow", asked.occurrenceId);
      await flush();
      expect(mock.sent.filter((message) => message.id === 917 && message.result)).toHaveLength(
        occurrence + 1,
      );
      previous = asked;
    }
    finishPrompt();
    await turn;
  });

  it("keeps a generated route bound to its explicit logical hint through deferred approval", async () => {
    const turn = provider.send({ ...input, nativeOutputSessionId: "thread" });
    await waitPrompt();
    expect(mock.spawn.mock.calls.at(-1)?.[9]).toBe("thread");
    const inspect = nativeOutputFrame(
      liveKey(),
      "permission",
      () => permission("execute", 913),
      "thread",
    );
    const asked = events.find((e) => e.type === "approval.requested")!;
    const origin = getNativeOutputEventOrigin(asked);
    expect(origin).not.toBeNull();
    expect(inspect().pendingCausalWork).toBeGreaterThan(0);
    provider.respond("thread", 913, "allow", requestedApproval(events, 913).occurrenceId);
    await flush();
    const resolved = events.find((e) => e.type === "approval.resolved")!;
    expect(getNativeOutputEventOrigin(resolved)).toBe(origin);
    finishPrompt();
    await turn;
    await flush();
    expect(inspect().pendingCausalWork).toBe(0);
  });

  it("spawns the exact endpoint, sends settings/images and routes real approvals", async () => {
    const turn = provider.send({
      ...input,
      modelSettings: { effort: "high" },
      attachments: [
        { id: "img", name: "img.png", kind: "image", mimeType: "image/png", size: 4, data: "aGV5" },
      ],
    });
    await waitPrompt();
    expect(mock.spawn).toHaveBeenCalledWith(
      genKey,
      provider.path,
      provider.args,
      provider.id === "antigravity" ? "/fake/" : "/repo",
      undefined,
      provider.id,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    expect(mock.sent.find((m) => m.method === "initialize")?.params).toMatchObject({
      protocolVersion: 1,
    });
    expect(mock.sent.find((m) => m.method === "session/set_config_option")?.params).toMatchObject({
      configId: "thinking",
      value: "high",
    });
    expect(mock.sent.find((m) => m.method === "session/prompt")?.params?.prompt).toMatchObject([
      {
        type: "text",
        text: "hi\n\nAttachments: [Image\u00a01\u00a0·\u00a04\u00a0B] = img.png (1st attached image)",
      },
      { type: "image", data: "aGV5" },
    ]);
    expect(mock.sent.find((m) => m.method === "session/new")?.params?.cwd).toBe("/repo");
    permission();
    await vi.waitFor(() => expect(events.some((e) => e.type === "approval.requested")).toBe(true));
    expect(response()).toBeUndefined();
    provider.respond("thread", 100, "allow", requestedApproval(events, 100).occurrenceId);
    await vi.waitFor(() =>
      expect(response()).toEqual({ outcome: { outcome: "selected", optionId: "yes" } }),
    );
    finishPrompt();
    await turn;
    expect(events).toContainEqual({
      type: "session.providerBound",
      providerSessionId: "provider-session",
    });
    expect(events).toContainEqual({ type: "message.completed" });
  });

  it("denies edits in plan intent even with full access selected", async () => {
    const turn = provider.send({ ...input, runtimeMode: "full-access", intent: "plan" });
    await waitPrompt();
    expect(mock.sent.find((m) => m.method === "session/set_mode")?.params?.modeId).toBe(
      provider.plan,
    );
    permission("edit");
    await vi.waitFor(() =>
      expect(response()).toEqual({ outcome: { outcome: "selected", optionId: "no" } }),
    );
    expect(events.some((e) => e.type === "approval.requested")).toBe(false);
    finishPrompt();
    await turn;
  });

  it("recycles ACP when the account changes and launches under the selected profile", async () => {
    mock.binaryArgs = ["acp"];
    mock.autoPrompt = true;
    await provider.send({ ...input, providerAccountId: "personal" });
    await provider.send({ ...input, providerAccountId: "work" });
    expect(mock.spawn.mock.calls.map((call) => (call as unknown[])[4])).toEqual([
      { provider: "antigravity", id: "personal" },
      { provider: "antigravity", id: "work" },
    ]);
  });

  it("gives `agy acp` full access as a launch flag and relaunches when it changes", async () => {
    mock.binaryArgs = ["acp"];
    mock.autoPrompt = true;
    const spawnArgs = () => mock.spawn.mock.calls.map((call) => (call as unknown[])[2]);
    await provider.send({ ...input, runtimeMode: "full-access" });
    expect(spawnArgs()).toEqual([["acp", "--dangerously-skip-permissions"]]);
    await provider.send({ ...input, runtimeMode: "full-access" });
    expect(spawnArgs()).toHaveLength(1);
    await provider.send(input);
    expect(spawnArgs().at(-1)).toEqual(["acp"]);
    // A plan turn keeps asking, so the client can refuse its edits.
    await provider.send({ ...input, runtimeMode: "full-access", intent: "plan" });
    expect(spawnArgs()).toHaveLength(2);
  });

  it("starts agy without the disabled skills and relaunches when a switch changes", async () => {
    mock.binaryArgs = ["acp"];
    mock.autoPrompt = true;
    configureAntigravitySkills(async ({ skillPolicy }) =>
      skillPolicy?.disabledNames.length
        ? `/views/${skillPolicy.disabledNames.join("-")}`
        : undefined,
    );
    const off = (...disabledNames: string[]) => ({
      ...input,
      skillPolicy: { disabledNames, disabledPaths: [] },
    });
    const spawnArgs = () => mock.spawn.mock.calls.map((call) => (call as unknown[])[2]);
    await provider.send(off("review"));
    await provider.send(off("review"));
    expect(spawnArgs()).toEqual([["acp", "--add-dir", "/views/review"]]);
    await provider.send(off());
    expect(spawnArgs().slice(1)).toEqual([["acp"]]);
    configureAntigravitySkills(async () => Promise.reject(new Error("disk is full")));
    await expect(provider.send(off("review"))).rejects.toThrow("disk is full");
    expect(spawnArgs()).toHaveLength(2);
    configureAntigravitySkills(undefined);
  });

  it("launches `agy acp` with the session's auto-compact window and relaunches when it changes", async () => {
    mock.binaryArgs = ["acp"];
    mock.autoPrompt = true;
    const windows = () => mock.spawn.mock.calls.map((call) => (call as unknown[])[12]);
    await provider.send({ ...input, modelSettings: { autoCompactWindow: "300000" } });
    expect(windows()).toEqual([300_000]);
    // The setting is a launch value, never an ACP config option.
    expect(
      mock.sent.some(
        (m) =>
          m.method === "session/set_config_option" &&
          (m.params as { configId?: string })?.configId === "autoCompactWindow",
      ),
    ).toBe(false);
    await provider.send({ ...input, modelSettings: { autoCompactWindow: "300000" } });
    expect(windows()).toHaveLength(1);
    await provider.send({ ...input, modelSettings: { autoCompactWindow: "default" } });
    expect(windows()).toEqual([300_000, undefined]);
  });

  it("rejects permission requests outside an active prompt", async () => {
    mock.autoPrompt = true;
    await provider.send({ ...input, runtimeMode: "full-access" });
    permission("execute", 101);
    await vi.waitFor(() => expect(response(101)).toEqual({ outcome: { outcome: "cancelled" } }));
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);
    expect(events.some((event) => event.type === "tool.updated")).toBe(false);
  });

  it("cancels a pending approval and suppresses late text", async () => {
    const turn = provider.send(input);
    await waitPrompt();
    permission();
    await vi.waitFor(() => expect(events.some((e) => e.type === "approval.requested")).toBe(true));
    await provider.cancel("thread");
    await turn;
    await vi.waitFor(() => expect(response()).toEqual({ outcome: { outcome: "cancelled" } }));
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "late" } } },
      }),
    );
    expect(events.some((e) => e.type === "message.delta")).toBe(false);
    expect(mock.sent.some((m) => m.method === "session/cancel")).toBe(true);
  });

  it("fails closed when the provider rejects mode selection", async () => {
    mock.fail.add("session/set_mode");
    await expect(provider.send(input)).rejects.toThrow("unsupported");
    expect(mock.sent.some((m) => m.method === "session/prompt")).toBe(false);
    expect(mock.kill).toHaveBeenCalledWith(genKey);
  });

  it.each(["resume", "load", "new"])(
    "uses the %s branch of session recovery without replay",
    async (branch) => {
      provider.bind("thread", "saved-session", "/repo");
      if (branch !== "resume") mock.fail.add("session/resume");
      if (branch === "new") mock.fail.add("session/load");
      mock.autoPrompt = true;
      await provider.send(input);
      const methods = mock.sent.map((m) => m.method);
      expect(methods).toContain("session/resume");
      expect(methods.includes("session/load")).toBe(branch !== "resume");
      expect(methods.includes("session/new")).toBe(branch === "new");
      expect(events.some((e) => e.type === "message.delta")).toBe(false);
    },
  );

  it("parks and resumes, then forgets the provider binding", async () => {
    mock.autoPrompt = true;
    await provider.send(input);
    await provider.stop("thread");
    mock.sent.length = 0;
    await provider.send(input);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true);
    await provider.forget("thread");
    mock.sent.length = 0;
    await provider.send(input);
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(true);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(false);
  });

  it("adds actionable authentication help and cleans up failed setup", async () => {
    mock.fail.add("session/new");
    await expect(provider.send(input)).rejects.toThrow(provider.auth);
    expect(mock.kill).toHaveBeenCalledWith(genKey);
  });

  it("probes catalogs over ACP once, kills the probe, and preserves models on failure", async () => {
    const first = provider.refresh();
    expect(provider.refresh()).toBe(first);
    await first;
    expect(modelsFor(provider.id).map((model) => model.nativeId)).toEqual(["m1", "m2"]);
    const probeId = mock.spawn.mock.calls
      .map(([id]) => id as string)
      .find((id) => id.startsWith(`bycoda-${provider.id}-probe-`));
    expect(probeId).toBeTruthy();
    expect(mock.spawn).toHaveBeenCalledWith(
      probeId,
      provider.path,
      provider.args,
      provider.id === "antigravity" ? "/fake/" : "/home/test",
      undefined,
      provider.id,
    );
    expect(mock.kill).toHaveBeenCalledWith(probeId);
    expect(mock.listeners.has(probeId!)).toBe(false);
    mock.fail.add("session/new");
    await expect(provider.refresh()).rejects.toThrow("Authentication required");
    expect(modelsFor(provider.id).map((model) => model.nativeId)).toEqual(["m1", "m2"]);
    expect(mock.sent.some((m) => m.method === "authenticate")).toBe(false);
  });

  it("serializes two concurrent first sends through one startup", async () => {
    mock.autoPrompt = true;
    const secondEvents: HarnessEvent[] = [];
    await Promise.all([
      provider.send(input),
      provider.send({ ...input, text: "second", onEvent: (e) => secondEvents.push(e) }),
    ]);
    expect(mock.spawn).toHaveBeenCalledTimes(1);
    expect(mock.sent.filter((m) => m.method === "session/prompt")).toHaveLength(2);
    expect(secondEvents).toContainEqual({ type: "message.completed" });
  });

  it("keeps the running turn's listener and policy while a send is queued", async () => {
    const first = provider.send(input);
    await waitPrompt();
    const secondEvents: HarnessEvent[] = [];
    const second = provider.send({
      ...input,
      text: "next",
      runtimeMode: "full-access",
      onEvent: (e) => secondEvents.push(e),
    });
    permission();
    // The queued send's full-access mode must not auto-approve turn 1's prompt,
    // and turn 2's listener must not see turn 1's approval card.
    await vi.waitFor(() => expect(events.some((e) => e.type === "approval.requested")).toBe(true));
    expect(secondEvents.some((e) => e.type === "approval.requested")).toBe(false);
    expect(response()).toBeUndefined();
    provider.respond("thread", 100, "allow", requestedApproval(events, 100).occurrenceId);
    await vi.waitFor(() => expect(response()).toBeTruthy());
    finishPrompt();
    await first;
    await vi.waitFor(() =>
      expect(mock.sent.filter((m) => m.method === "session/prompt")).toHaveLength(2),
    );
    finishPrompt();
    await second;
    expect(secondEvents).toContainEqual({ type: "message.completed" });
  });

  it("recycles the transport after a mid-prompt cancel instead of reusing it", async () => {
    const first = provider.send(input);
    await waitPrompt();
    await provider.cancel("thread");
    await first;
    mock.autoPrompt = true;
    mock.sent.length = 0;
    await provider.send({ ...input, text: "again" });
    expect(mock.kill).toHaveBeenCalledWith(genKey);
    expect(mock.spawn).toHaveBeenCalledTimes(2);
    const methods = mock.sent.map((m) => m.method);
    expect(methods).toContain("session/resume");
    expect(methods).toContain("session/prompt");
    expect(events).toContainEqual({ type: "message.completed" });
  });

  it("reuses the live transport when a cancel landed between turns", async () => {
    mock.autoPrompt = true;
    await provider.send(input);
    await provider.cancel("thread");
    mock.sent.length = 0;
    await provider.send({ ...input, text: "again" });
    expect(mock.spawn).toHaveBeenCalledTimes(1);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(false);
    expect(mock.sent.filter((m) => m.method === "session/prompt")).toHaveLength(1);
  });

  it("stays quiet past two minutes, retires after 15 truly idle minutes and recovers on resend", async () => {
    vi.useFakeTimers();
    try {
      const turn = provider.send(input);
      await flush();
      expect(mock.sent.some((m) => m.method === "session/prompt")).toBe(true);
      // No spammy 2-minute silence warning; traffic resets the 15-minute clock.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(events.some((e) => e.type === "status")).toBe(false);
      childListener()(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: { sessionUpdate: "agent_message_chunk", content: { text: "still here" } },
          },
        }),
      );
      await vi.advanceTimersByTimeAsync(14 * 60_000);
      expect(events.some((e) => e.type === "session.error")).toBe(false);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      await turn;
      expect(
        events.filter((e) => e.type === "session.error" && /15 minutes/i.test(e.message)),
      ).toHaveLength(1);
      // Next send recycles cleanly onto a fresh transport and resumes the session.
      vi.useRealTimers();
      mock.autoPrompt = true;
      await provider.send({ ...input, text: "recover" });
      expect(mock.spawn).toHaveBeenCalledTimes(2);
      expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a prompt running past 30 minutes while an open tool call is active", async () => {
    vi.useFakeTimers();
    try {
      const turn = provider.send(input);
      const outcome = turn.then(
        () => undefined,
        (error: unknown) => error,
      );
      await flush();
      expect(mock.sent.some((m) => m.method === "session/prompt")).toBe(true);
      // An active tool call pauses the inactivity clock indefinitely.
      childListener()(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "bench-1",
              title: "Run benchmark",
              kind: "execute",
              status: "in_progress",
            },
          },
        }),
      );
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      expect(events.some((e) => e.type === "session.error")).toBe(false);
      childListener()(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "bench-1",
              status: "completed",
            },
          },
        }),
      );
      finishPrompt();
      expect(await outcome).toBeUndefined();
      expect(events.some((e) => e.type === "session.error")).toBe(false);
      expect(events).toContainEqual({ type: "message.completed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers a silent retired prompt as completed or surfaces native DB errors via outcome watcher", async () => {
    vi.useFakeTimers();
    try {
      agy.setAntigravityOutcomeWatcher(
        async () =>
          async ({ retired }) =>
            retired ? { kind: "completed" } : undefined,
      );
      const first = provider.send(input);
      await flush();
      await vi.advanceTimersByTimeAsync(16 * 60_000);
      await first;
      expect(events.some((e) => e.type === "session.error")).toBe(false);
      expect(events).toContainEqual({ type: "message.completed" });

      // Normal end_turn with hidden ERROR_MESSAGE step surfaces the real upstream error.
      events.length = 0;
      agy.setAntigravityOutcomeWatcher(async () => async () => ({
        kind: "error",
        message: "Quota exceeded for model",
      }));
      vi.useRealTimers();
      mock.autoPrompt = true;
      await provider.send({ ...input, text: "next" });
      expect(events).toContainEqual({
        type: "session.error",
        message: "Quota exceeded for model",
      });
      expect(events.some((e) => e.type === "message.completed")).toBe(false);
    } finally {
      agy.setAntigravityOutcomeWatcher(undefined);
      vi.useRealTimers();
    }
  });

  it("handles native interaction_* questions and elicitation/create forms", async () => {
    const turn = provider.send(input);
    await waitPrompt();
    // 1. interaction_* permission request becomes a question.asked prompt.
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 201,
        method: "session/request_permission",
        params: {
          toolCall: { toolCallId: "interaction_1", title: "Choose branch?" },
          options: [
            { optionId: "main", name: "main" },
            { optionId: "dev", name: "dev" },
          ],
        },
      }),
    );
    await vi.waitFor(() => expect(events.some((e) => e.type === "question.asked")).toBe(true));
    expect(
      agy.respondAntigravityQuestion("thread", 201, {
        kind: "answered",
        answers: { interaction_1: ["dev"] },
        custom: {},
      }),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(mock.sent.find((m) => m.id === 201)?.result).toEqual({
        outcome: { outcome: "selected", optionId: "dev" },
      }),
    );

    // 2. elicitation/create form request also routes through question.asked.
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 202,
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "1 question",
          requestedSchema: {
            type: "object",
            properties: {
              choice: { type: "string", title: "Deploy now?", enum: ["yes", "no"] },
            },
          },
        },
      }),
    );
    await vi.waitFor(() =>
      expect(events.filter((e) => e.type === "question.asked")).toHaveLength(2),
    );
    expect(
      agy.respondAntigravityQuestion("thread", 202, {
        kind: "answered",
        answers: { choice: ["yes"] },
        custom: {},
      }),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(mock.sent.find((m) => m.id === 202)?.result).toEqual({
        action: "accept",
        content: { choice: "yes" },
      }),
    );
    finishPrompt();
    await turn;
    expect(events).toContainEqual({ type: "message.completed" });
  });

  it("defers finalization while a non-daemon background command outlives session/prompt", async () => {
    const turn = provider.send(input);
    await waitPrompt();
    // Agent starts a non-daemon command, then session/prompt answers end_turn early.
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "bg-cmd-1",
            title: "Run tests",
            kind: "execute",
            status: "in_progress",
          },
        },
      }),
    );
    finishPrompt();
    await flush();
    // Turn must stay open while the background command is still running and expose it to the dock.
    expect(events.some((e) => e.type === "message.completed")).toBe(false);
    expect(events).toContainEqual({
      type: "tool.updated",
      callId: "bg-cmd-1",
      background: true,
    });
    expect(events).toContainEqual({
      type: "background.updated",
      tasks: ["Run tests"],
      agents: 0,
    });

    // Detached wake finishes command, streams follow-up reply, and sends usage_update.
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "bg-cmd-1",
            status: "completed",
          },
        },
      }),
    );
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Tests passed!" },
          },
        },
      }),
    );
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: { sessionUpdate: "usage_update", used: 1200, window: 200_000 },
        },
      }),
    );
    await turn;
    expect(events).toContainEqual({
      type: "background.updated",
      tasks: [],
      agents: 0,
    });
    expect(events).toContainEqual({ type: "message.delta", text: "Tests passed!" });
    expect(events).toContainEqual({ type: "message.completed" });
  });

  it("settles a pending approval and the turn when the process exits", async () => {
    const turn = provider.send(input);
    await waitPrompt();
    permission();
    await vi.waitFor(() => expect(events.some((e) => e.type === "approval.requested")).toBe(true));
    mock.exits.get(liveKey())!(1);
    await turn;
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: "approval.resolved",
        requestId: 100,
        occurrenceId: requestedApproval(events, 100).occurrenceId,
        decision: "cancelled",
      }),
    );
    // The process has exited and its RPC client is closed. The UI approval
    // settles locally; sending a protocol reply to the dead pipe is impossible.
    expect(response()).toBeUndefined();
    expect(events).toContainEqual({ type: "session.ended", code: 1 });
  });

  it("fails a resume timeout instead of stacking a fresh session on top", async () => {
    provider.bind("thread", "saved-session", "/repo");
    mock.silent.add("session/resume");
    vi.useFakeTimers();
    try {
      const send = provider.send(input);
      const outcome = send.then(() => "resolved").catch((e: Error) => e.message);
      // Start the resume request before advancing its deadline. Startup is a
      // promise chain, so advancing from send submission can run the clock
      // before the session/resume response timer has even been registered.
      await flush();
      expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true);
      await vi.advanceTimersByTimeAsync(50_000);
      await expect(outcome).resolves.toMatch(/timed out/);
      expect(mock.sent.some((m) => m.method === "session/load")).toBe(false);
      expect(mock.sent.some((m) => m.method === "session/new")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats cancelled and refused stop reasons as ended turns, not completions", async () => {
    mock.autoPrompt = true;
    mock.promptStop = "cancelled";
    await provider.send(input);
    expect(events.some((e) => e.type === "message.completed")).toBe(false);
    mock.promptStop = "refusal";
    await provider.send(input);
    expect(events.some((e) => e.type === "session.error" && /refusal/.test(e.message))).toBe(true);
    mock.promptStop = "max_tokens";
    await provider.send(input);
    expect(events.some((e) => e.type === "session.error" && /max_tokens/.test(e.message))).toBe(
      true,
    );
    expect(events.filter((e) => e.type === "message.completed")).toHaveLength(0);
  });

  it("stays quiet past the watchdog while an approval awaits the user", async () => {
    vi.useFakeTimers();
    try {
      const turn = provider.send(input);
      await flush();
      permission();
      await flush();
      expect(events.some((e) => e.type === "approval.requested")).toBe(true);
      // The approval wait is user time, not provider silence: no stall note.
      await vi.advanceTimersByTimeAsync(300_000);
      expect(events.some((e) => e.type === "status")).toBe(false);
      provider.respond("thread", 100, "allow", requestedApproval(events, 100).occurrenceId);
      await flush();
      finishPrompt();
      await vi.runAllTimersAsync();
      await turn;
      expect(events).toContainEqual({ type: "message.completed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a retired process emitting after the transport was recycled", async () => {
    const first = provider.send(input);
    await waitPrompt();
    const oldKey = liveKey();
    const oldListener = mock.listeners.get(oldKey)!;
    await provider.cancel("thread");
    await first;
    mock.autoPrompt = true;
    const secondEvents: HarnessEvent[] = [];
    const second = provider.send({
      ...input,
      text: "next",
      onEvent: (e) => secondEvents.push(e),
    });
    await vi.waitFor(() => expect(mock.spawn).toHaveBeenCalledTimes(2));
    // The replacement runs under a new generation key: the retired child's
    // buffered stdout has no registered route to the new ACP client, and an
    // in-process emission through the stale listener stays muted.
    expect(liveKey()).not.toBe(oldKey);
    expect(mock.listeners.has(oldKey)).toBe(false);
    oldListener(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "stale" } } },
      }),
    );
    await second;
    expect(secondEvents.some((e) => e.type === "message.delta" && e.text === "stale")).toBe(false);
    expect(secondEvents).toContainEqual({ type: "message.completed" });
  });

  it("suppresses a send that was queued when the running turn was cancelled", async () => {
    const first = provider.send(input);
    await waitPrompt();
    const secondEvents: HarnessEvent[] = [];
    const second = provider.send({
      ...input,
      text: "queued",
      onEvent: (e) => secondEvents.push(e),
    });
    await provider.cancel("thread");
    await first;
    await second;
    // The queued send was pending at cancel time: it must not prompt later.
    expect(mock.sent.filter((m) => m.method === "session/prompt")).toHaveLength(1);
    // A send issued after the cancel proceeds on a recycled transport.
    mock.autoPrompt = true;
    await provider.send({ ...input, text: "after" });
    expect(mock.spawn).toHaveBeenCalledTimes(2);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true);
    expect(mock.sent.filter((m) => m.method === "session/prompt")).toHaveLength(2);
  });

  it("retires an in-flight startup when the session is cancelled or forgotten", async () => {
    for (const end of ["cancel", "forget"] as const) {
      let releaseSpawn: () => void = () => undefined;
      mock.spawn.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            releaseSpawn = resolve;
          }),
      );
      const send = provider.send(input);
      await vi.waitFor(() => expect(mock.spawn).toHaveBeenCalledTimes(1));
      if (end === "cancel") {
        await provider.cancel("thread");
      } else {
        await provider.forget("thread");
      }
      releaseSpawn();
      await send;
      // The retired startup kills only its own generation's child and never
      // publishes: no initialize or session setup reached the wire.
      expect(mock.kill).toHaveBeenCalledWith(genKey);
      expect(mock.sent.some((m) => m.method === "initialize")).toBe(false);
      mock.sent.length = 0;
      mock.spawn.mockClear();
      mock.kill.mockClear();
    }
    // A send after the forgotten session starts cleanly with a fresh session.
    mock.autoPrompt = true;
    await provider.send({ ...input, text: "again" });
    expect(mock.spawn).toHaveBeenCalledTimes(1);
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(true);
  });

  it("unwinds a cancel or stop that lands while session setup is in flight", async () => {
    for (const end of ["cancel", "stop"] as const) {
      mock.silent.add("session/new");
      const send = provider.send(input);
      await vi.waitFor(() => expect(mock.sent.some((m) => m.method === "session/new")).toBe(true));
      // Capture the generation's exit callback before the abort's kill removes
      // it — a real bridge can still deliver the late exit event.
      const exit = mock.exits.get(liveKey())!;
      if (end === "cancel") {
        await provider.cancel("thread");
      } else {
        await provider.stop("thread");
      }
      exit(0);
      // The send settles immediately — without the pending-setup abort this
      // would wait out the 45s session-request timeout.
      await send;
      expect(mock.kill).toHaveBeenCalledWith(genKey);
      // A setup retired by user intent emits no session.ended.
      expect(events.some((e) => e.type === "session.ended")).toBe(false);
      mock.silent.delete("session/new");
      mock.sent.length = 0;
      mock.spawn.mockClear();
      mock.kill.mockClear();
      events.length = 0;
    }
    mock.autoPrompt = true;
    await provider.send({ ...input, text: "again" });
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(true);
  });

  it("never calls set_config_option for options the session did not advertise", async () => {
    // The session advertised no config options: both the model pick and every
    // model setting must be skipped instead of sent as a protocol violation.
    mock.setupConfigOptions = [];
    mock.autoPrompt = true;
    await provider.send({ ...input, modelSettings: { effort: "high" } });
    expect(mock.sent.some((m) => m.method === "session/set_config_option")).toBe(false);
    expect(events.some((e) => e.type === "message.completed")).toBe(true);
  });

  it("skips only the unadvertised option, still applying advertised settings", async () => {
    mock.setupConfigOptions = [
      {
        id: "thinking",
        category: "thought_level",
        currentValue: "low",
        options: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      },
    ];
    mock.autoPrompt = true;
    await provider.send({
      ...input,
      model: `${provider.id}:m2`,
      modelSettings: { effort: "high" },
    });
    const sets = mock.sent.filter((m) => m.method === "session/set_config_option");
    expect(sets).toHaveLength(1);
    expect(sets[0].params).toMatchObject({ configId: "thinking", value: "high" });
  });

  it("does not fall through to session/load when cancelled mid-resume", async () => {
    provider.bind("thread", "provider-session", "/repo");
    mock.silent.add("session/resume");
    const send = provider.send(input);
    await vi.waitFor(() => expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true));
    await provider.cancel("thread");
    // The retired setup unwinds immediately instead of falling through to
    // session/load and waiting out another session timeout.
    await send;
    expect(mock.sent.some((m) => m.method === "session/load")).toBe(false);
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(false);
  });

  it("advertises config-options support and encodes boolean options typed", async () => {
    mock.setupConfigOptions = [
      {
        id: "model",
        category: "model",
        currentValue: "m1",
        options: [
          { value: "m1", name: "Model One" },
          { value: "m2", name: "Model Two" },
        ],
      },
      { id: "fast", type: "boolean", currentValue: false },
    ];
    mock.autoPrompt = true;
    await provider.send({ ...input, modelSettings: { fast: "true" } });
    expect(
      mock.sent.find((m) => m.method === "initialize")?.params?.clientCapabilities,
    ).toMatchObject({ session: { configOptions: { boolean: {} } } });
    const set = mock.sent.find(
      (m) => m.method === "session/set_config_option" && m.params?.configId === "fast",
    );
    // Boolean options go out as the typed boolean variant, not a string.
    expect(set?.params).toMatchObject({ configId: "fast", type: "boolean", value: true });
  });

  it("preserves config options after a malformed set-config response", async () => {
    mock.setConfigResult = { configOptions: { invalid: true } };
    mock.autoPrompt = true;
    await provider.send({ ...input, modelSettings: { effort: "high" } });
    mock.sent.length = 0;
    await provider.send({ ...input, model: `${provider.id}:m2` });
    expect(mock.sent.find((m) => m.method === "session/set_config_option")?.params).toMatchObject({
      configId: "model",
      value: "m2",
    });
  });

  it("preserves config options after a malformed config update", async () => {
    mock.autoPrompt = true;
    await provider.send(input);
    childListener()(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "config_option_update",
            configOptions: { invalid: true },
          },
        },
      }),
    );
    mock.sent.length = 0;
    await provider.send({ ...input, modelSettings: { effort: "high" } });
    expect(mock.sent.find((m) => m.method === "session/set_config_option")?.params).toMatchObject({
      configId: "thinking",
      value: "high",
    });
  });

  it("routes a cancel reentered from session.started through the live path", async () => {
    // If the pending-setup entry outlives publish, a cancel inside the
    // session.started listener would close the live transport via
    // abortPendingSetup — leaving a published live whose client is dead.
    let fired = false;
    const onEvent = (event: HarnessEvent) => {
      events.push(event);
      if (event.type === "session.started" && !fired) {
        fired = true;
        void provider.cancel("thread");
      }
    };
    await provider.send({ ...input, onEvent });
    expect(mock.sent.some((m) => m.method === "session/prompt")).toBe(false);
    // The transport survived: the next send reuses this live instead of
    // hitting a closed client or respawning.
    const turn = provider.send(input);
    await waitPrompt();
    finishPrompt();
    await turn;
    expect(mock.spawn).toHaveBeenCalledTimes(1);
  });

  it("drops a live whose publish listener throws so the next send respawns", async () => {
    const onEvent = (event: HarnessEvent) => {
      if (event.type === "session.providerBound") {
        throw new Error("listener boom");
      }
      events.push(event);
    };
    await expect(provider.send({ ...input, onEvent })).rejects.toThrow("listener boom");
    // The dead transport must not linger in liveByThread for reuse.
    const turn = provider.send(input);
    await waitPrompt();
    finishPrompt();
    await turn;
    expect(mock.spawn).toHaveBeenCalledTimes(2);
  });

  it("lets the next waiter retry once a shared startup fails", async () => {
    mock.autoPrompt = true;
    mock.spawn.mockRejectedValueOnce(new Error("spawn boom"));
    const first = provider.send(input);
    const second = provider.send({ ...input, text: "second" });
    await expect(first).rejects.toThrow("spawn boom");
    await second;
    // The first send's failure does not poison the chain; the second send's
    // lifecycle step rechecks ownership and retries the spawn exactly once.
    expect(mock.spawn).toHaveBeenCalledTimes(2);
    expect(mock.sent.filter((m) => m.method === "session/prompt")).toHaveLength(1);
  });

  it("does not resurrect a session forgotten while sends were queued behind startup", async () => {
    let releaseSpawn: () => void = () => undefined;
    mock.spawn.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseSpawn = resolve;
        }),
    );
    const first = provider.send(input);
    const second = provider.send({ ...input, text: "queued" });
    await vi.waitFor(() => expect(mock.spawn).toHaveBeenCalledTimes(1));
    await provider.forget("thread");
    releaseSpawn();
    await first;
    await second;
    // The queued lifecycle step was submitted against the pre-forget epoch:
    // it never reaches its own spawn, let alone session setup.
    expect(mock.spawn).toHaveBeenCalledTimes(1);
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(false);
    mock.autoPrompt = true;
    await provider.send({ ...input, text: "after" });
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(true);
  });

  it("queues a different-cwd send without interrupting the running turn", async () => {
    const first = provider.send(input);
    await waitPrompt();
    const second = provider.send({ ...input, cwd: "/other", text: "queued" });
    await flush();
    // The eager path must not tear down the live turn for another cwd.
    expect(mock.kill).not.toHaveBeenCalled();
    finishPrompt();
    await first;
    expect(events).toContainEqual({ type: "message.completed" });
    // Once it owns the turn, the queued send recycles onto its own cwd: a
    // moved cwd drops the resume binding and starts a fresh session.
    mock.autoPrompt = true;
    mock.sent.length = 0;
    await second;
    expect(mock.spawn).toHaveBeenCalledTimes(2);
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(true);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(false);
  });

  it("recycles the transport when a cancel lands during configuration", async () => {
    mock.silent.add("session/set_config_option");
    const first = provider.send({ ...input, model: `${provider.id}:m2` });
    await vi.waitFor(() =>
      expect(mock.sent.some((m) => m.method === "session/set_config_option")).toBe(true),
    );
    await provider.cancel("thread");
    await first;
    // The config request was in flight when cancelled: the transport is stale
    // and the next turn resumes on a fresh process rather than trusting the
    // old one's unknown server-side state.
    mock.autoPrompt = true;
    mock.sent.length = 0;
    await provider.send({ ...input, text: "again" });
    expect(mock.spawn).toHaveBeenCalledTimes(2);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true);
  });

  it("fails a turn whose stdin write blocks instead of hanging forever", async () => {
    vi.useFakeTimers();
    try {
      mock.blockWrites = true;
      const send = provider.send(input);
      const outcome = send.then(
        () => "resolved",
        (e: Error) => e.message,
      );
      await vi.advanceTimersByTimeAsync(16_000);
      await expect(outcome).resolves.toMatch(/timed out/);
      // The wedged generation tears itself down so nothing reuses it.
      expect(mock.kill).toHaveBeenCalledWith(genKey);
    } finally {
      vi.useRealTimers();
      mock.blockWrites = false;
    }
  });

  it("settles the turn even when the cancel notification write blocks", async () => {
    const first = provider.send(input);
    await waitPrompt();
    mock.blockWrites = true;
    const started = Date.now();
    await provider.cancel("thread");
    await first;
    // rejectPending ran before the blocked session/cancel notify could hang us.
    expect(Date.now() - started).toBeLessThan(1_000);
    mock.blockWrites = false;
    mock.autoPrompt = true;
    await provider.send({ ...input, text: "again" });
    expect(mock.spawn).toHaveBeenCalledTimes(2);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true);
  });

  it("suppresses a queued send when the session is stopped", async () => {
    const first = provider.send(input);
    await waitPrompt();
    const second = provider.send({ ...input, text: "queued" });
    await provider.stop("thread");
    await first;
    await second;
    expect(mock.sent.filter((m) => m.method === "session/prompt")).toHaveLength(1);
    // Stop keeps the resume binding: the next turn rebinds on a fresh process.
    mock.autoPrompt = true;
    mock.sent.length = 0;
    await provider.send({ ...input, text: "after" });
    expect(mock.spawn).toHaveBeenCalledTimes(2);
    expect(mock.sent.some((m) => m.method === "session/resume")).toBe(true);
  });

  it("never spawns when forget lands while binary resolution is pending", async () => {
    mock.resolveGates = []; // truthy: resolution waits for release
    const send = provider.send(input);
    await vi.waitFor(() => expect(mock.resolveGates?.length).toBe(1));
    const release = () => {
      const gates = mock.resolveGates;
      mock.resolveGates = null;
      gates.forEach((open) => open());
    };
    // Forget while resolve is suspended: the abandoned startup must not reach
    // spawnChild at all.
    await provider.forget("thread");
    release();
    await send;
    expect(mock.spawn).not.toHaveBeenCalled();
    mock.autoPrompt = true;
    await provider.send({ ...input, text: "after" });
    expect(mock.spawn).toHaveBeenCalledTimes(1);
    expect(mock.sent.some((m) => m.method === "session/new")).toBe(true);
  });

  it("fails the turn when a permission reply cannot be written", async () => {
    const turn = provider.send(input);
    await waitPrompt();
    permission();
    await vi.waitFor(() => expect(events.some((e) => e.type === "approval.requested")).toBe(true));
    mock.blockWrites = true;
    vi.useFakeTimers();
    try {
      provider.respond("thread", 100, "allow", requestedApproval(events, 100).occurrenceId);
      const outcome = turn.then(
        () => "resolved",
        (e: Error) => e.message,
      );
      // The reply write wedges; the 15s bound fires and must retire the whole
      // generation — the provider is waiting for an answer that never left.
      await vi.advanceTimersByTimeAsync(16_000);
      await expect(outcome).resolves.toMatch(/timed out|not running/i);
      expect(mock.kill).toHaveBeenCalledWith(genKey);
    } finally {
      vi.useRealTimers();
      mock.blockWrites = false;
    }
  });
});
