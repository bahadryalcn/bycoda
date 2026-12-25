// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../../platform/tauri/listenWindow", () => ({ listenWindow: () => () => {} }));

import { saveRemoteAutoReconnect } from "../../settings/model/settings";
import {
  adoptRemoteMachineInventory,
  mayStartTunnel,
  recordRemoteCapabilities,
  remoteMachineFor,
  remoteRequest,
} from "./connections";
import {
  readRemoteLifecycle,
  pauseConnectionRecovery,
  beginConnectionAttempt,
  recordFeatureHealth,
} from "./remoteLifecycle";
import {
  isBackgroundPollingSuspended,
  readRemoteConnection,
  recordRemoteConnection,
  resetRemoteHealth,
} from "./remoteHealth";
import { presentRemoteError } from "./remoteFailure";
import { RECONNECT_DESCRIBE_TIMEOUT_MS, startRemoteAutoRecovery } from "./remoteReconnect";
import { getHostRpcMethod } from "../../../shared/model/host-contracts";
import { NativeHostConnectionError } from "../../../platform/tauri/hostConnection";

const down = "Machine is unreachable. Check the host and SSH tunnel, then reconnect.";
const machine = {
  id: "m1",
  name: "Mini",
  endpoint: "",
  environmentId: "env",
  ssh: { target: "me@mini", remotePort: 3774 },
};

it("pins workspace dispatch to the selected environment before the saved machine can change", async () => {
  adoptRemoteMachineInventory([machine]);
  let finish!: (value: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const request = remoteRequest("m1", "workspace.run", {
    command: "write_text_file",
    args: { path: "C:/project/draft.txt", content: "draft" },
  }).catch((error: unknown) => error);
  expect(invoke).toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({
      machineId: "m1",
      expectedEnvironmentId: "env",
      method: "workspace.run",
    }),
  );
  adoptRemoteMachineInventory([{ ...machine, environmentId: "replacement" }]);
  finish("old-host-result");
  expect(String(await request)).toContain("Connection changed");
  expect(invoke.mock.calls.filter(([command]) => command === "remote_request")).toHaveLength(1);
});

it.each([
  [
    "devices.preview",
    { deviceId: "simulator", requestId: "original-preview", url: "exp://127.0.0.1:8081" },
  ],
  [
    "devices.preview.mobile.start",
    {
      projectId: "project",
      deviceId: "simulator",
      requestId: "original-preview",
      url: "exp://127.0.0.1:8081",
    },
  ],
  ["devices.setup", { agentAccess: false }],
  ["devices.stop", {}],
  ["devices.action", { deviceId: "simulator", action: { type: "home" } }],
  ["devices.capture", { deviceId: "simulator" }],
] as const)(
  "preserves an ordinary %s Native HTTP unknown outcome without inventing envelope identity",
  async (method, params) => {
    const marker = `The device operation may have completed [RPC_DEVICE_OUTCOME_UNKNOWN] (${method}). Its outcome is unknown. Do not repeat the request; inspect its original device or preview status and reconnect the selected machine if access changed.`;
    invoke.mockRejectedValueOnce(marker);
    const error = await remoteRequest("m1", method, params).catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      name: "NativeHostConnectionError",
      code: "RPC_DEVICE_OUTCOME_UNKNOWN",
      method,
      uncertain: true,
      unsupported: false,
      retry: "never",
      requestId: null,
      generation: null,
      commandId: null,
    });
    if (method === "devices.preview" || method === "devices.preview.mobile.start")
      expect(error).toHaveProperty("previewRequestId", "original-preview");
    else expect(error).not.toHaveProperty("previewRequestId");
    expect(error).not.toHaveProperty("result");
    expect(error).not.toHaveProperty("frame");
    expect(invoke).toHaveBeenCalledTimes(1);
  },
);

it.each([
  "RPC_AUTHORIZATION: Device credential is invalid or revoked",
  "[RPC_DEVICE_OUTCOME_UNKNOWN]",
  "The operation outcome is unknown",
  "The device operation may have completed [RPC_DEVICE_OUTCOME_UNKNOWN] (devices.stop). Its outcome is unknown. Do not repeat the request; inspect its original device or preview status and reconnect the selected machine if access changed.",
])("preserves ordinary errors outside the exact device HTTP marker: %s", async (reason) => {
  invoke.mockRejectedValueOnce(reason);
  await expect(
    remoteRequest("m1", "devices.preview", { requestId: "original-preview" }),
  ).rejects.toBe(reason);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("does not interpret device HTTP marker prose on a pure query", async () => {
  const reason =
    "The device operation may have completed [RPC_DEVICE_OUTCOME_UNKNOWN] (files.list). Its outcome is unknown. Do not repeat the request; inspect its original device or preview status and reconnect the selected machine if access changed.";
  invoke.mockRejectedValueOnce(reason);
  await expect(remoteRequest("m1", "files.list")).rejects.toBe(reason);
});

it.each([
  [
    "devices.preview",
    { deviceId: "simulator", requestId: "original-preview", url: "exp://127.0.0.1:8081" },
  ],
  ["devices.action", { deviceId: "simulator", action: { type: "press", x: 1, y: 2 } }],
  ["devices.capture", { deviceId: "simulator" }],
  ["devices.boot", { deviceId: "simulator" }],
  ["devices.start", {}],
  ["devices.setup", { projectId: "project", agentAccess: false }],
  ["devices.stop", { projectId: "project" }],
  [
    "devices.preview.mobile.start",
    {
      projectId: "project",
      deviceId: "simulator",
      requestId: "original-preview",
      url: "exp://127.0.0.1:8081",
      installExpoGo: false,
    },
  ],
] as const)(
  "keeps superseded %s effects unknown without disclosing or repeating them",
  async (method, params) => {
    for (const outcome of ["success", "failure"] as const) {
      adoptRemoteMachineInventory([
        machine,
        { ...machine, id: "issuer", environmentId: "issuer-env" },
      ]);
      const issuerGeneration = readRemoteLifecycle("issuer-env").generation;
      let finish!: (value: unknown) => void;
      let fail!: (reason: unknown) => void;
      invoke.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = resolve;
            fail = reject;
          }),
      );
      const pending = remoteRequest("m1", method, params).catch((error: unknown) => error);
      const sends = invoke.mock.calls.filter(([command]) => command === "remote_request").length;
      adoptRemoteMachineInventory([
        { ...machine, ssh: { ...machine.ssh, target: "me@replacement" } },
        { ...machine, id: "issuer", environmentId: "issuer-env" },
      ]);
      if (outcome === "success")
        finish({ frame: { base64: "private-frame" }, result: "old-device-result" });
      else
        fail(
          new NativeHostConnectionError({
            code: "RPC_WS_DISCONNECTED",
            message: "Possibly accepted device reply was lost",
            generation: 41,
            requestId: "rpc-original",
            commandId: null,
            uncertain: true,
            unsupported: false,
          }),
        );
      const error = await pending;
      expect(error).toMatchObject({
        name: "NativeHostConnectionError",
        code: "RPC_WS_ROUTE_RETIRED",
        method,
        uncertain: true,
        unsupported: false,
        retry: "never",
        commandId: null,
        requestId: outcome === "failure" ? "rpc-original" : null,
        generation: outcome === "failure" ? 41 : null,
      });
      if (method === "devices.preview" || method === "devices.preview.mobile.start")
        expect(error).toHaveProperty("previewRequestId", "original-preview");
      else expect(error).not.toHaveProperty("previewRequestId");
      expect(String(error)).toContain("outcome is unknown");
      expect(String(error)).toContain("Do not repeat");
      expect(error).not.toHaveProperty("result");
      expect(error).not.toHaveProperty("frame");
      expect(String(error)).not.toContain("private-frame");
      expect(invoke.mock.calls.filter(([command]) => command === "remote_request")).toHaveLength(
        sends,
      );
      expect(readRemoteLifecycle("issuer-env").generation).toBe(issuerGeneration);
    }
  },
);

it.each([
  [
    "devices.preview.mobile.status",
    { projectId: "project", requestId: "original-preview", includeFrame: true },
  ],
  ["devices.preview.impact", { projectId: "project" }],
] as const)("keeps stale %s reads as ordinary superseded queries", async (method, params) => {
  for (const outcome of ["success", "failure"] as const) {
    adoptRemoteMachineInventory([machine]);
    let finish!: (value: unknown) => void;
    let fail!: (reason: unknown) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    const pending = remoteRequest("m1", method, params).catch((error: unknown) => error);
    adoptRemoteMachineInventory([
      { ...machine, ssh: { ...machine.ssh, target: "me@replacement" } },
    ]);
    if (outcome === "success") finish({ frame: { base64: "private-frame" } });
    else fail(new Error("Read reply was lost"));
    const error = await pending;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NativeHostConnectionError);
    expect(String(error)).toContain("Connection changed while the request was running");
    expect(error).not.toHaveProperty("uncertain");
    expect(error).not.toHaveProperty("previewRequestId");
    expect(error).not.toHaveProperty("frame");
  }
});

it.each(["success", "failure"])(
  "rejects an old route's late %s without overwriting feature health",
  async (outcome) => {
    adoptRemoteMachineInventory([machine]);
    let finish!: (value: unknown) => void;
    let fail!: (reason: unknown) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    const old = remoteRequest("m1", "files.list");
    const rejected = expect(old).rejects.toThrow(
      "Connection changed while the request was running",
    );
    adoptRemoteMachineInventory([
      { ...machine, ssh: { ...machine.ssh, target: "me@replacement" } },
    ]);
    if (outcome === "success") finish({ old: true });
    else fail(new Error("Machine is unreachable"));
    await rejected;
    expect(readRemoteLifecycle("env").features.files).toBeUndefined();
  },
);

it("returns a host receipt even when the connection changed while it was in flight", async () => {
  adoptRemoteMachineInventory([machine]);
  let finish!: (value: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const create = remoteRequest("m1", "commands.dispatch", { type: "create" });
  adoptRemoteMachineInventory([{ ...machine, ssh: { ...machine.ssh, target: "me@replacement" } }]);
  finish({ sessionId: "host-1", revision: 1 });
  await expect(create).resolves.toEqual({ sessionId: "host-1", revision: 1 });
});

it("still reports a dispatch that failed after the connection changed as superseded", async () => {
  adoptRemoteMachineInventory([machine]);
  let fail!: (reason: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  const create = remoteRequest("m1", "commands.dispatch", { type: "create" });
  const rejected = expect(create).rejects.toThrow(
    "Connection changed while the request was running",
  );
  adoptRemoteMachineInventory([{ ...machine, ssh: { ...machine.ssh, target: "me@replacement" } }]);
  fail(new Error("Machine is unreachable"));
  await rejected;
});

it("does not trust a receipt from a machine that is no longer the same environment", async () => {
  adoptRemoteMachineInventory([machine]);
  let finish!: (value: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const create = remoteRequest("m1", "commands.dispatch", { type: "create" });
  const rejected = expect(create).rejects.toThrow(
    "Connection changed while the request was running",
  );
  adoptRemoteMachineInventory([{ ...machine, environmentId: "other-env" }]);
  finish({ sessionId: "host-1" });
  await rejected;
});

it("does not interrupt a valid request when many other peers report health", async () => {
  adoptRemoteMachineInventory([machine]);
  let finish!: (value: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = remoteRequest("m1", "files.list");
  for (let index = 0; index < 129; index++) recordFeatureHealth(`peer-${index}`, "host", true);
  recordFeatureHealth("env", "host", true);
  finish({ current: true });
  await expect(old).resolves.toEqual({ current: true });
  expect(readRemoteLifecycle("env").features.files?.status).toBe("ready");
});

beforeEach(async () => {
  localStorage.clear();
  resetRemoteHealth();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) =>
    command === "remote_machines" ? [machine] : {},
  );
  await remoteMachineFor("env"); // fills the machine list the gate reads
  invoke.mockClear();
});

const sent = () => invoke.mock.calls.find((call) => call[0] === "remote_request")?.[1];

describe("reads while automatic recovery owns a down machine", () => {
  const sentMethods = () =>
    invoke.mock.calls
      .filter(([command]) => command === "remote_request")
      .map(
        ([, args]) =>
          (args as { params?: { command?: string }; method: string }).params?.command ??
          (args as { method: string }).method,
      );
  const read = (command: string) =>
    remoteRequest("m1", "workspace.run", { command, args: { cwd: "/srv" } });
  let describeHost: PromiseWithResolvers<unknown>;
  let stopRecovery: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    describeHost = Promise.withResolvers();
    invoke.mockImplementation(async (command: string, args?: { method?: string }) => {
      if (command === "remote_machines") return [machine];
      return args?.method === "environment.describe" ? describeHost.promise : [];
    });
    stopRecovery = startRemoteAutoRecovery();
    recordRemoteConnection("env", down);
  });
  afterEach(() => {
    stopRecovery();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sends one describe for the outage and then each waiting read once", async () => {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sentMethods()).toEqual(["environment.describe"]);
    const reads = [
      read("git_history"),
      read("list_skills"),
      remoteRequest("m1", "sessions.list", { projectId: "p" }),
      remoteRequest("m1", "environment.describe", { supportedProviders: ["codex"] }),
    ];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sentMethods()).toEqual(["environment.describe"]);
    describeHost.resolve({ environmentId: "env", capabilities: [] });
    await Promise.all(reads);
    expect(sentMethods().sort()).toEqual([
      "environment.describe",
      "environment.describe",
      "git_history",
      "list_skills",
      "sessions.list",
    ]);
  });

  it("fails a read without native work, quietly, while no attempt runs", async () => {
    const error = await read("git_history").catch((reason: unknown) => reason);
    expect(presentRemoteError(error)).toBeUndefined();
    expect(sentMethods()).toEqual([]);
    expect(isBackgroundPollingSuspended("env")).toBe(true);
    expect(readRemoteConnection("env").status).toBe("unreachable");
  });

  it.each([
    ["waits for a sign-in", "SSH connection failed: Permission denied (publickey).", () => {}],
    ["has another host key", "SSH connection failed: Host key verification failed.", () => {}],
    ["has another identity", "RPC_WS_IDENTITY: Host possession proof failed", () => {}],
    ["is down with automatic reconnecting off", down, () => saveRemoteAutoReconnect(false)],
    ["is down with recovery stopped", down, () => pauseConnectionRecovery("env")],
  ])(
    "asks natively, without a dial, for a machine that %s: nothing else would",
    async (_, reason, prepare) => {
      resetRemoteHealth();
      recordRemoteConnection("env", reason);
      expect(readRemoteConnection("env").status).not.toBe("connected");
      prepare();
      // The owner fixed it in another window: the answer proves it here.
      await expect(read("git_history")).resolves.toEqual([]);
      expect(sent()).toMatchObject({ allowConnect: false });
    },
  );

  it("lets a fresh attempt replace a blocked admission with what it found", async () => {
    resetRemoteHealth();
    recordRemoteConnection("env", "RPC_WS_BLOCKED: Host authentication was refused");
    expect(readRemoteConnection("env").status).toBe("connection-blocked");
    invoke.mockRejectedValue("SSH connection failed (exit 255, host unreachable)");
    await read("git_history").catch(() => undefined);
    expect(readRemoteConnection("env").status).toBe("connection-blocked");
    await remoteRequest("m1", "environment.describe", {}, true).catch(() => undefined);
    expect(readRemoteConnection("env").status).toBe("unreachable");
  });

  it("fails the waiting reads with the attempt, and sends none of them", async () => {
    await vi.advanceTimersByTimeAsync(2_000);
    const waiting = read("git_history").catch((reason: unknown) => reason);
    describeHost.reject("SSH connection failed (exit 255, host unreachable)");
    expect(presentRemoteError(await waiting)).toBeUndefined();
    expect(sentMethods()).toEqual(["environment.describe"]);
  });

  it("never holds a read past its own deadline", async () => {
    await vi.advanceTimersByTimeAsync(2_000);
    let settled: unknown;
    void remoteRequest("m1", "notes.list", {}).catch((reason: unknown) => {
      settled = reason;
    });
    const deadline = getHostRpcMethod("notes.list")!.responseTimeoutMs;
    expect(deadline).toBeLessThan(RECONNECT_DESCRIBE_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(deadline - 1);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(presentRemoteError(settled)).toBeUndefined();
    expect(settled).toBeDefined();
    expect(sentMethods()).toEqual(["environment.describe"]);
  });

  it("sends writes and what the owner asked for at once, and never twice", async () => {
    await vi.advanceTimersByTimeAsync(2_000);
    invoke.mockClear();
    await remoteRequest("m1", "workspace.run", { command: "write_text_file", args: {} });
    await remoteRequest("m1", "sessions.list", { projectId: "p" }, false, true);
    describeHost.resolve({ environmentId: "env", capabilities: [] });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sentMethods()).toEqual(["write_text_file", "sessions.list"]);
  });

  it("drops a waiting read when the machine's address changes", async () => {
    await vi.advanceTimersByTimeAsync(2_000);
    const waiting = read("git_history").catch((reason: unknown) => reason);
    adoptRemoteMachineInventory([
      { ...machine, ssh: { ...machine.ssh, target: "me@replacement" } },
    ]);
    describeHost.resolve({ environmentId: "env", capabilities: [] });
    expect(String(await waiting)).toContain("Connection changed");
    expect(sentMethods()).toEqual(["environment.describe"]);
  });
});

it("waits for a dial another request started instead of showing its refusal", async () => {
  vi.useFakeTimers();
  try {
    recordRemoteConnection("env");
    recordRemoteCapabilities("env", ["workspace.run"]);
    let dialing = true;
    invoke.mockImplementation(async (command: string) => {
      if (command !== "remote_request") return [machine];
      if (dialing) throw "Machine is unreachable right now: a connection attempt is in progress.";
      return { environmentId: "env", capabilities: ["workspace.run"] };
    });
    const reads = [
      remoteRequest("m1", "workspace.run", { command: "git_history", args: {} }),
      remoteRequest("m1", "workspace.run", { command: "list_skills", args: {} }),
    ];
    await vi.advanceTimersByTimeAsync(0);
    expect(readRemoteConnection("env").status).toBe("connecting");
    // A read that starts meanwhile joins the same wait and sends nothing of its own.
    reads.push(remoteRequest("m1", "workspace.run", { command: "git_branches", args: {} }));
    dialing = false;
    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(reads);
    const sentNow = invoke.mock.calls
      .filter(([command]) => command === "remote_request")
      .map(([, args]) => (args as { params: { command?: string } }).params.command ?? "describe");
    // Both refused reads run once more after one shared describe; the third runs once.
    expect(sentNow.filter((name) => name === "git_branches")).toHaveLength(1);
    expect(sentNow.filter((name) => name === "git_history")).toHaveLength(2);
    expect(sentNow.filter((name) => name === "list_skills")).toHaveLength(2);
    expect(sentNow.filter((name) => name === "describe")).toHaveLength(2);
    expect(readRemoteConnection("env").status).toBe("connected");
  } finally {
    vi.useRealTimers();
  }
});

describe("which requests may start an SSH tunnel", () => {
  it("does not let ordinary pollers restart a cancelled recovery", () => {
    pauseConnectionRecovery("env");
    expect(mayStartTunnel("m1", false, false)).toBe(false);
    expect(mayStartTunnel("m1", false, true)).toBe(true);
    beginConnectionAttempt("env");
    expect(mayStartTunnel("m1", false, false)).toBe(true);
  });
  it("stops ordinary background polls from redialing a known-down machine even while automatic reconnecting is on", async () => {
    recordRemoteConnection("env", down);
    await remoteRequest("m1", "sessions.list");
    expect(sent()).toMatchObject({ allowConnect: false });
    expect(mayStartTunnel("m1", true, false)).toBe(true); // coalesced reconnect coordinator
    expect(mayStartTunnel("m1", false, true)).toBe(true); // explicit user action
  });

  it("stops background polls of a machine known to be down when it is off", async () => {
    saveRemoteAutoReconnect(false);
    recordRemoteConnection("env", down);
    await remoteRequest("m1", "sessions.list");
    expect(sent()).toMatchObject({ allowConnect: false });
  });

  it("lets what the user did connect, and a machine not known to be down", async () => {
    saveRemoteAutoReconnect(false);
    recordRemoteConnection("env", down);
    expect(mayStartTunnel("m1", true, false)).toBe(true); // Reconnect
    expect(mayStartTunnel("m1", false, true)).toBe(true); // Send, open a project
    resetRemoteHealth(); // nothing has failed yet, as at startup
    expect(mayStartTunnel("m1", false, false)).toBe(true);
    recordRemoteConnection("env");
    expect(mayStartTunnel("m1", false, false)).toBe(true);
  });

  it("treats a machine waiting for sign-in like one that is down", () => {
    saveRemoteAutoReconnect(false);
    recordRemoteConnection("env", "SSH connection failed: Permission denied (publickey).");
    expect(mayStartTunnel("m1", false, false)).toBe(false);
  });
});
