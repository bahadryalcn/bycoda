import { processConstructions } from "../processConstruction.testSupport";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadOnlyUnsupportedError } from "../../core/nativeToolLimits";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(async () => ({ path: "/fake/claude" })),
  spawn: vi.fn(),
  write: vi.fn(),
  kill: vi.fn(),
  hold: false,
  callbacks: new Map<string, (line: string) => void>(),
  exits: new Map<string, (code: number | null) => void>(),
  stderr: new Map<string, (line: string) => void>(),
}));
vi.mock("../../core/child", () =>
  processConstructions.mock({
    resolveClaudeBinary: mocks.resolve,
    watchChild: (
      child: string,
      line: (value: string) => void,
      exit: (code: number | null) => void,
      stderr?: (value: string) => void,
    ) => {
      mocks.callbacks.set(child, line);
      mocks.exits.set(child, exit);
      if (stderr) mocks.stderr.set(child, stderr);
    },
    unwatchChild: (child: string) => mocks.callbacks.delete(child),
    spawnChild: async (...args: unknown[]) => {
      mocks.spawn(...args);
      mocks.callbacks.get(args[0] as string)?.(JSON.stringify({ type: "system", subtype: "init" }));
    },
    writeChild: async (child: string, line: string) => {
      mocks.write(child, line);
      if (mocks.hold) return;
      if (line.includes('"/compact"')) return; // tests explicitly deliver its boundary/result
      const emit = mocks.callbacks.get(child)!;
      emit(
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "text", text: "answer" }] },
        }),
      );
      emit(JSON.stringify({ type: "result", subtype: "success", is_error: false }));
    },
    killChild: async (child: string) => {
      mocks.kill(child);
    },
  }),
);

const { runClaudeTextPrompt, stopClaudeTextPrompt } = await import("./claudeText");

beforeEach(() => {
  processConstructions.reset();
  vi.clearAllMocks();
  mocks.callbacks.clear();
  mocks.exits.clear();
  mocks.stderr.clear();
  mocks.hold = false;
  mocks.resolve.mockReset().mockResolvedValue({ path: "/fake/claude" });
});
afterEach(() => stopClaudeTextPrompt());

it.each([
  ["claude:sonnet", "sonnet"],
  ["claude:sonnet-4.6", "claude-sonnet-4-6"],
  ["claude-sonnet-4-6", "claude-sonnet-4-6"],
  ["custom-endpoint-sonnet-v1", "custom-endpoint-sonnet-v1"],
])("passes %s to the isolated Claude process as %s", async (model, expected) => {
  await runClaudeTextPrompt({ cwd: "/repo", prompt: "Group skills", model, ephemeral: true });

  const args = mocks.spawn.mock.calls[0][2] as string[];
  expect(args).toContain("--model");
  expect(args[args.indexOf("--model") + 1]).toBe(expected);
});

it("reads no file and runs no command that a one-shot prompt names", async () => {
  await runClaudeTextPrompt({ cwd: "/repo", prompt: "/review @.env", ephemeral: true });

  const { content } = JSON.parse(mocks.write.mock.calls[0][1] as string).message;
  expect(content).toHaveLength(2);
  expect(content[0].text).toContain("Message:\n\n/review @.env");
  // Claude reads mentions and commands only in the last block.
  expect(content[1].text).toContain("No @ mention in the text above was read.");
  expect(content[1].text).not.toContain(".env");
});

it("scopes a requested output allowance to the isolated child settings and resumes the same identity when it changes", async () => {
  for (const maxOutputTokens of [120, 240])
    await runClaudeTextPrompt({
      cwd: "/chief",
      prompt: "status",
      intent: "plan",
      ephemeral: false,
      threadId: "chief-original",
      maxOutputTokens,
      maxOutputChars: 1000,
    });
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  for (const [index, expected] of [120, 240].entries()) {
    const args = mocks.spawn.mock.calls[index][2] as string[];
    expect(args).toContain("--resume");
    expect(args).toContain("chief-original");
    expect(JSON.parse(args[args.indexOf("--settings") + 1])).toMatchObject({
      disableAllHooks: true,
      env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(expected) },
    });
    expect(args).toContain("--strict-mcp-config");
  }
});
it("pre-allows only the requested domain fetch when web lookup is set, and nothing otherwise", async () => {
  await runClaudeTextPrompt({ cwd: "/repo", prompt: "plain", ephemeral: true });
  await runClaudeTextPrompt({
    cwd: "/repo",
    prompt: "lookup",
    ephemeral: true,
    webLookup: { domains: ["artificialanalysis.ai"] },
  });
  const plain = mocks.spawn.mock.calls[0][2] as string[];
  const lookup = mocks.spawn.mock.calls[1][2] as string[];
  expect(plain).not.toContain("--allowedTools");
  const at = lookup.indexOf("--allowedTools");
  expect(lookup.slice(at, at + 3)).toEqual([
    "--allowedTools",
    "WebFetch(domain:artificialanalysis.ai)",
    "--include-partial-messages",
  ]);
  for (const args of [plain, lookup]) {
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--permission-prompt-tool");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args).not.toContain("--allow-dangerously-skip-permissions");
  }
});
it("rejects a web lookup domain that is not a plain hostname before spawning", async () => {
  await expect(
    runClaudeTextPrompt({
      cwd: "/repo",
      prompt: "lookup",
      ephemeral: true,
      webLookup: { domains: ["a.com) Bash(*"] },
    }),
  ).rejects.toThrow("plain hostname");
  expect(mocks.spawn).not.toHaveBeenCalled();
});
it("retires the captured utility on a streamed text bound without waiting for a provider result", async () => {
  mocks.hold = true;
  const pending = runClaudeTextPrompt({ cwd: "/chief", prompt: "status", maxOutputChars: 8 });
  const rejected = expect(pending).rejects.toThrow("provider usage is uncertain");
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
  const emit = [...mocks.callbacks.values()][0];
  emit(
    JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "12345" } },
    }),
  );
  emit(
    JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "6789" } },
    }),
  );
  await rejected;
  expect(mocks.kill).toHaveBeenCalledTimes(1);
});
it("bounds a non-streamed assistant snapshot before accepting its successful result", async () => {
  await expect(
    runClaudeTextPrompt({ cwd: "/chief", prompt: "status", maxOutputChars: 3 }),
  ).rejects.toThrow("local text allowance");
  expect(mocks.kill).toHaveBeenCalled();
});
it("requires matching compact boundary and successful result before the next isolated prompt", async () => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done)),
    receipt = vi.fn(async () => held);
  const result = runClaudeTextPrompt({
    cwd: "/chief",
    prompt: "canonical handoff",
    intent: "plan",
    ephemeral: false,
    threadId: "chief-original",
    compactBefore: true,
    onCompacted: receipt,
  });
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
  expect(mocks.write.mock.calls[0][1]).toContain('"/compact"');
  const emit = [...mocks.callbacks.values()][0];
  emit(JSON.stringify({ type: "system", subtype: "compact_boundary", session_id: "wrong-thread" }));
  emit(
    JSON.stringify({ type: "system", subtype: "compact_boundary", session_id: "chief-original" }),
  );
  await Promise.resolve();
  expect(receipt).not.toHaveBeenCalled();
  emit(
    JSON.stringify({
      type: "result",
      subtype: "success",
      session_id: "chief-original",
      is_error: false,
    }),
  );
  await vi.waitFor(() => expect(receipt).toHaveBeenCalledWith({ threadId: "chief-original" }));
  expect(mocks.write).toHaveBeenCalledTimes(1);
  release();
  expect(await result).toBe("answer");
  expect(mocks.write).toHaveBeenCalledTimes(2);
  expect(mocks.spawn.mock.calls[0][2]).toEqual(
    expect.arrayContaining([
      "--resume",
      "chief-original",
      "--strict-mcp-config",
      "--permission-mode",
      "plan",
    ]),
  );
});
it("does not accept an ordinary or foreign-thread result as compaction proof", async () => {
  for (const foreign of [false, true]) {
    mocks.write.mockClear();
    const receipt = vi.fn(async () => undefined);
    const result = runClaudeTextPrompt({
      cwd: "/chief",
      prompt: "never send",
      intent: "plan",
      ephemeral: false,
      threadId: "chief-original",
      compactBefore: true,
      onCompacted: receipt,
    });
    const rejected = expect(result).rejects.toThrow("compaction");
    await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
    const emit = [...mocks.callbacks.values()][0];
    if (foreign)
      emit(
        JSON.stringify({ type: "system", subtype: "compact_boundary", session_id: "wrong-thread" }),
      );
    emit(
      JSON.stringify({
        type: "result",
        subtype: "success",
        session_id: "chief-original",
        is_error: false,
      }),
    );
    await rejected;
    expect(receipt).not.toHaveBeenCalled();
    expect(mocks.write).toHaveBeenCalledTimes(1);
  }
});
it("cancels compaction without starting the next reasoning turn", async () => {
  const controller = new AbortController(),
    receipt = vi.fn(async () => undefined);
  const result = runClaudeTextPrompt({
    cwd: "/chief",
    prompt: "never send",
    ephemeral: false,
    threadId: "chief-original",
    compactBefore: true,
    onCompacted: receipt,
    signal: controller.signal,
  });
  const rejected = expect(result).rejects.toThrow("cancelled");
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
  controller.abort();
  await rejected;
  expect(receipt).not.toHaveBeenCalled();
  expect(mocks.write).toHaveBeenCalledTimes(1);
});
it("does not reason when the completed compaction receipt cannot be saved", async () => {
  const result = runClaudeTextPrompt({
    cwd: "/chief",
    prompt: "never send",
    ephemeral: false,
    threadId: "chief-original",
    compactBefore: true,
    onCompacted: async () => {
      throw new Error("receipt disk full");
    },
  });
  const rejected = expect(result).rejects.toThrow("receipt disk full");
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
  const emit = [...mocks.callbacks.values()][0];
  emit(
    JSON.stringify({ type: "system", subtype: "compact_boundary", session_id: "chief-original" }),
  );
  emit(
    JSON.stringify({
      type: "result",
      subtype: "success",
      session_id: "chief-original",
      is_error: false,
    }),
  );
  await rejected;
  expect(mocks.write).toHaveBeenCalledTimes(1);
});
it("requires explicit same-thread successful result metadata after the compact boundary", async () => {
  for (const result of [
    { type: "result", subtype: "success", is_error: false },
    { type: "result", session_id: "chief-original", is_error: false },
    { type: "result", session_id: "chief-original", errors: ["cancelled"] },
    { type: "result", session_id: "chief-original", terminal_reason: "aborted_streaming" },
    { type: "result", session_id: "foreign", subtype: "success", is_error: false },
  ]) {
    mocks.write.mockClear();
    const receipt = vi.fn(async () => undefined),
      pending = runClaudeTextPrompt({
        cwd: "/chief",
        prompt: "never send",
        ephemeral: false,
        threadId: "chief-original",
        compactBefore: true,
        onCompacted: receipt,
      });
    const rejected = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
    const emit = [...mocks.callbacks.values()][0];
    emit(
      JSON.stringify({ type: "system", subtype: "compact_boundary", session_id: "chief-original" }),
    );
    emit(JSON.stringify(result));
    await rejected;
    expect(receipt).not.toHaveBeenCalled();
    expect(mocks.write).toHaveBeenCalledTimes(1);
  }
});

it("retains a separate isolated provider transcript and resumes only its saved identity", async () => {
  let id = "";
  const save = vi.fn(async (value: string) => {
    id = value;
  });
  await runClaudeTextPrompt({
    cwd: "/chief",
    prompt: "first",
    intent: "plan",
    ephemeral: false,
    onThreadId: save,
  });
  expect(id).toMatch(/^[\da-f-]{36}$/);
  const first = mocks.spawn.mock.calls[0][2] as string[];
  expect(first).toEqual(
    expect.arrayContaining([
      "--session-id",
      id,
      "--strict-mcp-config",
      "--permission-mode",
      "plan",
    ]),
  );
  expect(first).not.toContain("--no-session-persistence");
  expect(JSON.parse(first[first.indexOf("--settings") + 1]).disableAllHooks).toBe(true);
  await runClaudeTextPrompt({
    cwd: "/chief",
    prompt: "next",
    intent: "plan",
    ephemeral: false,
    threadId: id,
    onThreadId: save,
  });
  expect(mocks.spawn.mock.calls[1][2]).toEqual(expect.arrayContaining(["--resume", id]));
  expect(save).toHaveBeenCalledTimes(2);
});

it("awaits the durable provider identity before any prompt or process is started", async () => {
  await expect(
    runClaudeTextPrompt({
      cwd: "/chief",
      prompt: "unsafe without receipt",
      ephemeral: false,
      onThreadId: async () => {
        throw new Error("disk full");
      },
    }),
  ).rejects.toThrow("disk full");
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.write).not.toHaveBeenCalled();
});

it("keeps Claude raw text writes and final cleanup on the original construction", async () => {
  expect(
    await runClaudeTextPrompt({ cwd: "/repo", model: "claude-haiku-4-5", prompt: "hello" }),
  ).toBe("answer");
  const child = processConstructions.created[0];
  expect(processConstructions.operations.find((entry) => entry.kind === "spawn")?.handle).toBe(
    child,
  );
  expect(
    processConstructions.operations
      .filter((entry) => entry.kind === "write")
      .every((entry) => entry.handle === child),
  ).toBe(true);
  expect(
    processConstructions.operations
      .filter((entry) => entry.kind === "kill")
      .every((entry) => entry.handle === child),
  ).toBe(true);
});

it("retires a setup stopped during binary resolution without spawning it or retargeting the next run", async () => {
  let release!: (binary: { path: string }) => void;
  mocks.resolve.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const first = runClaudeTextPrompt({ cwd: "/repo", model: "claude-haiku-4-5", prompt: "old" });
  const rejected = expect(first).rejects.toThrow("stopped");
  await vi.waitFor(() => expect(typeof release).toBe("function"));
  const original = processConstructions.created[0];
  await stopClaudeTextPrompt();
  release({ path: "/fake/claude" });
  await rejected;
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(
    processConstructions.operations
      .filter((entry) => entry.kind === "kill")
      .every((entry) => entry.handle === original),
  ).toBe(true);
  expect(
    await runClaudeTextPrompt({ cwd: "/repo", model: "claude-haiku-4-5", prompt: "new" }),
  ).toBe("answer");
  const replacement = processConstructions.created[1];
  expect(replacement).not.toBe(original);
  expect(processConstructions.operations.find((entry) => entry.kind === "spawn")?.handle).toBe(
    replacement,
  );
  expect(
    processConstructions.operations
      .filter((entry) => entry.kind === "write")
      .every((entry) => entry.handle === replacement),
  ).toBe(true);
});

it("parses brace-heavy utility tool deltas once without changing original utility callbacks", async () => {
  mocks.hold = true;
  const events: Array<{ type: string; callId?: string }> = [];
  const pending = runClaudeTextPrompt({
    cwd: "/chief",
    prompt: "inspect",
    maxOutputChars: 1000,
    onEvent: (event) => events.push(event),
  });
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
  const line = [...mocks.callbacks.values()][0];
  const emit = (event: Record<string, unknown>) => line(JSON.stringify(event));
  emit({
    type: "stream_event",
    event: {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "utility-tool", name: "Write", input: {} },
    },
  });
  const parse = vi.spyOn(JSON, "parse");
  try {
    const delta = (partial_json: string) =>
      emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json },
        },
      });
    delta('{"file_path":"a.ts","content":"');
    for (let index = 0; index < 500; index++) delta("}".repeat(20));
    expect(events.filter((event) => event.type === "tool.updated")).toHaveLength(0);
    delta('"}');
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "utility-tool"),
    ).toHaveLength(1);
    expect(
      parse.mock.calls.filter(([text]) =>
        String(text).startsWith('{"file_path":"a.ts","content":"'),
      ),
    ).toHaveLength(1);
  } finally {
    parse.mockRestore();
  }
  emit({ type: "assistant", message: { content: [{ type: "text", text: "done" }] } });
  emit({ type: "result", subtype: "success", is_error: false });
  await expect(pending).resolves.toBe("done");
});

it("gives a read-only run only the reading tools, in its own process", async () => {
  const input = { cwd: "/repo", prompt: "Why?", model: "sonnet", intent: "plan" as const };
  await runClaudeTextPrompt(input);
  await runClaudeTextPrompt({ ...input, modelSettings: { nativeTools: "read-only" } });

  // The warm process of the first prompt still has those tools, so it must not be reused.
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  const [ordinary, readOnly] = mocks.spawn.mock.calls.map((call) => call[2] as string[]);
  expect(ordinary).not.toContain("--disallowedTools");
  expect(ordinary).not.toContain("--tools");
  expect(readOnly).toContain("--disallowedTools");
  for (const tool of ["Bash", "PowerShell", "Edit", "Write", "Workflow"])
    expect(readOnly).toContain(tool);
  // Exactly these, so a tool that a later CLI adds stays out too.
  const tools = readOnly.indexOf("--tools");
  expect(readOnly[tools + 1]).toBe("Read,Grep,Glob");
  // The option takes several values, so the next argument must be another option.
  expect(readOnly[tools + 2]).toMatch(/^--/);
  expect(readOnly.filter((arg) => arg === "--tools")).toHaveLength(1);
  expect(readOnly).toContain("--strict-mcp-config");
  expect(readOnly[readOnly.indexOf("--mcp-config") + 1]).toBe('{"mcpServers":{}}');
  expect(readOnly).not.toContain("--allowedTools");
});

it("starts a run that only decides without any tool or plan mode, in its own process", async () => {
  const input = { cwd: "/repo", prompt: "Next step?", model: "sonnet" };
  await runClaudeTextPrompt(input);
  await runClaudeTextPrompt({ ...input, noNativeTools: true });

  // The first process still has tools, so it must not be reused.
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  const args = mocks.spawn.mock.calls[1][2] as string[];
  expect(args).toEqual(expect.arrayContaining(["--tools=", "--no-chrome", "--strict-mcp-config"]));
  // Said outright, because the owner's own Claude settings can make plan mode the default.
  expect(args[args.indexOf("--permission-mode") + 1]).toBe("default");
  // Coding notes and skills would compete with the caller's contract.
  expect(args).toContain("--disable-slash-commands");
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
  expect(settings.claudeMdExcludes).toContain("**/CLAUDE.md");
  expect(settings.env).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
});

it("writes no prompt when it is stopped while Claude starts", async () => {
  const controller = new AbortController();
  mocks.resolve.mockImplementation(async () => {
    controller.abort();
    return { path: "/fake/claude" };
  });
  await expect(
    runClaudeTextPrompt({ cwd: "/repo", prompt: "Never sent", signal: controller.signal }),
  ).rejects.toThrow();
  expect(mocks.resolve).toHaveBeenCalled();
  expect(mocks.write).not.toHaveBeenCalled();
});

it("says why when the CLI refuses the read-only limit, and never runs without it", async () => {
  mocks.hold = true;
  const pending = runClaudeTextPrompt({
    cwd: "/repo",
    prompt: "Why?",
    model: "sonnet",
    intent: "plan",
    modelSettings: { nativeTools: "read-only" },
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledOnce());
  const child = mocks.write.mock.calls[0]![0] as string;
  mocks.stderr.get(child)!("error: unknown option '--tools'");
  mocks.exits.get(child)!(1);

  const error = await pending;
  expect(error).toBeInstanceOf(ReadOnlyUnsupportedError);
  expect((error as Error).message).toContain("Update Claude Code");
  expect(mocks.spawn).toHaveBeenCalledOnce();
});

it("runs an untrusted-checkout prompt in its own process beside a busy shared one", async () => {
  mocks.hold = true;
  const shared = runClaudeTextPrompt({ cwd: "/project", prompt: "Long helper" }).catch(
    (error: unknown) => error,
  );
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledOnce());
  mocks.hold = false;
  await expect(
    runClaudeTextPrompt({
      cwd: "/guides/run/checkout",
      prompt: "Tour",
      intent: "plan",
      ephemeral: true,
      untrustedCwd: true,
      modelSettings: { nativeTools: "read-only" },
    }),
  ).resolves.toBe("answer");
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  const [sharedChild, , sharedArgs] = mocks.spawn.mock.calls[0]!;
  const [ownChild, , ownArgs, ownCwd] = mocks.spawn.mock.calls[1]!;
  expect(ownChild).not.toBe(sharedChild);
  expect(ownCwd).toBe("/guides/run/checkout");
  expect(ownArgs).toContain("--setting-sources=user");
  expect(ownArgs.slice(ownArgs.indexOf("--tools"), ownArgs.indexOf("--tools") + 2)).toEqual([
    "--tools",
    "Read,Grep,Glob",
  ]);
  expect(ownArgs).toEqual(expect.arrayContaining(["--permission-mode", "plan"]));
  expect(sharedArgs.some((arg: string) => arg.startsWith("--setting-sources"))).toBe(false);
  // Only the own process ended; the shared one still owns its turn.
  expect(mocks.kill).toHaveBeenCalledTimes(1);
  expect(mocks.kill.mock.calls[0]![0]).toBe(ownChild);
  await stopClaudeTextPrompt();
  expect(await shared).toBeInstanceOf(Error);
});

it("refuses an untrusted-checkout prompt on a saved thread", async () => {
  await expect(
    runClaudeTextPrompt({
      cwd: "/guides/run/checkout",
      prompt: "Tour",
      ephemeral: false,
      threadId: "t1",
      untrustedCwd: true,
      operationContext: undefined,
    }),
  ).rejects.toThrow("new ephemeral thread");
  expect(mocks.spawn).not.toHaveBeenCalled();
});

const step = (prompt: string, more: Record<string, unknown> = {}) =>
  runClaudeTextPrompt({
    cwd: "/repo",
    prompt,
    intent: "plan",
    ephemeral: true,
    conversationId: "operator",
    ...more,
  });
const written = () =>
  mocks.write.mock.calls.map(([child, line]) => ({ child, line: String(line) }));

it("keeps one process for the steps of a conversation while helper prompts come and go", async () => {
  await step("whole history", { maxOutputTokens: 9000 });
  await runClaudeTextPrompt({ cwd: "/repo", prompt: "Write a title", ephemeral: true });
  await step("whole history and more", {
    continuation: "only what is new",
    maxOutputTokens: 4000,
    previewImage: "iVBORw0KGgoAAAA",
  });
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  const [first, title, second] = written();
  expect(second.child).toBe(first.child);
  expect(title.child).not.toBe(first.child);
  expect(second.line).toContain("only what is new");
  expect(second.line).not.toContain("whole history");
  // A screenshot is a PNG; the provider refuses one that is labelled as a JPEG.
  expect(second.line).toContain('"media_type":"image/png"');
  expect(mocks.kill).toHaveBeenCalledTimes(1);
  await stopClaudeTextPrompt("operator");
  expect(mocks.kill).toHaveBeenLastCalledWith(first.child);
  expect(mocks.kill).toHaveBeenCalledTimes(2);
});

it("gives a conversation that lost its process the whole prompt again", async () => {
  await step("whole history");
  const [first] = written();
  mocks.exits.get(first.child as string)?.(1);
  await step("whole history and more", { continuation: "only what is new" });
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  expect(written()[1].line).toContain("whole history and more");
});

it("retires a conversation whose step was aborted", async () => {
  await step("whole history");
  mocks.hold = true;
  const controller = new AbortController();
  const pending = step("next", { continuation: "next", signal: controller.signal });
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(2));
  controller.abort();
  await rejected;
  expect(mocks.kill).toHaveBeenCalledWith(written()[0].child);
});
