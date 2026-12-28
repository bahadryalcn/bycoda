import { processConstructions } from "../processConstruction.testSupport";
import {
  nativeOutputFrame,
  captureNativeOutputEvent,
  getNativeOutputEventOrigin,
} from "../../core/nativeOutputDelivery.testSupport";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  request: vi.fn(),
  resolveBinary: vi.fn(),
  spawnChild: vi.fn(),
  execChild: vi.fn(),
  killChild: vi.fn(),
  acquireHarnessBridge: vi.fn(),
  inspectHarnessBinary: vi.fn(),
  frames: [] as Array<(record: Record<string, unknown>) => void>,
}));

beforeEach(() => processConstructions.reset());
vi.mock("../../core/child", () =>
  processConstructions.mock({
    killChild: mocks.killChild,
    resolveOmpBinary: mocks.resolveBinary,
    resolvePiBinary: mocks.resolveBinary,
    spawnChild: mocks.spawnChild,
    execChild: mocks.execChild,
    unwatchChild: vi.fn(),
    watchChild: vi.fn(),
    writeChild: vi.fn(),
    acquireHarnessBridge: mocks.acquireHarnessBridge,
    inspectHarnessBinary: mocks.inspectHarnessBinary,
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

    request = async (
      command: Record<string, unknown>,
      timeout?: number,
      consume?: (
        value: Record<string, unknown>,
        work: null,
      ) => Record<string, unknown> | Promise<Record<string, unknown>>,
    ) => {
      const value = await (timeout === undefined
        ? mocks.request(command)
        : mocks.request(command, timeout));
      return consume ? consume(value, null) : value;
    };
    assertProcess(handle: import("../../core/child").ChildProcessHandle): void {
      if (handle !== this.handle)
        throw new Error("Pi fixture client requires its original process");
    }
    withWriter(writer: import("../../core/child").ChildTurnWriter) {
      return processConstructions.view(this.handle, writer, {
        request: this.request.bind(this),
        cancelRequest: this.cancelRequest.bind(this),
      });
    }
    close = mocks.close;
    pushLine = vi.fn();
    cancelRequest = vi.fn();
  },
}));

import { compactPiContext, stopPiSession, sendPiTurn, cancelPiTurn, rewindPiLastTurn } from "./pi";
import type { HarnessEvent } from "../../core/types";
import { compactOmpContext, stopOmpSession } from "../omp/omp";
import {
  bindSession,
  cancelTurn,
  compactContext,
  forgetSession,
  sendTurn,
  stopSession,
} from "./piFamily";
import { OMP_FLAVOR, PI_FLAVOR } from "./piFlavor";
import { respondApproval } from "./piFamily";
import { writeChild } from "../../core/child";
import { withSkillPolicy } from "../../core/skillPolicy";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Pi live session", () => {
  beforeEach(() => {
    mocks.close.mockReset();
    mocks.request.mockReset();
    mocks.resolveBinary.mockReset();
    mocks.spawnChild.mockReset();
    mocks.execChild.mockReset();
    mocks.killChild.mockReset();
    mocks.frames.length = 0;
    mocks.resolveBinary.mockResolvedValue({ path: "/fake/pi" });
    mocks.inspectHarnessBinary.mockResolvedValue({ path: "/fake/pi", version: "18.2.1" });
    mocks.spawnChild.mockResolvedValue(undefined);
    mocks.killChild.mockResolvedValue(undefined);
    mocks.acquireHarnessBridge.mockResolvedValue(() => undefined);
    mocks.request.mockImplementation(async (command: Record<string, unknown>) => {
      if (command.type === "get_state") {
        return {
          data: {
            sessionId: "pi_session",
            model: { contextWindow: 200_000 },
          },
        };
      }
      if (command.type === "compact") {
        return { data: { estimatedTokensAfter: 32_000 } };
      }
      return { data: {} };
    });
  });

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "rebinds $label when owner instructions change",
    async (flavor) => {
      const sessionId = `instructions-${flavor.id}`;
      const input = {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        text: "Owner message",
        attachments: [],
        onEvent: () => undefined,
      };
      const promptCommands = () =>
        mocks.request.mock.calls
          .map(([command]) => command)
          .filter((command) => command.type === "prompt");
      for (const [index, launchInstructions] of [
        "First owner instruction.",
        "Updated owner instruction.",
      ].entries()) {
        const turn = sendTurn(flavor, { ...input, launchInstructions });
        await vi.waitFor(() => expect(promptCommands()).toHaveLength(index + 1));
        mocks.frames.at(-1)!({ type: "agent_end" });
        await turn;
      }
      expect(mocks.spawnChild).toHaveBeenCalledTimes(2);
      expect(mocks.spawnChild.mock.calls[1][2]).toEqual(
        expect.arrayContaining([
          flavor.resumeFlag,
          "pi_session",
          "--append-system-prompt",
          "Updated owner instruction.",
        ]),
      );
      expect(promptCommands().map((command) => command.message)).toEqual([
        "Owner message",
        "Owner message",
      ]);
      await forgetSession(flavor, sessionId);
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "creates and cold-resumes a $label delegate in its private directory",
    async (flavor) => {
      const sessionId = `private-${flavor.id}`;
      const input = {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        delegateHistoryDirectory: "/private/agent",
        onEvent: () => undefined,
      };
      await compactContext(flavor, input);
      expect(mocks.spawnChild.mock.calls[0][2]).toEqual(
        expect.arrayContaining(["--session-dir", "/private/agent"]),
      );
      expect(mocks.spawnChild.mock.calls[0][2]).not.toContain(flavor.resumeFlag);
      await forgetSession(flavor, sessionId);
      bindSession(flavor, sessionId, "pi_session", "/repo");
      await compactContext(flavor, input);
      expect(mocks.spawnChild.mock.calls[1][2]).toEqual(
        expect.arrayContaining([
          "--session-dir",
          "/private/agent",
          flavor.resumeFlag,
          "pi_session",
        ]),
      );
      expect(mocks.spawnChild.mock.calls[1][3]).toBe("/repo");
      await forgetSession(flavor, sessionId);
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "refuses a replacement for a missing private $label session",
    async (flavor) => {
      const sessionId = `private-missing-${flavor.id}`;
      bindSession(flavor, sessionId, "missing-session", "/repo");
      mocks.request.mockRejectedValueOnce(new Error("Missing private session"));
      await expect(
        compactContext(flavor, {
          sessionId,
          cwd: "/repo",
          model: `${flavor.id}:default`,
          runtimeMode: "supervised",
          delegateHistoryDirectory: "/private/agent",
          onEvent: () => undefined,
        }),
      ).rejects.toThrow("Missing private session");
      expect(mocks.spawnChild).toHaveBeenCalledOnce();
      await forgetSession(flavor, sessionId);
    },
  );

  it("rejects history that a provider opens outside the requested directory", async () => {
    mocks.request.mockResolvedValueOnce({
      data: { sessionId: "pi_session", sessionFile: "/shared/history/pi_session.jsonl" },
    });
    await expect(
      compactPiContext({
        sessionId: "private-escaped-path",
        cwd: "/repo",
        model: "pi:default",
        runtimeMode: "supervised",
        delegateHistoryDirectory: "/private/agent",
        onEvent: () => undefined,
      }),
    ).rejects.toThrow("outside the delegated history directory");
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("rejects an older Pi before starting a process or sending a prompt", async () => {
    mocks.execChild.mockResolvedValue("--no-tools --no-extensions --help");
    await expect(
      sendPiTurn({
        sessionId: "pi-chat-old",
        cwd: "/scratch/run",
        model: "pi:default",
        runtimeMode: "supervised",
        text: "test",
        attachments: [],
        modelSettings: { leanContext: "on" },
        onEvent: () => undefined,
      }),
    ).rejects.toThrow("cannot enforce chat-only");
    expect(mocks.execChild).toHaveBeenCalledWith(
      "/fake/pi",
      ["--no-extensions", "--no-mcp", "--no-approve", "--help"],
      "/scratch/run",
      "pi",
      null,
      "utility",
    );
    expect(mocks.spawnChild).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("keeps scratch restrictions when resuming and never retries unrestricted", async () => {
    mocks.execChild.mockResolvedValue(
      "--no-tools --no-extensions --no-mcp --no-skills --no-prompt-templates --no-context-files --no-approve --system-prompt --session-dir --session",
    );
    bindSession(PI_FLAVOR, "pi-chat-resume", "native-session", "/scratch/run");
    mocks.request.mockRejectedValueOnce(new Error("Resume failed"));
    await expect(
      compactContext(PI_FLAVOR, {
        sessionId: "pi-chat-resume",
        cwd: "/scratch/run",
        model: "pi:default",
        runtimeMode: "supervised",
        modelSettings: { leanContext: "on" },
        onEvent: () => undefined,
      }),
    ).rejects.toThrow("Resume failed");
    expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
    expect(mocks.spawnChild.mock.calls[0][2]).toEqual(
      expect.arrayContaining([
        "--no-tools",
        "--no-mcp",
        "--session",
        "native-session",
        "--session-dir",
        "/scratch/run/.bycoda-pi-sessions",
      ]),
    );
    expect(mocks.spawnChild.mock.calls[0][3]).toBe("/scratch/run");
  });

  it("starts a fresh tool-free Pi session in scratch before prompting", async () => {
    mocks.execChild.mockResolvedValue(
      "--no-tools --no-extensions --no-mcp --no-skills --no-prompt-templates --no-context-files --no-approve --system-prompt --session-dir --session",
    );
    const turn = sendPiTurn({
      sessionId: "pi-chat-fresh",
      cwd: "/scratch/fresh",
      model: "pi:default",
      runtimeMode: "supervised",
      text: "discuss",
      attachments: [],
      modelSettings: { leanContext: "on" },
      onEvent: () => undefined,
    });
    await vi.waitFor(() =>
      expect(mocks.request.mock.calls.some(([command]) => command.type === "prompt")).toBe(true),
    );
    expect(mocks.spawnChild.mock.calls[0][2]).toEqual(
      expect.arrayContaining([
        "--no-tools",
        "--no-extensions",
        "--no-mcp",
        "--session-dir",
        "/scratch/fresh/.bycoda-pi-sessions",
      ]),
    );
    expect(mocks.spawnChild.mock.calls[0][3]).toBe("/scratch/fresh");
    mocks.frames.at(-1)!({ type: "agent_end" });
    await turn;
    await stopPiSession("pi-chat-fresh");
  });

  it("applies omp compaction per session and resumes without an override on Default", async () => {
    const sessionId = "omp-compact-defaults";
    for (const [index, autoCompact] of ["off", "on", "default"].entries()) {
      mocks.request.mockClear();
      const done = sendTurn(OMP_FLAVOR, {
        sessionId,
        cwd: "/repo",
        model: "omp:default",
        runtimeMode: "supervised",
        text: "test",
        attachments: [],
        modelSettings: { autoCompact },
        onEvent: () => undefined,
      });
      await vi.waitFor(() =>
        expect(mocks.request.mock.calls.some(([command]) => command.type === "prompt")).toBe(true),
      );
      if (autoCompact === "default") {
        expect(mocks.request).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: "set_auto_compaction" }),
        );
      } else {
        expect(mocks.request).toHaveBeenCalledWith({
          type: "set_auto_compaction",
          enabled: autoCompact === "on",
        });
      }
      expect(mocks.spawnChild).toHaveBeenCalledTimes(index + 1);
      if (index)
        expect(mocks.spawnChild.mock.calls.at(-1)?.[2]).toEqual(
          expect.arrayContaining(["--resume", "pi_session"]),
        );
      mocks.frames.at(-1)!({ type: "agent_end" });
      await done;
    }
    await stopOmpSession(sessionId);
  });

  it("refuses omp versions that would change the global compaction profile", async () => {
    mocks.inspectHarnessBinary.mockResolvedValue({ version: "18.2.0" });
    await expect(
      sendTurn(OMP_FLAVOR, {
        sessionId: "omp-compact-old",
        cwd: "/repo",
        model: "omp:default",
        runtimeMode: "supervised",
        text: "test",
        attachments: [],
        modelSettings: { autoCompact: "off" },
        onEvent: () => undefined,
      }),
    ).rejects.toThrow("omp 18.2.1 or newer");
    expect(mocks.spawnChild).not.toHaveBeenCalled();
  });

  it("keeps the original omp conversation when applying compaction settings fails", async () => {
    const sessionId = "omp-compact-failed-resume";
    const base = {
      sessionId,
      cwd: "/repo",
      model: "omp:default",
      runtimeMode: "supervised" as const,
      text: "test",
      attachments: [],
      onEvent: () => undefined,
    };
    const first = sendTurn(OMP_FLAVOR, base);
    await vi.waitFor(() =>
      expect(mocks.request.mock.calls.some(([command]) => command.type === "prompt")).toBe(true),
    );
    mocks.frames.at(-1)!({ type: "agent_end" });
    await first;
    const originalRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (command: Record<string, unknown>) => {
      if (command.type === "set_auto_compaction") throw new Error("RPC failed");
      return originalRequest(command);
    });
    await expect(
      sendTurn(OMP_FLAVOR, { ...base, modelSettings: { autoCompact: "off" } }),
    ).rejects.toThrow("Could not apply session auto-compaction settings");
    expect(mocks.spawnChild).toHaveBeenCalledTimes(2);
    expect(mocks.spawnChild.mock.calls.at(-1)?.[2]).toEqual(
      expect.arrayContaining(["--resume", "pi_session"]),
    );
    mocks.request.mockImplementation(originalRequest);
    const retry = sendTurn(OMP_FLAVOR, base);
    await vi.waitFor(() => expect(mocks.spawnChild).toHaveBeenCalledTimes(3));
    expect(mocks.spawnChild.mock.calls.at(-1)?.[2]).toEqual(
      expect.arrayContaining(["--resume", "pi_session"]),
    );
    await vi.waitFor(() => expect(mocks.frames).toHaveLength(3));
    mocks.frames.at(-1)!({ type: "agent_end" });
    await retry;
    await stopOmpSession(sessionId);
  });

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "%s keeps active A's callback and process while changed-cwd/planning B is queued and cancelled",
    async (flavor) => {
      const sessionId = `${flavor.id}-queued-source-policy`;
      const aEvents: HarnessEvent[] = [],
        bEvents: HarnessEvent[] = [],
        cEvents: HarnessEvent[] = [];
      const base = {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        text: "A",
        attachments: [],
      };
      const a = sendTurn(flavor, { ...base, onEvent: (event) => aEvents.push(event) });
      await vi.waitFor(() =>
        expect(
          mocks.request.mock.calls.filter(([command]) => command.type === "prompt"),
        ).toHaveLength(1),
      );
      const physical = processConstructions.created.find(
        (handle) => handle.sessionId === sessionId,
      )!;
      const frame = mocks.frames.at(-1)!;
      const bOperation = Object.freeze({});
      const selected = deferred<void>();
      const b = sendTurn(flavor, {
        ...base,
        cwd: "/other-repo",
        intent: "plan",
        runtimeMode: "full-access",
        text: "never B",
        operationContext: Object.freeze({ operation: bOperation }),
        onOriginalProcess: () => selected.resolve(undefined),
        onEvent: (event) => bEvents.push(event),
      });
      const outcome = b.catch((error: unknown) => error);
      await selected.promise;
      expect(mocks.killChild).not.toHaveBeenCalled();
      expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
      frame({ type: "message_update", usage: { totalTokens: 12345 } });
      expect(aEvents).toContainEqual(expect.objectContaining({ type: "context", used: 12345 }));
      expect(bEvents).toEqual([]);
      await cancelTurn(
        flavor,
        sessionId,
        Object.freeze({ operation: bOperation, originalProcesses: Object.freeze([physical]) }),
      );
      frame({ type: "agent_end" });
      await a;
      expect(String(await outcome)).toContain("cancelled");
      expect(bEvents).toEqual([]);
      expect(mocks.killChild).not.toHaveBeenCalled();
      const c = sendTurn(flavor, {
        ...base,
        cwd: "/other-repo",
        intent: "plan",
        runtimeMode: "full-access",
        text: "fresh C",
        onEvent: (event) => cEvents.push(event),
      });
      await vi.waitFor(() =>
        expect(
          mocks.request.mock.calls.filter(([command]) => command.type === "prompt"),
        ).toHaveLength(2),
      );
      const cFrame = mocks.frames.at(-1)!;
      cFrame({ type: "message_update", usage: { totalTokens: 23456 } });
      expect(cEvents).toContainEqual(expect.objectContaining({ type: "context", used: 23456 }));
      cFrame({ type: "agent_end" });
      await c;
      expect(mocks.spawnChild).toHaveBeenCalledTimes(2);
      const constructions = processConstructions.created.filter(
        (handle) => handle.sessionId === sessionId,
      );
      expect(constructions).toHaveLength(2);
      expect(constructions[0]).toBe(physical);
      expect(constructions[1]).not.toBe(physical);
      expect(
        processConstructions.operations
          .filter((operation) => operation.kind === "kill")
          .map((operation) => operation.handle),
      ).toContain(physical);
      await stopSession(flavor, sessionId);
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "%s reports the primary error and retries a failed cleanup when binary resolution fails before Live publication",
    async (flavor) => {
      const primary = new Error("Original binary resolution failed");
      const cleanup = new Error("Original physical construction retirement unknown");
      mocks.resolveBinary.mockRejectedValueOnce(primary);
      mocks.killChild.mockRejectedValueOnce(cleanup);
      const input = {
        sessionId: `${flavor.id}-retirement-binary-original`,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        onEvent: () => undefined,
      };
      const failed = await compactContext(flavor, input).catch((error: unknown) => error);
      expect(failed).toBe(primary);
      const original = processConstructions.created.find(
        (handle) => handle.sessionId === input.sessionId,
      )!;
      expect(original).toBeDefined();
      expect(
        processConstructions.operations.filter((op) => op.kind === "spawn" || op.kind === "client"),
      ).toHaveLength(0);
      expect(
        processConstructions.operations.filter((op) => op.kind === "kill").map((op) => op.handle),
      ).toEqual([original]);
      // Stop retries the retained physical construction.
      await expect(stopSession(flavor, input.sessionId)).resolves.toBeUndefined();
      expect(mocks.resolveBinary).toHaveBeenCalledTimes(1);
      expect(mocks.killChild).toHaveBeenCalledTimes(2);
      const other = { ...input, sessionId: `${input.sessionId}-unrelated` };
      await compactContext(flavor, other);
      const fresh = processConstructions.created.find(
        (handle) => handle.sessionId === other.sessionId,
      )!;
      expect(
        processConstructions.operations.filter((op) => op.kind === "spawn").map((op) => op.handle),
      ).toEqual([fresh]);
      await stopSession(flavor, other.sessionId);
      expect(
        processConstructions.operations.filter((op) => op.kind === "kill").map((op) => op.handle),
      ).toEqual([original, original, fresh]);
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "keeps %s approval decisions bound through a replacement Live and reused UI ID",
    async (flavor) => {
      let previous: Extract<HarnessEvent, { type: "approval.requested" }> | undefined;
      const sessionId = `${flavor.id}-approval-occurrence`;
      vi.mocked(writeChild).mockResolvedValue(undefined);
      for (let generation = 0; generation < 2; generation++) {
        mocks.request.mockClear();
        vi.mocked(writeChild).mockClear();
        const events: HarnessEvent[] = [];
        const done = sendTurn(flavor, {
          sessionId,
          cwd: "/repo",
          model: `${flavor.id}:default`,
          runtimeMode: "supervised",
          text: "hi",
          attachments: [],
          onEvent: (event) => events.push(event),
        });
        await vi.waitFor(() =>
          expect(mocks.request.mock.calls.some(([command]) => command.type === "prompt")).toBe(
            true,
          ),
        );
        const construction = processConstructions.created.filter(
          (handle) => handle.sessionId === sessionId,
        )[generation]!;
        expect(construction).toBeDefined();
        for (const kind of ["client", "watch", "spawn"] as const) {
          expect(
            processConstructions.operations
              .filter((operation) => operation.kind === kind)
              .map((operation) => operation.handle),
          ).toContain(construction);
        }
        const frame = mocks.frames.at(-1)!;
        frame({
          type: "extension_ui_request",
          id: "reused-confirm",
          method: "confirm",
          title: "Continue?",
          message: "Original request",
        });
        await vi.waitFor(() =>
          expect(events.some((event) => event.type === "approval.requested")).toBe(true),
        );
        const asked = events.find(
          (event): event is Extract<HarnessEvent, { type: "approval.requested" }> =>
            event.type === "approval.requested",
        )!;
        respondApproval(flavor, sessionId, asked.requestId, "allow");
        if (previous) {
          expect(asked.requestId).toBe(previous.requestId);
          expect(asked.occurrenceId).not.toBe(previous.occurrenceId);
          respondApproval(flavor, sessionId, asked.requestId, "allow", previous.occurrenceId);
        }
        await Promise.resolve();
        expect(writeChild).not.toHaveBeenCalled();
        respondApproval(flavor, sessionId, asked.requestId, "deny", asked.occurrenceId);
        await vi.waitFor(() => expect(writeChild).toHaveBeenCalledTimes(1));
        expect(vi.mocked(writeChild).mock.calls[0][0]).toBe(construction);
        expect(events).toContainEqual({
          type: "approval.resolved",
          requestId: asked.requestId,
          occurrenceId: asked.occurrenceId,
          decision: "deny",
        });
        respondApproval(flavor, sessionId, asked.requestId, "allow", asked.occurrenceId);
        await Promise.resolve();
        expect(writeChild).toHaveBeenCalledTimes(1);
        previous = asked;
        frame({ type: "agent_end" });
        await done;
        await stopSession(flavor, sessionId);
        expect(
          processConstructions.operations.filter((operation) => operation.kind === "kill").at(-1)
            ?.handle,
        ).toBe(construction);
      }
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "holds %s agent-end continuation until the actual stats read ends",
    async (flavor) => {
      const sessionId = flavor.id + "-causal-end";
      const events: HarnessEvent[] = [];
      const original = mocks.request.getMockImplementation()!;
      let release!: (value: Record<string, unknown>) => void;
      mocks.request.mockImplementation((command, ...args) =>
        command.type === "get_session_stats"
          ? new Promise((resolve) => {
              release = resolve;
            })
          : original(command, ...args),
      );
      const done = sendTurn(flavor, {
        sessionId,
        cwd: "/repo",
        model: flavor.id + ":default",
        runtimeMode: "supervised",
        text: "hi",
        attachments: [],
        onEvent: (event) => {
          captureNativeOutputEvent(sessionId, event);
          events.push(event);
        },
      });
      await vi.waitFor(() =>
        expect(mocks.request.mock.calls.some(([command]) => command.type === "prompt")).toBe(true),
      );
      const frame = { type: "agent_end" };
      const inspect = nativeOutputFrame(sessionId, JSON.stringify(frame), () =>
        mocks.frames.at(-1)!(frame),
      );
      expect(inspect().pendingCausalWork).toBe(1);
      await vi.waitFor(() => expect(release).toBeDefined());
      expect(events.some((e) => e.type === "message.completed")).toBe(false);
      release({ data: {} });
      await done;
      const completed = events.find((e) => e.type === "message.completed")!;
      expect(getNativeOutputEventOrigin(completed)).not.toBeNull();
      expect(inspect().pendingCausalWork).toBe(0);
      await stopSession(flavor, sessionId);
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "cancels %s binary preparation before launch and preserves a replacement",
    async (flavor) => {
      const binary = deferred<{ path: string }>();
      mocks.resolveBinary.mockReturnValueOnce(binary.promise);
      const sessionId = `${flavor.id}-held-binary`;
      const events: HarnessEvent[] = [];
      const input = {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        onEvent: (event: HarnessEvent) => events.push(event),
      };
      const work = sendTurn(flavor, { ...input, text: "never sent", attachments: [] });
      const rejected = expect(work).rejects.toThrow("startup cancelled");
      await vi.waitFor(() => expect(mocks.resolveBinary).toHaveBeenCalledTimes(1));
      await stopSession(flavor, sessionId);
      await rejected; // Cancellation settles before the resolver is released.
      expect(mocks.spawnChild).not.toHaveBeenCalled();
      try {
        await compactContext(flavor, { ...input, onEvent: () => undefined });
        const kills = mocks.killChild.mock.calls.length;
        binary.resolve({ path: "/late/pi" });
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
        expect(mocks.killChild).toHaveBeenCalledTimes(kills);
        expect(events).toEqual([]);
        expect(mocks.request.mock.calls.some(([command]) => command.type === "prompt")).toBe(false);
      } finally {
        binary.resolve({ path: "/late/pi" });
        await stopSession(flavor, sessionId);
      }
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "cancels %s pending spawn without registering late state or killing its replacement",
    async (flavor) => {
      const launched = deferred<void>();
      mocks.spawnChild.mockReturnValueOnce(launched.promise);
      const sessionId = `${flavor.id}-held-spawn`;
      const events: HarnessEvent[] = [];
      const input = {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        onEvent: (event: HarnessEvent) => events.push(event),
      };
      const work = sendTurn(flavor, { ...input, text: "never sent", attachments: [] });
      const rejected = expect(work).rejects.toThrow("startup cancelled");
      await vi.waitFor(() => expect(mocks.spawnChild).toHaveBeenCalledTimes(1));
      await cancelTurn(flavor, sessionId);
      await rejected;
      try {
        await compactContext(flavor, { ...input, onEvent: () => undefined });
        const kills = mocks.killChild.mock.calls.length;
        launched.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.killChild).toHaveBeenCalledTimes(kills);
        expect(
          mocks.request.mock.calls.filter(([command]) => command.type === "get_state"),
        ).toHaveLength(1);
        expect(events).toEqual([]);
      } finally {
        launched.resolve();
        await stopSession(flavor, sessionId);
      }
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "cancels %s requests queued behind an earlier stop before preparation begins",
    async (flavor) => {
      const kill = deferred<void>();
      const killEntered = deferred<void>();
      const sessionId = `${flavor.id}-held-stop`;
      await compactContext(flavor, {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised",
        onEvent: () => undefined,
      });
      const original = processConstructions.created.find(
        (handle) => handle.sessionId === sessionId,
      )!;
      expect(
        processConstructions.operations
          .filter((operation) => operation.kind === "client")
          .map((operation) => operation.handle),
      ).toContain(original);
      mocks.resolveBinary.mockClear();
      mocks.spawnChild.mockClear();
      mocks.killChild.mockImplementationOnce(() => {
        killEntered.resolve();
        return kill.promise;
      });
      const firstStop = stopSession(flavor, sessionId);
      let firstStopped = false;
      void firstStop.then(() => {
        firstStopped = true;
      });
      const queuedOperation = Object.freeze({});
      const work = sendTurn(flavor, {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised",
        onEvent: () => undefined,
        text: "never sent",
        attachments: [],
        operationContext: Object.freeze({ operation: queuedOperation }),
      });
      const rejected = expect(work).rejects.toThrow(/cancelled/);
      // This source operation is queued before construction. Its own Stop closes
      // admission without creating a guessed B handle or retargeting A.
      await stopSession(flavor, sessionId, Object.freeze({ operation: queuedOperation }));
      const secondStop = stopSession(flavor, sessionId);
      let secondStopped = false;
      void secondStop.then(() => {
        secondStopped = true;
      });
      try {
        // Both broad Stops still join A's exact physical retirement. B's scoped
        // cancellation creates no process and cannot certify that A has closed.
        await killEntered.promise;
        await rejected;
        expect(
          processConstructions.created.filter((handle) => handle.sessionId === sessionId),
        ).toEqual([original]);
        expect(
          processConstructions.operations
            .filter((operation) => operation.kind === "kill")
            .map((operation) => operation.handle),
        ).toEqual([original]);
        expect(
          processConstructions.operations
            .filter((operation) => operation.kind === "client")
            .map((operation) => operation.handle),
        ).toEqual([original]);
        expect(firstStopped).toBe(false);
        expect(secondStopped).toBe(false);
        expect(mocks.resolveBinary).not.toHaveBeenCalled();
        expect(mocks.spawnChild).not.toHaveBeenCalled();
      } finally {
        kill.resolve();
        await Promise.all([firstStop, secondStop]);
      }
      expect(firstStopped).toBe(true);
      expect(secondStopped).toBe(true);
      expect(mocks.spawnChild).not.toHaveBeenCalled();
      expect(
        processConstructions.operations
          .filter((operation) => operation.kind === "kill")
          .map((operation) => operation.handle),
      ).toEqual([original]);
      // Only a later explicit owner intent may start after A has settled;
      // the cancelled queued B above must never become this fresh process.
      try {
        await compactContext(flavor, {
          sessionId,
          cwd: "/repo",
          model: `${flavor.id}:default`,
          runtimeMode: "supervised",
          onEvent: () => undefined,
        });
        const fresh = processConstructions.created
          .filter((handle) => handle.sessionId === sessionId)
          .at(-1)!;
        expect(fresh).not.toBe(original);
        expect(mocks.resolveBinary).toHaveBeenCalledTimes(1);
        expect(
          processConstructions.operations
            .filter((operation) => operation.kind === "spawn")
            .map((operation) => operation.handle),
        ).toEqual([original, fresh]);
      } finally {
        await stopSession(flavor, sessionId);
      }
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "shares one %s startup between concurrent same-session requests",
    async (flavor) => {
      const state = deferred<Record<string, unknown>>();
      mocks.request.mockReturnValueOnce(state.promise);
      const sessionId = `${flavor.id}-shared-startup`;
      const input = {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        onEvent: () => undefined,
      };
      const first = compactContext(flavor, input);
      const second = compactContext(flavor, input);
      await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
      expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
      state.resolve({ data: { sessionId: "shared-native" } });
      await Promise.all([first, second]);
      expect(
        mocks.request.mock.calls.filter(([command]) => command.type === "compact"),
      ).toHaveLength(2);
      await stopSession(flavor, sessionId);
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])(
    "does not restart a cancelled %s resume as a fresh session",
    async (flavor) => {
      const state = deferred<Record<string, unknown>>();
      mocks.request.mockReturnValueOnce(state.promise);
      const sessionId = `${flavor.id}-held-resume`;
      bindSession(flavor, sessionId, "resume-native", "/repo");
      const events: HarnessEvent[] = [];
      const input = {
        sessionId,
        cwd: "/repo",
        model: `${flavor.id}:default`,
        runtimeMode: "supervised" as const,
        onEvent: (event: HarnessEvent) => events.push(event),
      };
      const work = sendTurn(flavor, { ...input, text: "never sent", attachments: [] });
      const rejected = expect(work).rejects.toThrow("startup cancelled");
      await vi.waitFor(() =>
        expect(mocks.request).toHaveBeenCalledWith({ type: "get_state" }, 45_000),
      );
      await forgetSession(flavor, sessionId);
      await rejected;
      state.resolve({ data: { sessionId: "stale-resume" } });
      await Promise.resolve();
      expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
      expect(events).toEqual([]);
      await compactContext(flavor, input);
      expect(mocks.spawnChild).toHaveBeenCalledTimes(2);
      expect(mocks.spawnChild.mock.calls[0][2]).toContain(flavor.resumeFlag);
      expect(mocks.spawnChild.mock.calls[1][2]).not.toContain(flavor.resumeFlag);
      await stopSession(flavor, sessionId);
    },
  );

  it.each([PI_FLAVOR, OMP_FLAVOR])("retains genuine %s resume failure fallback", async (flavor) => {
    const sessionId = `${flavor.id}-resume-failure`;
    bindSession(flavor, sessionId, "invalid-resume", "/repo");
    mocks.request.mockRejectedValueOnce(new Error("Unknown native session"));
    await compactContext(flavor, {
      sessionId,
      cwd: "/repo",
      model: `${flavor.id}:default`,
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    expect(mocks.spawnChild).toHaveBeenCalledTimes(2);
    expect(mocks.spawnChild.mock.calls[0][2]).toContain(flavor.resumeFlag);
    expect(mocks.spawnChild.mock.calls[1][2]).not.toContain(flavor.resumeFlag);
    await stopSession(flavor, sessionId);
  });

  it("cancels Pi restricted skill preparation and its isolated probe", async () => {
    const catalog = deferred<Record<string, unknown>>();
    mocks.request.mockReturnValueOnce(catalog.promise);
    const sessionId = "pi-held-skills";
    const events: HarnessEvent[] = [];
    const work = sendTurn(PI_FLAVOR, {
      sessionId,
      cwd: "/repo",
      model: "pi:default",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
      text: "never sent",
      attachments: [],
      skillPolicy: { disabledNames: ["fixture-disabled"], disabledPaths: [] },
    });
    const rejected = expect(work).rejects.toThrow("startup cancelled");
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    const probe = mocks.spawnChild.mock.calls[0][0];
    expect(probe).toMatch(/^bycoda-pi-skills-/);
    const killed = deferred<void>();
    mocks.killChild.mockImplementation((id: string) =>
      id === probe ? killed.promise : Promise.resolve(),
    );
    let stopped = false;
    const stop = stopSession(PI_FLAVOR, sessionId).then(() => {
      stopped = true;
    });
    try {
      await rejected;
      await vi.waitFor(() => expect(mocks.killChild).toHaveBeenCalledWith(probe));
      expect(stopped).toBe(false);
    } finally {
      killed.resolve();
      await stop;
    }
    catalog.resolve({ data: { commands: [] } });
    await Promise.resolve();
    expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
  });

  it("starts omp without asking for its catalog when no installed skill is off", async () => {
    const sessionId = "omp-restricted-skills";
    const base = {
      sessionId,
      cwd: "/repo",
      model: "omp:default",
      runtimeMode: "supervised" as const,
      attachments: [],
      onEvent: () => undefined,
    };
    const promptCommands = () =>
      mocks.request.mock.calls
        .map(([command]) => command)
        .filter((command) => command.type === "prompt");

    const restrictedInput = withSkillPolicy(
      "omp",
      { ...base, text: "Inspect the repo" },
      { disabledNames: ["good-css"], disabledPaths: ["/skills/claude-only/SKILL.md"] },
    );
    const first = sendTurn(OMP_FLAVOR, restrictedInput);
    await vi.waitFor(() => expect(promptCommands()).toHaveLength(1));
    mocks.frames.at(-1)!({ type: "agent_end" });
    await first;

    expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
    const [childId, , args] = mocks.spawnChild.mock.calls[0];
    expect(childId).toBe(sessionId);
    expect(args).not.toContain("--no-skills");
    expect(args).not.toContain("--skill");
    expect(
      mocks.request.mock.calls.some(
        ([command]) => command.type === "get_available_commands" || command.type === "get_commands",
      ),
    ).toBe(false);
    expect(promptCommands()[0].message).toContain('Disabled skill names: ["good-css"].');
    expect(promptCommands()[0].message).toContain(
      'Disabled skill paths: ["/skills/claude-only/SKILL.md"].',
    );

    // Changing skillPolicy reuses the live omp process and delivers updated instructions.
    const unrestrictedInput = withSkillPolicy(
      "omp",
      { ...base, text: "Continue" },
      { disabledNames: [], disabledPaths: [] },
    );
    const second = sendTurn(OMP_FLAVOR, unrestrictedInput);
    await vi.waitFor(() => expect(promptCommands()).toHaveLength(2));
    mocks.frames.at(-1)!({ type: "agent_end" });
    await second;

    expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
    expect(promptCommands()[1].message).toContain("replaces older bycoda restrictions");
    await forgetSession(OMP_FLAVOR, sessionId);
  });

  it("keeps a skill that is off out of omp's own list, and lists it again once it is on", async () => {
    const sessionId = "omp-disabled-skill";
    mocks.request.mockImplementation(async (command: Record<string, unknown>) =>
      command.type === "get_available_commands"
        ? {
            data: {
              commands: [
                { name: "security", source: "builtin" },
                { name: "skill:review", source: "skill" },
                { name: "skill:good-css", source: "skill" },
                { name: "skill:by-path", source: "skill" },
              ],
            },
          }
        : { data: { sessionId: "omp_session" } },
    );
    const promptCommands = () =>
      mocks.request.mock.calls
        .map(([command]) => command)
        .filter((command) => command.type === "prompt");
    const turn = async (text: string, disabledNames: string[], disabledPaths: string[]) => {
      const count = promptCommands().length;
      const sent = sendTurn(OMP_FLAVOR, {
        sessionId,
        cwd: "/repo",
        model: "omp:default",
        runtimeMode: "supervised",
        attachments: [],
        onEvent: () => undefined,
        text,
        installedSkills: [
          { name: "good-css", path: "/skills/good-css/SKILL.md" },
          { name: "by-path", path: "/skills/by-path/SKILL.md" },
        ],
        skillPolicy: { disabledNames, disabledPaths },
      });
      await vi.waitFor(() => expect(promptCommands()).toHaveLength(count + 1));
      for (const frame of mocks.frames) frame({ type: "agent_end" });
      await sent;
      return mocks.spawnChild.mock.calls.findLast(([id]) => id === sessionId)![2];
    };
    expect(await turn("First", ["good-css"], ["/skills/by-path/SKILL.md"])).toContain(
      "--skills=review",
    );
    expect((await turn("Second", [], [])).join(" ")).not.toContain("--skills");
    expect(mocks.spawnChild.mock.calls.filter(([id]) => id === sessionId)).toHaveLength(2);
    await forgetSession(OMP_FLAVOR, sessionId);
  });

  it("probes stock Pi skill paths, passes --no-skills and --skill, and rebinds on policy change", async () => {
    const sessionId = "pi-restricted-skills";
    mocks.request.mockImplementation(async (command: Record<string, unknown>) => {
      if (command.type === "get_commands") {
        return {
          data: {
            commands: [
              {
                source: "skill",
                name: "skill:good-css",
                sourceInfo: { path: "/skills/good-css/SKILL.md" },
              },
              {
                source: "skill",
                name: "skill:review",
                sourceInfo: { path: "/package/review/SKILL.md" },
              },
            ],
          },
        };
      }
      if (command.type === "get_state") {
        return { data: { sessionId: "pi_session", model: { contextWindow: 200_000 } } };
      }
      return { data: {} };
    });
    const base = {
      sessionId,
      cwd: "/repo",
      model: "pi:default",
      runtimeMode: "supervised" as const,
      text: "Check code",
      attachments: [],
      onEvent: () => undefined,
    };
    const promptCommands = () =>
      mocks.request.mock.calls
        .map(([command]) => command)
        .filter((command) => command.type === "prompt");

    const first = sendTurn(PI_FLAVOR, {
      ...base,
      skillPolicy: { disabledNames: ["good-css"], disabledPaths: [] },
    });
    await vi.waitFor(() => expect(promptCommands()).toHaveLength(1));
    // startLive creates the live PiRpc (index 0) before allowedPiSkillPaths creates the probe PiRpc (index 1).
    mocks.frames[0]!({ type: "agent_end" });
    await first;

    expect(mocks.spawnChild).toHaveBeenCalledTimes(2);
    expect(mocks.spawnChild.mock.calls[0][0]).toMatch(/^bycoda-pi-skills-/);
    expect(mocks.spawnChild.mock.calls[1][0]).toBe(sessionId);
    expect(mocks.spawnChild.mock.calls[1][2]).toEqual(
      expect.arrayContaining(["--no-skills", "--skill", "/package/review/SKILL.md"]),
    );
    expect(mocks.spawnChild.mock.calls[1][2]).not.toContain("/skills/good-css/SKILL.md");

    const second = sendTurn(PI_FLAVOR, {
      ...base,
      skillPolicy: { disabledNames: [], disabledPaths: [] },
    });
    await vi.waitFor(() => expect(promptCommands()).toHaveLength(2));
    mocks.frames.at(-1)!({ type: "agent_end" });
    await second;

    expect(mocks.spawnChild).toHaveBeenCalledTimes(3);
    expect(mocks.spawnChild.mock.calls[2][2]).toEqual(
      expect.arrayContaining(["--session", "pi_session"]),
    );
    expect(mocks.spawnChild.mock.calls[2][2]).not.toContain("--no-skills");
    expect(mocks.spawnChild.mock.calls[2][2]).not.toContain("--skill");
    await forgetSession(PI_FLAVOR, sessionId);
  });

  it("refuses stock Pi startup when get_commands omits skill paths under a skill policy", async () => {
    mocks.request.mockImplementation(async (command: Record<string, unknown>) => {
      if (command.type === "get_commands") {
        return {
          data: {
            commands: [{ source: "skill", name: "skill:review" }],
          },
        };
      }
      return { data: {} };
    });
    await expect(
      sendTurn(PI_FLAVOR, {
        sessionId: "pi-missing-skill-paths",
        cwd: "/repo",
        model: "pi:default",
        runtimeMode: "supervised",
        text: "Check code",
        attachments: [],
        onEvent: () => undefined,
        skillPolicy: { disabledNames: ["good-css"], disabledPaths: [] },
      }),
    ).rejects.toThrow("does not report skill paths");
    expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
    expect(mocks.spawnChild.mock.calls[0][0]).toMatch(/^bycoda-pi-skills-/);
  });

  it("does not reuse the old context window after an OMP provider config model change", async () => {
    const events: HarnessEvent[] = [];
    await compactOmpContext({
      sessionId: "pi-model-context",
      cwd: "/repo",
      model: "omp:default",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    expect(events).toContainEqual({ type: "context.compacted", used: 32_000, window: 200_000 });
    const frame = mocks.frames[0]!;
    frame({ type: "config_update", model: { provider: "new-provider", id: "new-model" } });
    frame({ type: "message_update", usage: { totalTokens: 100_000 } });
    expect(events.filter((event) => event.type === "context").at(-1)).toEqual({
      type: "context",
      used: 100_000,
    });
    frame({
      type: "config_update",
      model: { provider: "new-provider", id: "another-model", contextWindow: 400_000 },
    });
    frame({ type: "message_update", usage: { totalTokens: 100_000 } });
    expect(events.filter((event) => event.type === "context").at(-1)).toEqual({
      type: "context",
      used: 100_000,
      window: 400_000,
    });
    await stopOmpSession("pi-model-context");
  });

  it("publishes the resolved Pi default model for provider usage", async () => {
    mocks.request.mockImplementation(async (command: Record<string, unknown>) => {
      if (command.type === "get_state")
        return {
          data: {
            sessionId: "pi_default",
            model: { provider: "openai-codex", id: "gpt-5.4", contextWindow: 200_000 },
          },
        };
      return { data: {} };
    });
    const events: HarnessEvent[] = [];
    await compactPiContext({
      sessionId: "pi-default",
      cwd: "/repo",
      model: "pi:default",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    expect(events).toContainEqual({
      type: "session.configChanged",
      model: "pi:openai-codex/gpt-5.4",
    });
    await stopPiSession("pi-default");
  });

  it("does not publish an intermediate default when explicit model selection fails", async () => {
    mocks.request.mockImplementation(async (command: Record<string, unknown>) => {
      if (command.type === "get_state")
        return {
          data: {
            sessionId: "pi_explicit",
            model: { provider: "anthropic", id: "claude-sonnet-5", contextWindow: 200_000 },
          },
        };
      if (command.type === "set_model") throw new Error("Model unavailable");
      return { data: {} };
    });
    const events: HarnessEvent[] = [];
    await expect(
      compactPiContext({
        sessionId: "pi-explicit",
        cwd: "/repo",
        model: "pi:openai-codex/gpt-5.4",
        runtimeMode: "supervised",
        onEvent: (event) => events.push(event),
      }),
    ).rejects.toThrow("Model unavailable");
    expect(events.filter((event) => event.type === "session.configChanged")).toEqual([]);
    expect(mocks.request).toHaveBeenCalledWith({
      type: "set_model",
      provider: "openai-codex",
      modelId: "gpt-5.4",
    });
    await stopPiSession("pi-explicit");
  });

  it("uses the compact RPC command and publishes the post-compact estimate", async () => {
    const events: HarnessEvent[] = [];

    await compactPiContext({
      sessionId: "pi-compact",
      cwd: "/repo",
      model: "pi:default",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });

    expect(mocks.request).toHaveBeenCalledWith({ type: "compact" }, 30 * 60_000);
    expect(events).toContainEqual({
      type: "context.compacted",
      used: 32_000,
      window: 200_000,
    });
    await stopPiSession("pi-compact");
  });

  it("publishes readable Ponytail status and extension notifications", async () => {
    const events: HarnessEvent[] = [];
    await compactPiContext({
      sessionId: "pi-ansi",
      cwd: "/repo",
      model: "pi:default",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    const frame = mocks.frames[0]!;
    frame({
      type: "extension_ui_request",
      id: "ponytail-status",
      method: "setStatus",
      statusKey: "ponytail",
      statusText:
        "\u001b[38;5;241m○\u001b[39m \u001b[38;5;244mponytail:\u001b[39m \u001b[38;5;188m⚡ FULL\u001b[0m",
    });
    frame({
      type: "extension_ui_request",
      id: "plugin-notify",
      method: "notify",
      message: "\u001b[32mPlugin ready\u001b[0m",
    });
    frame({
      type: "extension_ui_request",
      id: "empty-status",
      method: "setStatus",
      statusText: "\u001b[0m",
    });
    expect(events.filter((event) => event.type === "status")).toEqual([
      { type: "status", key: "ponytail", text: "○ ponytail: ⚡ FULL" },
      { type: "status", text: "Plugin ready" },
    ]);
    await stopPiSession("pi-ansi");
  });

  it("publishes animated extension status as one keyed slot", async () => {
    const events: HarnessEvent[] = [];
    await compactPiContext({
      sessionId: "pi-caveman",
      cwd: "/repo",
      model: "pi:default",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    const frame = mocks.frames[0]!;
    for (const [id, statusText] of [
      ["frame-1", "⠋ \u001b[2mcaveman level: \u001b[0mULTRA"],
      ["frame-2", "⠙ \u001b[2mcaveman level: \u001b[0mULTRA"],
      ["clear", ""],
    ]) {
      frame({
        type: "extension_ui_request",
        id,
        method: "setStatus",
        statusKey: "caveman",
        statusText,
      });
    }
    expect(events.filter((event) => event.type === "status")).toEqual([
      { type: "status", key: "caveman", text: "⠋ caveman level: ULTRA" },
      { type: "status", key: "caveman", text: "⠙ caveman level: ULTRA" },
      { type: "status", key: "caveman", text: "" },
    ]);
    await stopPiSession("pi-caveman");
  });
  it.each(["normal", "cancel"])(
    "follows the compact %s result behind the active turn",
    async (action) => {
      const sessionId = `pi-queued-${action}`;
      const input = {
        sessionId,
        cwd: "/repo",
        model: "pi:default",
        runtimeMode: "supervised" as const,
        onEvent: () => undefined,
      };
      const turn = sendPiTurn({ ...input, text: "hi", attachments: [] });
      for (
        let i = 0;
        i < 30 && !mocks.request.mock.calls.some(([command]) => command.type === "prompt");
        i++
      )
        await new Promise((resolve) => setTimeout(resolve, 1));
      const compact = compactPiContext(input);
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (action === "cancel") await cancelPiTurn(sessionId);
      else mocks.frames[0]({ type: "agent_end" });
      await turn;
      await compact;
      expect(mocks.request.mock.calls.some(([command]) => command.type === "compact")).toBe(
        action === "normal",
      );
      // A new explicit request after an old cancellation is allowed.
      if (action === "cancel") {
        await compactPiContext(input);
        expect(
          mocks.request.mock.calls.filter(([command]) => command.type === "compact"),
        ).toHaveLength(1);
      }
      await stopPiSession(sessionId);
    },
  );

  it("rewind must not send a fork during cancellation", async () => {
    const input = {
      sessionId: "pi-rewind-cancel",
      cwd: "/repo",
      model: "pi:default",
      runtimeMode: "supervised" as const,
      onEvent: () => undefined,
    };
    await compactPiContext(input);
    let resolveMessages!: (value: unknown) => void;
    mocks.request.mockImplementation(async (command: Record<string, unknown>) => {
      if (command.type === "get_fork_messages")
        return await new Promise((resolve) => {
          resolveMessages = resolve;
        });
      return { data: {} };
    });
    const rewind = rewindPiLastTurn(input);
    const outcome = rewind.catch((error: Error) => error.message);
    for (let i = 0; i < 30 && !resolveMessages; i++)
      await new Promise((resolve) => setTimeout(resolve, 1));
    await cancelPiTurn(input.sessionId);
    resolveMessages({ data: { messages: [{ entryId: "msg", text: "hi" }] } });
    expect(await outcome).toContain("Edit cancelled");
    expect(mocks.request.mock.calls.some(([command]) => command.type === "fork")).toBe(false);
    await stopPiSession(input.sessionId);
  });
});
