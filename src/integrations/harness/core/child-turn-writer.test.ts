import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRunHandle, HostRunBinding } from "./hostRun";

const transport = vi.hoisted(() => ({ invoke: vi.fn(), bridge: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: transport.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("./socialBridge", () => ({
  socialBridge: transport.bridge,
  socialAcpServers: () => [],
  socialSpawnArgs: (_provider: unknown, args: string[]) => args,
}));
vi.mock("./runtimeLogsBridge", () => ({
  runtimeLogsBridge: async () => null,
  runtimeLogsAcpServers: () => [],
  runtimeLogsSpawnArgs: (_provider: unknown, args: string[]) => args,
}));
vi.mock("./conversationToolsBridge", () => ({
  conversationToolsBridge: async () => null,
  conversationToolsAcpServers: () => [],
  conversationToolsSpawnArgs: (_provider: unknown, args: string[]) => args,
}));

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.resetModules();
  transport.invoke.mockReset();
  transport.bridge.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
});

async function fixture() {
  // Actual Core clients and opaque handles; Native/Host effects are controlled replies.
  // This proves propagation/refusal, not the Rust command's physical/window checks.
  let next = 0;
  const construction = uuid(30);
  const processReceipt = {
    version: 1,
    backend: "host",
    sessionId: "physical#1",
    pid: 41,
    constructionId: construction,
  };
  const binding = (args: Record<string, unknown>) => {
    const control = args.controlTurn as { sessionId: string; turnId: string };
    return {
      version: 1,
      bindingId: uuid(100 + Number.parseInt(control.turnId.slice(-3), 16)),
      sessionId: control.sessionId,
      constructionId: args.constructionId,
      turnId: control.turnId,
    };
  };
  transport.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === "control_authorize_turn")
      return { version: 1, sessionId: args.sessionId, turnId: uuid(++next) };
    if (command === "harness_spawn") return { ...processReceipt, sessionId: args.sessionId };
    if (command === "harness_bind_turn") return binding(args);
    return undefined;
  });
  const core = await import("./child");
  // Providers run only behind a backend (the Host); the controlled transport stands in for it.
  core.configureChildBackend({ invoke: transport.invoke as never, listen: async () => () => {} });
  const controls = await import("./controlTurn");
  const a = await controls.beginNativeControlTurn("logical", "/project", false, transport.invoke);
  const process = core.createChildProcessHandle("physical#1", a);
  const spawn = () => core.spawnChild(process, "codex", [], "/project");
  const second = () =>
    controls.beginNativeControlTurn("logical", "/project", false, transport.invoke);
  const calls = (command: string) =>
    transport.invoke.mock.calls
      .filter(([name]) => name === command)
      .map(([, args]) => args as Record<string, unknown>);
  return {
    core,
    controls,
    a,
    process,
    spawn,
    second,
    calls,
    construction,
    processReceipt,
    binding,
  };
}

async function hostFixture() {
  const native = await fixture();
  // Controlled in-process Host authority, not a real execution grant. The
  // production Core must preserve these exact private objects without a DTO.
  const runs = new WeakMap<HostRunHandle, string>();
  const bindings = new WeakMap<HostRunBinding, HostRunHandle>();
  const births: HostRunHandle[] = [];
  const issuedBindings: HostRunBinding[] = [];
  const effects: string[] = [];
  let current: HostRunHandle | undefined;
  const mint = (logicalSession = "logical") => {
    const run = Object.freeze({}) as HostRunHandle;
    runs.set(run, logicalSession);
    return run;
  };
  const invoke = vi.fn();
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === "harness_spawn") {
      const run = args.hostRun as HostRunHandle;
      if (!runs.has(run)) throw new Error("Foreign Host run before spawn");
      births.push(run);
      return { ...native.processReceipt, backend: "host", sessionId: args.sessionId };
    }
    if (command === "harness_bind_host_run") {
      const run = args.hostRun as HostRunHandle;
      if (!runs.has(run)) throw new Error("Foreign Host run");
      if (runs.get(run) !== runs.get(births[0])) throw new Error("Host run source mismatch");
      if (args.sessionId !== "host-physical" || args.constructionId !== native.construction)
        throw new Error("Foreign Host construction");
      const binding = Object.freeze({}) as HostRunBinding;
      bindings.set(binding, run);
      issuedBindings.push(binding);
      current = run;
      return binding;
    }
    if (command === "harness_write_host_run") {
      const run = bindings.get(args.binding as HostRunBinding);
      if (!run || run !== current) throw new Error("Original Host run is closed");
      if (args.sessionId !== "host-physical" || args.constructionId !== native.construction)
        throw new Error("Foreign Host construction");
      effects.push(String(args.line));
      return;
    }
    if (command === "harness_write")
      throw new Error("No raw fallback in the enrolled Host fixture");
    return undefined;
  });
  native.core.configureChildBackend({ invoke, listen: async () => () => {} });
  const a = mint();
  const b = mint();
  const process = native.core.createChildProcessHandle("host-physical");
  const calls = (command: string) =>
    invoke.mock.calls
      .filter(([name]) => name === command)
      .map(([, args]) => args as Record<string, unknown>);
  return {
    ...native,
    nativeProcess: native.process,
    nativeControl: native.a,
    process,
    a,
    b,
    invoke,
    mint,
    births,
    issuedBindings,
    effects,
    calls,
  };
}

describe("original Host run writers (controlled in-process Host authority)", () => {
  it("keeps one warm birth run, binds B's exact capability and refuses late A without raw replay", async () => {
    const f = await hostFixture();
    f.core.associateChildHostRun(f.process, f.a);
    await f.core.spawnChild(f.process, "codex", [], "/project");
    const a = await f.core.bindChildTurnWriter(f.process, undefined, f.a);
    await f.core.writeChild(a, "A");
    const b = await f.core.bindChildTurnWriter(f.process, undefined, f.b);
    await f.core.writeChild(
      f.core.guardChildTurnWriter(b, () => {}),
      "B",
    );
    await expect(f.core.writeChild(a, "late A")).rejects.toThrow("Original Host run is closed");
    expect(f.effects).toEqual(["A", "B"]);
    expect(f.births).toEqual([f.a]);
    expect(f.calls("harness_spawn")).toHaveLength(1);
    expect(f.calls("harness_bind_host_run").map((args) => args.hostRun)).toEqual([f.a, f.b]);
    expect(f.calls("harness_write_host_run")[1].binding).toBe(f.issuedBindings[1]);
    expect(f.calls("harness_write")).toHaveLength(0);
    expect(f.calls("harness_bind_turn")).toHaveLength(0);
    expect(() => f.core.associateChildHostRun(f.process, f.b)).toThrow(
      "birth Host run cannot be replaced",
    );
    await expect(f.core.bindChildTurnWriter(f.process)).rejects.toThrow(
      "Original Host run is required",
    );
  });

  it("captures all operation views' original Host run before deferred entry and leaves warm birth unchanged", async () => {
    const f = await hostFixture();
    const source = await import("../providers/turnWriter");
    const { JsonRpcClient } = await import("./jsonRpc");
    const { AcpClient } = await import("./acp");
    const { PiRpc } = await import("../providers/pi/piClient");
    const context = { operation: {}, hostRun: f.a };
    const input = {
      sessionId: "logical",
      cwd: "/project",
      model: "codex:test",
      runtimeMode: "supervised" as const,
      operationContext: context,
      onEvent: () => {},
    };
    source.observeProviderProcess(input, f.process, "starting");
    await f.core.spawnChild(f.process, "codex", [], "/project");
    const rpc = new JsonRpcClient(f.process, {});
    const acp = new AcpClient(f.process, {});
    const pi = new PiRpc(f.process, vi.fn());
    const capturedRpc = source.captureRpcTurnWriter(f.process, rpc, undefined, context);
    const capturedAcp = source.captureAcpTurnWriter(f.process, acp, undefined, context);
    const capturedPi = source.capturePiTurnWriter(f.process, pi, undefined, context);
    const capturedBytes = source.captureByteTurnWriter(f.process, undefined, context);
    // A mutable caller alias cannot upgrade already-captured operation writers.
    context.hostRun = f.b;
    const [rpcView, acpView, piView, bytes] = await Promise.all([
      capturedRpc(),
      capturedAcp(),
      capturedPi(),
      capturedBytes(),
    ]);
    await rpcView.notify("A-rpc");
    await acpView.notify("A-acp");
    const piResult = piView.request({ type: "A-pi" });
    pi.pushLine(JSON.stringify({ type: "response", id: "mc_1", command: "A-pi", success: true }));
    await piResult;
    await bytes("A-bytes");
    expect(f.calls("harness_bind_host_run")).toHaveLength(1);
    expect(f.calls("harness_bind_host_run")[0].hostRun).toBe(f.a);
    expect(f.calls("harness_spawn")[0].hostRun).toBe(f.a);
    source.observeProviderProcess(
      { ...input, operationContext: { operation: {}, hostRun: f.b } },
      f.process,
    );
    expect(f.births).toEqual([f.a]);
    expect(f.effects).toHaveLength(4);
    expect(f.calls("harness_write")).toHaveLength(0);
    source.finishProviderOperation(context);
    rpc.close();
    acp.close();
    pi.close();
  });

  it("retains the exact pending and unknown Host bind without retry or fallback", async () => {
    const f = await hostFixture();
    f.core.associateChildHostRun(f.process, f.a);
    await f.core.spawnChild(f.process, "codex", [], "/project");
    const bind = deferred<unknown>();
    const original = f.invoke.getMockImplementation()!;
    f.invoke.mockImplementation((command, args) =>
      command === "harness_bind_host_run" ? bind.promise : original(command, args),
    );
    const first = f.core.bindChildTurnWriter(f.process, undefined, f.a);
    expect(f.core.bindChildTurnWriter(f.process, undefined, f.a)).toBe(first);
    const refused = expect(first).rejects.toThrow("unknown Host bind");
    await vi.waitFor(() => expect(f.calls("harness_bind_host_run")).toHaveLength(1));
    bind.reject(new Error("unknown Host bind"));
    await refused;
    expect(f.core.bindChildTurnWriter(f.process, undefined, f.a)).toBe(first);
    await expect(f.core.bindChildTurnWriter(f.process)).rejects.toThrow(
      "Original Host run is required",
    );
    expect(f.calls("harness_bind_host_run")).toHaveLength(1);
    expect(f.calls("harness_write")).toHaveLength(0);
  });

  it.each(["foreign", "wrong-logical-source"])(
    "refuses an opaque %s Host run through its original backend",
    async (kind) => {
      const f = await hostFixture();
      f.core.associateChildHostRun(f.process, f.a);
      await f.core.spawnChild(f.process, "codex", [], "/project");
      const foreign =
        kind === "foreign"
          ? (Object.freeze({}) as HostRunHandle)
          : f.mint("another-logical-source");
      const first = f.core.bindChildTurnWriter(f.process, undefined, foreign);
      await expect(first).rejects.toThrow(
        kind === "foreign" ? "Foreign Host run" : "source mismatch",
      );
      expect(f.core.bindChildTurnWriter(f.process, undefined, foreign)).toBe(first);
      expect(f.calls("harness_write_host_run")).toHaveLength(0);
      expect(f.calls("harness_write")).toHaveLength(0);
      expect(f.calls("harness_bind_turn")).toHaveLength(0);
    },
  );

  it.each(["null", "array", "dto", "then-property", "accessor", "unfrozen"])(
    "rejects a %s Host binding without any raw write",
    async (kind) => {
      const f = await hostFixture();
      f.core.associateChildHostRun(f.process, f.a);
      await f.core.spawnChild(f.process, "codex", [], "/project");
      const getter = vi.fn(() => "invented");
      const malformed =
        kind === "null"
          ? null
          : kind === "array"
            ? Object.freeze([])
            : kind === "dto"
              ? Object.freeze({ version: 1, runId: "invented" })
              : kind === "then-property"
                ? Object.freeze(JSON.parse('{"then":null}'))
                : kind === "accessor"
                  ? Object.freeze(Object.defineProperty({}, "binding", { get: getter }))
                  : {};
      const original = f.invoke.getMockImplementation()!;
      f.invoke.mockImplementation((command, args) =>
        command === "harness_bind_host_run" ? malformed : original(command, args),
      );
      await expect(f.core.bindChildTurnWriter(f.process, undefined, f.a)).rejects.toThrow(
        "binding is unconfirmed",
      );
      expect(getter).not.toHaveBeenCalled();
      expect(f.calls("harness_write_host_run")).toHaveLength(0);
      expect(f.calls("harness_write")).toHaveLength(0);
    },
  );

  it("captures original birth run and invoke before spawn preparation waits", async () => {
    const f = await hostFixture();
    f.core.associateChildHostRun(f.process, f.a);
    const preparation = deferred();
    const starting = f.core.spawnChild(
      f.process,
      "codex",
      [],
      "/project",
      undefined,
      undefined,
      undefined,
      undefined,
      () => preparation.promise,
    );
    expect(() => f.core.associateChildHostRun(f.process, f.b)).toThrow(
      "birth Host run cannot be replaced",
    );
    const replacement = vi.fn(async () => {
      throw new Error("replacement backend must not receive A");
    });
    f.core.configureChildBackend({ invoke: replacement, listen: async () => () => {} });
    preparation.resolve();
    await starting;
    const writer = await f.core.bindChildTurnWriter(f.process, undefined, f.a);
    await f.core.writeChild(writer, "A original backend");
    expect(replacement).not.toHaveBeenCalled();
    expect(f.births).toEqual([f.a]);
    expect(f.effects).toEqual(["A original backend"]);
  });
});
