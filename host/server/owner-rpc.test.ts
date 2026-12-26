import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LogSink, setDefaultLogSink } from "../diagnostics/logger";
import { runWithRequestTrace, startRequestTrace } from "../diagnostics/request-trace";
import {
  HostDomainAuthorizationError,
  HostDomainOutcomeError,
  HostDomainRefusalError,
} from "../domains/context";
import { SessionReadError } from "../domains/sessions/read-errors";
import { createProjectsService } from "../domains/projects/service";
import { browseHostDirectories } from "../browser/browse";
import { cloneFolders } from "../git/clone-folders";
import { SSH_SOURCE_METHODS } from "../devices/ssh/ssh-source-rpc";
import { ProviderBinaryUnavailableError } from "../process";
import {
  dispatchOwnerRpc,
  hasOwnerRpcMethod,
  HOST_STOP_GRACE_MS,
  HostStoppingError,
  isInternalFailure,
  OwnerRpcDeadlineError,
  ownerRpcDeadlineMs,
  rpcFailureFields,
  slowRpcThresholdMs,
} from "./owner-rpc";

it("answers 500 only for runtime and system faults, not for client-facing errors", () => {
  expect(isInternalFailure(new TypeError("Cannot read properties of undefined"))).toBe(true);
  expect(isInternalFailure(new RangeError("Invalid array length"))).toBe(true);
  expect(
    isInternalFailure(
      Object.assign(new Error("EACCES: permission denied, open 'C:\\secret\\x'"), {
        syscall: "open",
      }),
    ),
  ).toBe(true);
  expect(
    isInternalFailure(new HostDomainRefusalError("LEASE_HELD", "conflict", true, "Busy.")),
  ).toBe(false);
  expect(isInternalFailure(new HostDomainOutcomeError("Not saved", "not-sent"))).toBe(false);
  expect(isInternalFailure(new Error("Unsupported host method"))).toBe(false);
  expect(isInternalFailure("plain string")).toBe(false);
});

const dirs: string[] = [];
it("routes clone jobs by authenticated identity and returns only sanitized failures", async () => {
  const parentPath = mkdtempSync(join(tmpdir(), "bycoda-clone-rpc-"));
  dirs.push(parentPath);
  const projectsService = createProjectsService({
    list: () => [],
    directoryPorts: {
      browse: browseHostDirectories,
      directory: vi.fn(),
      open: vi.fn(),
      createDirectory: vi.fn(),
    },
    clonePorts: {
      folders: cloneFolders,
      exec: async (_file, _args, options) => {
        options.onOutput(
          "stderr",
          Buffer.from("fatal: Authentication failed for https://name:secret@host/repo"),
        );
        throw new Error("failed");
      },
    },
  });
  const operation = { operationId: "clone" };
  async function rpc(
    action: string,
    principalId: string,
    params: Record<string, unknown> = operation,
  ) {
    const request = {
      input: { method: "projects.clone." + action },
      params,
      domainContext: { principalId, authorized: async () => true },
      tokenHash: principalId,
      result: undefined,
    };
    await dispatchOwnerRpc({ projectsService } as never, request as never);
    return request.result;
  }
  const path = join(parentPath, "repo");
  expect(
    await rpc("start", "phone", { ...operation, parentPath, url: "https://host/repo" }),
  ).toEqual({ ...operation, path });
  expect(await rpc("status", "other")).toEqual({ clone: null });
  expect(await rpc("cancel", "other")).toEqual({ cancelled: false });
  await vi.waitFor(async () => {
    expect(await rpc("status", "phone")).toMatchObject({
      clone: {
        state: "failed",
        path,
        error: { code: "access", message: "fatal: Authentication failed for https://host/repo" },
      },
    });
  });
  expect(await cloneFolders.exists(path)).toBe(false);
  expect(await rpc("cancel", "phone")).toEqual({ cancelled: false });
});

afterEach(() => {
  vi.restoreAllMocks();
  setDefaultLogSink(undefined);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs a stubbed owner read and returns what the Host logged. */
async function changesCall(
  read: (advance: (ms: number) => void) => unknown,
  input: Record<string, unknown> = {},
  params: Record<string, unknown> = { waitMs: 10_000 },
): Promise<{ log: string; failure: unknown }> {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-owner-rpc-"));
  dirs.push(dir);
  const sink = new LogSink({ dir, mirror: false, minLevel: "debug" });
  setDefaultLogSink(sink);
  let clock = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const dependencies = {
    heldPolls: new Map(),
    engine: { store: { authenticated: async () => true } },
    remoteChanges: { read: async () => read((ms) => (clock += ms)) },
    harnessCommands: { execute: async () => read((ms) => (clock += ms)) },
  };
  const request = {
    input: { method: "machine.changes", ...input },
    params,
    result: undefined,
    token: "token",
    pollState: { revoked: false },
    response: { once: () => undefined },
    domainContext: { authorized: async () => true },
  };
  let failure: unknown;
  await dispatchOwnerRpc(dependencies as never, request as never).catch((error: unknown) => {
    failure = error;
  });
  sink.close();
  let log = "";
  try {
    log = readFileSync(sink.path, "utf8");
  } catch {
    // Nothing was logged.
  }
  return { log, failure };
}

it("does not report a held poll as slow for the wait its caller asked for", async () => {
  const idle = await changesCall((advance) => (advance(10_009), {}));
  expect(idle.failure).toBeUndefined();
  expect(idle.log).toBe("");
  const stuck = await changesCall((advance) => (advance(12_500), {}));
  expect(stuck.log).toContain("slow call method=machine.changes ms=12500");
  // A poll that asked for no wait is an ordinary read.
  const unheld = await changesCall((advance) => (advance(2_100), {}), {}, {});
  expect(unheld.log).toContain("slow call method=machine.changes ms=2100");
});

it.each(["http", "ws"] as const)(
  "identifies a slow %s provider probe without logging its arguments",
  async (transport) => {
    const trace = startRequestTrace(transport, 1_000);
    const { log, failure } = await runWithRequestTrace(trace, () =>
      changesCall(
        (advance) => (advance(2_500), {}),
        { method: "harness.command" },
        { command: "binary.inspect", args: { provider: "codex", binaryPath: "/private/cli" } },
      ),
    );
    expect(failure).toBeUndefined();
    expect(log).toContain("slow call method=harness.command ms=2500");
    expect(log).toContain("command=binary.inspect");
    expect(log).toContain("provider=codex");
    expect(JSON.stringify(trace) + log).not.toContain("/private/cli");
  },
);

it("keeps rejected harness labels and account names out of slow-call traces", async () => {
  const trace = startRequestTrace("http", -3_000);
  const { log, failure } = await runWithRequestTrace(trace, () =>
    changesCall(
      () => ({}),
      { method: "harness.command" },
      { command: "private-label", args: { provider: "private-provider", accountId: "private-id" } },
    ),
  );
  expect(failure).toBeDefined();
  expect(log).toContain("handler failed");
  expect(JSON.stringify(trace) + log).not.toContain("private-");
});

it("gives external provider quota and limits reads a higher slow-call threshold", () => {
  expect(slowRpcThresholdMs("usage.quota.read", {})).toBe(10_000);
  expect(slowRpcThresholdMs("usage.limits.read", {})).toBe(10_000);
  expect(
    slowRpcThresholdMs("harness.command", { command: "provider.poll", args: { waitMs: 15_000 } }),
  ).toBe(17_000);
  expect(slowRpcThresholdMs("harness.command", { command: "binary.inspect", args: {} })).toBe(
    2_000,
  );
  expect(slowRpcThresholdMs("sessions.list", {})).toBe(2_000);
  expect(slowRpcThresholdMs("workspace.run", {})).toBe(Infinity);
});

it("reports a call that queued past its threshold before a quick handler", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-rpc-trace-"));
  dirs.push(dir);
  const sink = new LogSink({ dir, mirror: false, minLevel: "debug" });
  setDefaultLogSink(sink);
  const now = vi.spyOn(performance, "now");
  now.mockReturnValue(1_000);
  const trace = startRequestTrace("http");
  now.mockReturnValue(7_000);
  const dependencies = {
    heldPolls: new Map(),
    engine: { store: { authenticated: async () => true } },
    remoteChanges: { read: async () => ({}) },
  };
  const request = {
    input: { method: "machine.changes" },
    params: { waitMs: 1_000, token: "private-token" },
    result: undefined,
    token: "token",
    pollState: { revoked: false },
    response: { once: () => undefined },
  };
  try {
    await runWithRequestTrace(trace, () =>
      dispatchOwnerRpc(dependencies as never, request as never),
    );
  } finally {
    now.mockRestore();
    sink.close();
  }
  const log = readFileSync(sink.path, "utf8");
  expect(log).toMatch(
    /slow call method=machine\.changes ms=0 traceId=r[0-9a-z]+ transport=http totalMs=6000 admissionMs=6000 handlerMs=0 heldWaitMs=1000 thresholdMs=3000/,
  );
  expect(log).not.toContain("private-token");
});

it("recognizes owner-only methods for stall attribution without accepting arbitrary labels", () => {
  expect(hasOwnerRpcMethod("git.diff")).toBe(true);
  expect(hasOwnerRpcMethod("workspace.run")).toBe(true);
  expect(hasOwnerRpcMethod("pullRequests.links")).toBe(true);
  expect(hasOwnerRpcMethod("constructor")).toBe(false);
  expect(hasOwnerRpcMethod("private/path")).toBe(false);
});

it("logs only registered workspace command names on failed workspace calls", () => {
  const failure = new Error("private/path");
  const fields = (method: string, command: unknown) =>
    rpcFailureFields(failure, {
      input: { method },
      params: { command, args: { cwd: "private/path" } },
    });
  expect(fields("workspace.run", "read_text_file").workspaceCommand).toBe("read_text_file");
  expect(fields("workspace.run", "private/path").workspaceCommand).toBeUndefined();
  expect(fields("workspace.run", { cwd: "private/path" }).workspaceCommand).toBeUndefined();
  expect(fields("files.read", "read_text_file").workspaceCommand).toBeUndefined();
  expect(JSON.stringify(fields("workspace.run", "read_text_file"))).not.toContain("private/path");
});

it("routes decisionModels.discovery.cancel to the decision models service", async () => {
  const cancelDiscovery = vi.fn(() => ({ cancelled: true }));
  const dependencies = {
    heldPolls: new Map(),
    engine: { store: { authenticated: async () => true } },
    decisionModels: { cancelDiscovery },
  };
  const request = {
    input: { method: "decisionModels.discovery.cancel" },
    params: {},
    result: undefined as unknown,
    token: "token",
    pollState: { revoked: false },
    response: { once: () => undefined },
    domainContext: { authorized: async () => true },
  };
  await dispatchOwnerRpc(dependencies as never, request as never);
  expect(cancelDiscovery).toHaveBeenCalledOnce();
  expect(request.result).toEqual({ cancelled: true });
});

it("routes decision.assist through dispatchOwnerRpc to decisionModels.assist", async () => {
  const assist = vi.fn(async () => ({ choice: "fast", confidence: 0.94, status: "ok" }));
  const dependencies = {
    heldPolls: new Map(),
    engine: { store: { authenticated: async () => true } },
    decisionModels: { assist },
  };
  const params = {
    kind: "model",
    state: "Tiny refactor",
    choices: { fast: "Low cost", strong: "High reasoning" },
  };
  const request = {
    input: { method: "decision.assist" },
    params,
    result: undefined as unknown,
    token: "token",
    pollState: { revoked: false },
    response: { once: () => undefined },
    domainContext: { authorized: async () => true },
  };
  await dispatchOwnerRpc(dependencies as never, request as never);
  expect(assist).toHaveBeenCalledExactlyOnceWith(params);
  expect(request.result).toEqual({ choice: "fast", confidence: 0.94, status: "ok" });
});

it("keeps the plain threshold for calls that do not hold", () => {
  expect(slowRpcThresholdMs("sessions.desktopLive", { waitMs: 30_000 })).toBe(2_000);
  expect(slowRpcThresholdMs("git.action", {})).toBe(2_000);
  expect(slowRpcThresholdMs("sessions.sync", { waitMs: 4_000 })).toBe(6_000);
  // The Host ends a poll at its own cap, so a longer requested wait earns no more.
  expect(slowRpcThresholdMs("sessions.sync", { waitMs: 30_000 })).toBe(12_000);
  expect(slowRpcThresholdMs("machine.changes", { waitMs: "soon" })).toBe(2_000);
  expect(slowRpcThresholdMs("workspace.run", {})).toBe(Infinity);
  expect(slowRpcThresholdMs("assistant.request", {})).toBe(Infinity);
});

/** Dispatches `machine.changes` whose reader never settles, under the given request signal. */
function stuckCall(signal: AbortSignal): { call: Promise<void> } {
  const dependencies = {
    heldPolls: new Map(),
    engine: { store: { authenticated: async () => true } },
    remoteChanges: { read: () => new Promise(() => undefined) },
  };
  const request = {
    input: { method: "machine.changes" },
    params: {},
    result: undefined,
    token: "token",
    pollState: { revoked: false },
    response: { once: () => undefined },
    domainContext: { signal, authorized: async () => true },
  };
  return { call: dispatchOwnerRpc(dependencies as never, request as never) };
}

it("answers a handler that never settles with a deadline error once the deadline passes", async () => {
  const abort = new AbortController();
  const { call } = stuckCall(abort.signal);
  abort.abort(new DOMException("Host RPC deadline", "TimeoutError"));
  const failure = await call.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(OwnerRpcDeadlineError);
  expect(failure).toBeInstanceOf(HostDomainOutcomeError);
  expect(failure).toMatchObject({
    code: "HOST_RPC_DEADLINE",
    delivery: "unknown",
    message: "Host did not answer machine.changes within 120 s.",
  });
});

it("stops waiting on a stuck handler when the client disconnects", async () => {
  const abort = new AbortController();
  const { call } = stuckCall(abort.signal);
  abort.abort();
  await expect(call).rejects.toThrow("Request cancelled");
  const already = stuckCall(abort.signal);
  await expect(already.call).rejects.toThrow("Request cancelled");
});

it("answers a stuck handler with HOST_STOPPING once the stop grace passes after shutdown", async () => {
  vi.useFakeTimers();
  try {
    const abort = new AbortController();
    const { call } = stuckCall(abort.signal);
    let failure: unknown;
    void call.catch((error: unknown) => {
      failure = error;
    });
    abort.abort(new HostStoppingError());
    await vi.advanceTimersByTimeAsync(HOST_STOP_GRACE_MS - 1);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(failure).toBeInstanceOf(HostStoppingError);
    expect(failure).toMatchObject({ code: "HOST_STOPPING", delivery: "unknown" });
    // A call that arrives after shutdown began gets the same grace, then the same answer.
    const late = stuckCall(abort.signal).call.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(HOST_STOP_GRACE_MS);
    expect(await late).toBeInstanceOf(HostStoppingError);
  } finally {
    vi.useRealTimers();
  }
});

it("gives long-running methods a deadline beyond their client's and owner commands none", () => {
  expect(ownerRpcDeadlineMs("sessions.get", {})).toBe(120_000);
  expect(ownerRpcDeadlineMs("machine.changes", { waitMs: 10_000 })).toBe(120_000);
  expect(ownerRpcDeadlineMs("git.action", {})).toBe(640_000);
  expect(ownerRpcDeadlineMs("git.switch", {})).toBe(480_000);
  // Appearance generations are Host jobs: starting one is an ordinary short call.
  expect(ownerRpcDeadlineMs("appearance.jobs.start", {})).toBe(120_000);
  expect(ownerRpcDeadlineMs("assistant.builder.avatarGenerate", {})).toBe(280_000);
  expect(ownerRpcDeadlineMs("devices.capture", {})).toBe(220_000);
  expect(ownerRpcDeadlineMs("devices.sources.connect", {})).toBe(200_000);
  expect(ownerRpcDeadlineMs("browser.setup", {})).toBe(1_260_000);
  expect(ownerRpcDeadlineMs("generic_acp_install", {})).toBe(375_000);
  expect(ownerRpcDeadlineMs("harness.command", { command: "update.run" })).toBe(1_860_000);
  expect(ownerRpcDeadlineMs("harness.command", { command: "provider.poll" })).toBe(120_000);
  expect(ownerRpcDeadlineMs("workspace.run", {})).toBe(Infinity);
  expect(ownerRpcDeadlineMs("assistant.request", {})).toBe(Infinity);
  // A prototype key is not a method name.
  expect(ownerRpcDeadlineMs("constructor", {})).toBe(120_000);
});

it("lets remote owners list SSH sources but requires the desktop to manage them", async () => {
  const sources = [{ id: "remote-mac" }];
  const dependencies = { deviceHost: { sources: { list: async () => sources } } };
  for (const method of SSH_SOURCE_METHODS) {
    const request = { input: { method }, params: {}, thisComputer: false, result: undefined };
    const call = dispatchOwnerRpc(dependencies as never, request as never);
    if (method === "devices.sources.list") {
      await call;
      expect(request.result).toEqual({ sources });
    } else {
      await expect(call).rejects.toThrow("DEVICE_SSH_DESKTOP_REQUIRED");
    }
  }
});

it("logs a pre-execution refusal at debug with its code, not as a handler failure", async () => {
  const refusal = new HostDomainRefusalError("LEASE_HELD", "conflict", true, "Session is busy");
  const { log, failure } = await changesCall(() => {
    throw refusal;
  });
  expect(failure).toBe(refusal);
  expect(log).not.toContain("handler failed");
  expect(log).not.toContain("WARN");
  expect(log).toMatch(/DEBUG \[host\.rpc\] refused method=machine\.changes .*code=LEASE_HELD/);
  expect(log).toContain("category=conflict");
});

it("correlates an unexpected failure without logging its message or params", async () => {
  const secret = "prompt text with token sk-live-123";
  const first = await changesCall(
    () => {
      throw new Error(secret);
    },
    { id: "req-7" },
    { waitMs: 1, commandId: "cmd-9", prompt: secret },
  );
  expect(first.log).toContain("WARN  [host.rpc] handler failed method=machine.changes");
  expect(first.log).toContain("id=req-7");
  expect(first.log).toContain("commandId=cmd-9");
  expect(first.log).not.toContain("sk-live-123");
  expect(first.log).not.toContain("prompt text");
  const fingerprint = /fingerprint=([0-9a-f]{12})/.exec(first.log)?.[1];
  expect(fingerprint).toBeTruthy();
  const repeat = await changesCall(() => {
    throw new Error(secret);
  });
  expect(repeat.log).toContain(`fingerprint=${fingerprint}`);
  const other = await changesCall(() => {
    throw new Error("a different failure");
  });
  expect(other.log).not.toContain(`fingerprint=${fingerprint}`);
});

it.each(["cursor", "fx"] as const)(
  "reports a missing %s CLI as expected unavailability",
  async (provider) => {
    const missing = new ProviderBinaryUnavailableError(provider);
    const { log, failure } = await changesCall(
      () => {
        throw missing;
      },
      { method: "harness.command" },
      { command: "binary.resolve", args: { provider } },
    );
    expect(failure).toBe(missing);
    expect(log).toContain("DEBUG [host.rpc] provider unavailable method=harness.command");
    expect(log).toContain(`provider=${provider}`);
    expect(log).not.toContain("handler failed");
  },
);

it("logs the message only for error classes with fixed or client-safe text", () => {
  const request = {
    input: { method: "sessions.get", id: "has spaces\nand a newline" },
    params: {},
  };
  expect(rpcFailureFields(new SessionReadError("overloaded"), request)).toMatchObject({
    error: "SessionReadError",
    kind: "overloaded",
    message: "Conversation reads are busy. Retrying shortly.",
    fingerprint: undefined,
    id: undefined,
  });
  expect(rpcFailureFields(new HostDomainAuthorizationError(), request)).toMatchObject({
    code: "HOST_DOMAIN_AUTHORIZATION",
    message: "Device authorization was revoked",
  });
  expect(
    rpcFailureFields(new HostDomainOutcomeError("Note was not saved", "not-sent"), request).message,
  ).toBe("Note was not saved");
  const errno = Object.assign(new Error("ENOENT: no such file, open 'C:\\Users\\me\\x'"), {
    code: "ENOENT",
  });
  expect(rpcFailureFields(errno, request)).toMatchObject({ code: "ENOENT", message: undefined });
  expect(rpcFailureFields("plain string", request)).toMatchObject({
    error: "UnknownError",
    message: undefined,
    fingerprint: undefined,
  });
});

it("dispatches work.compose through workService.compose over HTTP owner RPC", async () => {
  const compose = vi.fn(async () => ({ kind: "task", id: "work-composed-1" }));
  const domainContext = { principalId: "device-hash", authorized: async () => true };
  const params = { draft: { requestId: "req-work-1" } };
  const request = {
    input: { method: "work.compose" },
    params,
    result: undefined as unknown,
    domainContext,
  };
  await dispatchOwnerRpc({ workService: { compose } } as never, request as never);
  expect(compose).toHaveBeenCalledExactlyOnceWith(params, domainContext);
  expect(request.result).toEqual({ kind: "task", id: "work-composed-1" });
});

it("bounds cold git watch resolution during machine.changes and notifies when background setup finishes", async () => {
  vi.useFakeTimers();
  try {
    let resolveWatch!: (value: { etag: string; watching: boolean }) => void;
    const touch = vi.fn();
    const notify = vi.fn();
    const read = vi.fn(
      () =>
        new Promise<{ etag: string; watching: boolean }>((resolve) => {
          resolveWatch = resolve;
        }),
    );
    const { RemoteChanges } = await import("../workspaces/remoteChanges");
    const dependencies = {
      heldPolls: new Map(),
      engine: {
        store: {
          authenticated: async () => true,
          sessionReadMetadata: async () => undefined,
          changes: { notify },
        },
      },
      remoteChanges: new RemoteChanges(),
      gitWatches: { touch, watching: () => false, read },
      projectChangeSnapshot: vi.fn(),
      taskChangeEtag: vi.fn(),
      sessionSourceEpoch: vi.fn(),
    };
    const request = {
      input: { method: "machine.changes" },
      params: {
        sessions: [],
        projects: [],
        git: [{ cwd: "/repo/busy", known: "1.0" }],
        waitMs: 0,
      },
      result: undefined as unknown,
      token: "token",
      tokenHash: "hash",
      closing: false,
      pollState: { revoked: false },
      response: { once: () => undefined, destroyed: false },
      domainContext: { authorized: async () => true },
    };
    const call = dispatchOwnerRpc(dependencies as never, request as never);
    await vi.advanceTimersByTimeAsync(600);
    await call;
    expect(touch).toHaveBeenCalledWith("/repo/busy");
    // "watching: false" would make the client drop the watch and poll Git for a minute.
    expect(request.result).not.toHaveProperty("git");
    expect(notify).not.toHaveBeenCalled();
    resolveWatch({ etag: "1.0", watching: true });
    await Promise.resolve();
    expect(notify).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
