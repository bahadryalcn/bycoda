import { processConstructions } from "../processConstruction.testSupport";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../core/types";
import { ReadOnlyUnsupportedError } from "../../core/nativeToolLimits";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  request: vi.fn(),
  frames: [] as Array<(record: Record<string, unknown>) => void>,
}));

beforeEach(() => {
  processConstructions.reset();
  resolvePiBinary.mockReset().mockResolvedValue({ path: "/fake/pi" });
  execChild
    .mockReset()
    .mockResolvedValue("--no-tools --no-extensions --no-mcp --no-skills --no-approve");
  inspectHarnessBinary.mockReset().mockResolvedValue({ version: "omp/19.4.0" });
});
const resolvePiBinary = vi.fn(async () => ({ path: "/fake/pi" }));
const execChild = vi.fn(async () => "");
const inspectHarnessBinary = vi.fn(async (): Promise<{ version?: string; error?: string }> => ({}));
vi.mock("../../core/child", () =>
  processConstructions.mock({
    killChild: async () => undefined,
    execChild,
    inspectHarnessBinary,
    resolveOmpBinary: async () => ({ path: "/fake/omp" }),
    resolvePiBinary,
    spawnChild: async () => undefined,
    unwatchChild: () => undefined,
    watchChild: () => undefined,
  }),
);

vi.mock("./piClient", () => ({
  PiRpc: class {
    constructor(
      private readonly handle: import("../../core/child").ChildProcessHandle,
      onFrame: (record: Record<string, unknown>) => void,
    ) {
      processConstructions.client(handle);
      mocks.frames.push(onFrame);
    }

    assertProcess(handle: import("../../core/child").ChildProcessHandle) {
      if (handle !== this.handle) throw new Error("Foreign text process");
    }
    withWriter(writer: import("../../core/child").ChildTurnWriter) {
      return processConstructions.view(this.handle, writer, {
        request: mocks.request,
        cancelRequest: vi.fn(),
      });
    }
    request = mocks.request;
    close = mocks.close;
    pushLine = vi.fn();
  },
}));

const { runOmpTextPrompt, runPiTextPrompt, stopOmpTextPrompt, stopPiTextPrompt } =
  await import("./piText");

async function waitFor(predicate: () => boolean, label: string) {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

beforeEach(() => {
  mocks.close.mockReset();
  mocks.request.mockReset().mockResolvedValue({ data: {} });
  mocks.frames.length = 0;
});

afterEach(async () => {
  await stopPiTextPrompt();
  await stopOmpTextPrompt();
});

it("does not send a prompt when the fresh session request fails", async () => {
  mocks.request.mockImplementation(async (request: { type: string }) => {
    if (request.type === "new_session") throw new Error("session reset failed");
    return { data: {} };
  });
  await expect(runPiTextPrompt({ cwd: "/repo", prompt: "private request" })).rejects.toThrow(
    "session reset failed",
  );
  expect(mocks.request.mock.calls.some(([request]) => request.type === "prompt")).toBe(false);
});

it("runs no command that a one-shot prompt starts with", async () => {
  const result = runPiTextPrompt({ cwd: "/repo", prompt: "/deploy" });
  void result.catch(() => undefined);
  const prompt = () =>
    mocks.request.mock.calls.map(([request]) => request).find(({ type }) => type === "prompt");
  await waitFor(() => !!prompt(), "prompt");
  expect(prompt().message).toBe("Message:\n\n/deploy");
  mocks.frames[0]!({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "Done" },
  });
  mocks.frames[0]!({ type: "agent_settled" });
  await expect(result).resolves.toBe("Done");
});

it("cancels binary-held A and binds B's PiRpc constructor call to B's handle", async () => {
  let release!: (value: { path: string }) => void;
  resolvePiBinary.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const first = runPiTextPrompt({ cwd: "/repo", prompt: "Never dispatch A" }).then(
    () => undefined,
    (error: unknown) => error,
  );
  try {
    await vi.waitFor(() => expect(resolvePiBinary).toHaveBeenCalledOnce());
    const original = processConstructions.created[0];
    expect(original).toBeDefined();
    await stopPiTextPrompt();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "spawn"),
    ).toEqual([]);
    const second = runPiTextPrompt({ cwd: "/repo", prompt: "Dispatch B" });
    void second.catch(() => undefined);
    release({ path: "/late/pi-A" });
    expect(await first).toEqual(
      expect.objectContaining({ message: expect.stringContaining("startup cancelled") }),
    );
    await waitFor(
      () => mocks.request.mock.calls.some(([request]) => request.type === "prompt"),
      "B prompt",
    );
    const replacement = processConstructions.created[1];
    expect(replacement).toBeDefined();
    expect(replacement).not.toBe(original);
    expect(
      processConstructions.operations
        .filter((operation) => operation.kind === "client")
        .map((operation) => operation.handle),
    ).toEqual([original, replacement]);
    expect(
      processConstructions.operations
        .filter((operation) => operation.kind === "spawn")
        .map((operation) => operation.handle),
    ).toEqual([replacement]);
    expect(
      processConstructions.operations
        .filter((operation) => operation.kind === "kill")
        .every((operation) => operation.handle === original),
    ).toBe(true);
    const frame = mocks.frames.at(-1)!;
    frame({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "B answer" },
    });
    frame({ type: "agent_settled" });
    await expect(second).resolves.toBe("B answer");
  } finally {
    release?.({ path: "/late/pi-A" });
    await stopPiTextPrompt();
  }
});

it.each([
  ["pi", runPiTextPrompt],
  ["omp", runOmpTextPrompt],
] as const)(
  "uses the saved model and forwards isolated %s text and reasoning deltas",
  async (harness, run) => {
    const events: HarnessEvent[] = [];
    const result = run({
      cwd: "/repo",
      model: `${harness}:anthropic/claude-haiku`,
      prompt: "question",
      onEvent: (event) => events.push(event),
    });

    await waitFor(
      () => mocks.request.mock.calls.some(([request]) => request.type === "prompt"),
      "prompt",
    );
    const frame = mocks.frames[0]!;
    frame({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", delta: "Checking" },
    });
    frame({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "Partial answer" },
    });
    frame({ type: "agent_settled" });

    await expect(result).resolves.toBe("Partial answer");
    const args = processConstructions.operations.find(({ kind }) => kind === "spawn")?.args[1];
    expect(args).toEqual(expect.arrayContaining(["--model", "anthropic/claude-haiku"]));
    expect(events).toEqual([
      { type: "reasoning.delta", text: "Checking" },
      { type: "message.delta", text: "Partial answer" },
    ]);
  },
);

it.each([
  ["pi", runPiTextPrompt],
  ["omp", runOmpTextPrompt],
] as const)("ends a stopped %s run whose prompt gets no reply", async (_, run) => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  try {
    const controller = new AbortController();
    mocks.request.mockImplementation((request: { type: string }) =>
      request.type === "prompt" ? new Promise(() => undefined) : Promise.resolve({ data: {} }),
    );
    const result = run({ cwd: "/repo", prompt: "Why?", signal: controller.signal });
    const stopped = expect(result).rejects.toThrow("By-the-way request cancelled");
    await waitFor(
      () => mocks.request.mock.calls.some(([request]) => request.type === "prompt"),
      "prompt",
    );
    controller.abort();
    await stopped;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.request.mock.calls.some(([request]) => request.type === "abort")).toBe(true);
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

const READ_ONLY = { nativeTools: "read-only" };
const startedProcesses = () =>
  processConstructions.operations.filter(({ kind }) => kind === "spawn");

it.each([
  ["Pi", runPiTextPrompt, () => execChild.mockResolvedValue("--no-tools --no-extensions")],
  [
    "omp",
    runOmpTextPrompt,
    () => inspectHarnessBinary.mockResolvedValue({ version: "omp/19.3.9" }),
  ],
] as const)("starts no process for a read-only run that %s cannot enforce", async (_, run, old) => {
  old();
  await expect(
    run({ cwd: "/repo", prompt: "Why?", modelSettings: READ_ONLY }),
  ).rejects.toBeInstanceOf(ReadOnlyUnsupportedError);
  expect(startedProcesses()).toEqual([]);
  expect(mocks.request).not.toHaveBeenCalled();
});

it.each([
  [
    "Pi's check times out",
    runPiTextPrompt,
    () => execChild.mockRejectedValue(new Error("CLI probe timed out")),
    "Could not check whether Pi can be limited to reading: CLI probe timed out",
  ],
  [
    "omp's check times out",
    runOmpTextPrompt,
    () => inspectHarnessBinary.mockResolvedValue({ error: "CLI probe timed out" }),
    "Could not check whether omp can be limited to reading: CLI probe timed out",
  ],
  [
    "omp reports no version",
    runOmpTextPrompt,
    () => inspectHarnessBinary.mockResolvedValue({}),
    "Could not check whether omp can be limited to reading: It reported no version.",
  ],
] as const)("starts no process and says what failed when %s", async (_, run, fail, message) => {
  fail();
  const error = await run({ cwd: "/repo", prompt: "Why?", modelSettings: READ_ONLY }).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).not.toBeInstanceOf(ReadOnlyUnsupportedError);
  expect(error).toMatchObject({ message });
  expect(startedProcesses()).toEqual([]);
});

it.each([
  ["pi", "new_session", runPiTextPrompt],
  ["pi", "set_thinking_level", runPiTextPrompt],
  ["omp", "new_session", runOmpTextPrompt],
  ["omp", "set_fast_mode", runOmpTextPrompt],
] as const)("sends no %s prompt when it is stopped during %s", async (_, step, run) => {
  const controller = new AbortController();
  mocks.request.mockImplementation(async (request: { type: string }) => {
    if (request.type === step) controller.abort();
    return { data: {} };
  });
  await expect(
    run({
      cwd: "/repo",
      prompt: "Never sent",
      modelSettings: { fast: "true" },
      signal: controller.signal,
    }),
  ).rejects.toThrow();
  expect(controller.signal.aborted).toBe(true);
  expect(mocks.request.mock.calls.some(([request]) => request.type === "prompt")).toBe(false);
});

it.each([
  [
    "pi",
    runPiTextPrompt,
    ["--no-tools", "--no-extensions", "--no-mcp", "--no-skills", "--no-approve"],
  ],
  ["omp", runOmpTextPrompt, ["--no-tools", "--no-extensions", "--no-skills"]],
] as const)("starts a checked read-only %s run with its limits", async (_, run, limits) => {
  const result = run({ cwd: "/repo", prompt: "Why?", modelSettings: READ_ONLY });
  await waitFor(
    () => mocks.request.mock.calls.some(([request]) => request.type === "prompt"),
    "prompt",
  );
  const frame = mocks.frames.at(-1)!;
  frame({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "Because" },
  });
  frame({ type: "agent_settled" });
  await expect(result).resolves.toBe("Because");
  expect(startedProcesses()).toHaveLength(1);
  expect(startedProcesses()[0]!.args[1]).toEqual(expect.arrayContaining([...limits]));
});
