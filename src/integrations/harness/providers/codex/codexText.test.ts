import { processConstructions } from "../processConstruction.testSupport";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { runCodexTextPrompt } from "./codexText";
import { CODEX_UTILITY_DISABLED_FEATURES } from "./codexUtilityIsolation";

const state = vi.hoisted(() => ({
  streamed: false,
  chunks: [] as string[],
  starts: [] as Record<string, unknown>[],
  threads: [] as Record<string, unknown>[],
  onRequest: undefined as ((method: string) => void) | undefined,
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
