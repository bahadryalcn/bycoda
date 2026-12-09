import { processConstructions } from "../processConstruction.testSupport";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { spawnChild } from "../../core/child";
import { runCodexTextPrompt } from "./codexText";
import { CODEX_UTILITY_DISABLED_FEATURES } from "./codexUtilityIsolation";

const state = vi.hoisted(() => ({
  streamed: false,
  chunks: [] as string[],
  starts: [] as Record<string, unknown>[],
  threads: [] as Record<string, unknown>[],
  onRequest: undefined as ((method: string) => void) | undefined,
  /** Holds the next turn until it settles. */
  hold: undefined as Promise<void> | undefined,
}));
vi.mock("../../../../features/sessions/model/models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../features/sessions/model/models")>()),
  modelsFor: () => [{ nativeId: "available-model" }],
}));
beforeEach(() => processConstructions.reset());
vi.mock("../../core/child", () =>
  processConstructions.mock({
    resolveCodexBinary: async () => ({ path: "codex" }),
    spawnChild: vi.fn(async () => {}),
    killChild: vi.fn(async () => {}),
    watchChild: vi.fn(),
    unwatchChild: vi.fn(),
  }),
);
vi.mock("../../core/jsonRpc", () => ({
  JsonRpcClient: class {
    constructor(
      private readonly handle: import("../../core/child").ChildProcessHandle,
      private handlers: {
        onNotification: (method: string, params: unknown) => void;
      },
    ) {
      processConstructions.client(handle);
    }
    assertProcess(handle: import("../../core/child").ChildProcessHandle) {
      if (handle !== this.handle) throw new Error("Foreign text process");
    }
    withWriter(writer: import("../../core/child").ChildTurnWriter) {
      return processConstructions.view(this.handle, writer, {
        request: this.request.bind(this),
        notify: this.notify.bind(this),
        respond: async () => undefined,
        respondError: async () => undefined,
        isClosed: false,
      });
    }
    close() {}
    async notify() {}
    async request(method: string, params: Record<string, unknown>) {
      state.onRequest?.(method);
      if (method === "config/read")
        return {
          config: {
            mcp_servers: {},
            web_search: "disabled",
            features: Object.fromEntries(
              CODEX_UTILITY_DISABLED_FEATURES.map((name) => [name, false]),
            ),
          },
        };
      if (method === "mcpServerStatus/list") return { data: [], nextCursor: null };
      if (method === "thread/start") {
        state.threads.push(params);
        return { thread: { id: "text-thread" } };
      }
      if (method === "turn/start") {
        const hold = state.hold;
        state.hold = undefined;
        await hold;
        state.starts.push(params);
        const text = state.chunks.length
          ? state.chunks.join("")
          : '{"subject":"Fix commit generation","body":""}';
        if (state.chunks.length) {
          for (const delta of state.chunks)
            this.handlers.onNotification("item/agentMessage/delta", { delta });
        } else if (state.streamed)
          this.handlers.onNotification("item/agentMessage/delta", {
            delta: text,
          });
        this.handlers.onNotification("item/completed", {
          item: { id: "message", type: "agentMessage", text },
        });
        this.handlers.onNotification("turn/completed", {
          turn: { status: "completed" },
        });
      }
      return {};
    }
  },
}));
afterEach(() => {
  state.streamed = false;
  state.chunks.length = 0;
  state.starts.length = 0;
  state.threads.length = 0;
  state.onRequest = undefined;
  state.hold = undefined;
});

it("starts no skill, connector or command from a one-shot prompt", async () => {
  const prompt = "/goal Use $deploy and [$mail](app://mail), keep $HOME";
  await runCodexTextPrompt({ cwd: "/repo", prompt, timeoutMs: 1000 });
  const input = state.starts[0]?.input as Record<string, unknown>[];
  expect(input[0]).toEqual({
    type: "text",
    text: "Message:\n\n/goal Use $deploy and [ $mail](app://mail), keep $HOME",
  });
  expect(input.slice(1)).toEqual(
    ["deploy", "mail"].map((name) => ({ type: "skill", name, path: "bycoda-not-a-skill" })),
  );
});

it.each(["codex:gpt-6.1-terra", "gpt-6.1-terra"])(
  "uses the native Codex model for utility threads and turns: %s",
  async (model) => {
    await runCodexTextPrompt({ cwd: "/repo", prompt: "Group skills", model, timeoutMs: 1000 });
    expect(state.threads[0]?.model).toBe("gpt-6.1-terra");
    expect(state.starts[0]?.model).toBe("gpt-6.1-terra");
  },
);

it.each([{ chunks: ["ha", "ha"] }, { chunks: ["-", "--"] }, { chunks: ["\n", "\n"] }])(
  "preserves exact Codex utility delta chunks $chunks and emits no repeated completion snapshot",
  async ({ chunks }) => {
    state.chunks.push(...chunks);
    const emitted: string[] = [];
    const output = await runCodexTextPrompt({
      cwd: "/repo",
      prompt: "Exact text",
      timeoutMs: 1000,
      onEvent: (event) => {
        if (event.type === "message.delta") emitted.push(event.text);
      },
    });
    expect(output).toBe(chunks.join(""));
    expect(emitted.join("")).toBe(output);
  },
);

it("collects a completed message without streaming deltas and selects an advertised model", async () => {
  const output = await runCodexTextPrompt({
    cwd: "/repo",
    prompt: "Commit message",
    timeoutMs: 100,
  });
  expect(JSON.parse(output).subject).toBe("Fix commit generation");
  expect(state.starts[0]?.model).toBe("available-model");
});
it("starts no turn when it is stopped during the last check before the prompt", async () => {
  const controller = new AbortController();
  state.onRequest = (method) => {
    if (method === "mcpServerStatus/list") controller.abort();
  };
  await expect(
    runCodexTextPrompt({
      cwd: "/repo",
      prompt: "Never sent",
      timeoutMs: 1000,
      signal: controller.signal,
    }),
  ).rejects.toThrow();
  expect(controller.signal.aborted).toBe(true);
  expect(state.starts).toEqual([]);
});
it("does not duplicate a streamed response when the completed snapshot arrives", async () => {
  state.streamed = true;
  const output = await runCodexTextPrompt({
    cwd: "/repo",
    prompt: "Commit message",
    timeoutMs: 100,
  });
  expect(JSON.parse(output).subject).toBe("Fix commit generation");
});
it("runs an untrusted-checkout prompt in its own app-server beside a busy shared one", async () => {
  let release!: () => void;
  state.hold = new Promise<void>((done) => (release = done));
  const shared = runCodexTextPrompt({ cwd: "/project", prompt: "Long helper", timeoutMs: 5000 });
  await vi.waitFor(() => expect(state.hold).toBeUndefined());
  const own = await runCodexTextPrompt({
    cwd: "/guides/run/checkout",
    prompt: "Tour",
    intent: "plan",
    ephemeral: true,
    untrustedCwd: true,
    timeoutMs: 5000,
  });
  expect(JSON.parse(own).subject).toBe("Fix commit generation");
  const spawns = vi.mocked(spawnChild).mock.calls.slice(-2);
  expect(spawns.map((call) => call[3])).toEqual(["/project", "/guides/run/checkout"]);
  expect(spawns[0]![0]).not.toBe(spawns[1]![0]);
  expect(state.threads.at(-1)).toMatchObject({ cwd: "/guides/run/checkout", sandbox: "read-only" });
  release();
  await expect(shared).resolves.toContain("Fix commit generation");
});
it("refuses an untrusted-checkout prompt on a saved thread", async () => {
  await expect(
    runCodexTextPrompt({
      cwd: "/guides/run/checkout",
      prompt: "Tour",
      ephemeral: false,
      threadId: "t1",
      untrustedCwd: true,
    }),
  ).rejects.toThrow("new ephemeral thread");
});
