import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Map<string, (event: { payload: never }) => void>(),
  social: vi.fn(),
  logs: vi.fn(),
  conversation: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: never }) => void) => {
    mocks.handlers.set(name, handler);
    return () => {
      if (mocks.handlers.get(name) === handler) mocks.handlers.delete(name);
    };
  },
}));
vi.mock("./socialBridge", () => ({
  socialBridge: mocks.social,
  socialSpawnArgs: (_provider: unknown, args: string[]) => args,
  socialAcpServers: () => [],
}));
vi.mock("./runtimeLogsBridge", () => ({
  runtimeLogsBridge: mocks.logs,
  runtimeLogsSpawnArgs: (_provider: unknown, args: string[]) => args,
  runtimeLogsAcpServers: () => [],
}));
vi.mock("./conversationToolsBridge", () => ({
  conversationToolsBridge: mocks.conversation,
  conversationToolsSpawnArgs: (_provider: unknown, args: string[]) => args,
  conversationToolsAcpServers: () => [],
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function receipt(sessionId: string, construction: number) {
  return {
    version: 1 as const,
    backend: "host" as const,
    sessionId,
    pid: 42,
    constructionId: `00000000-0000-4000-8000-${construction.toString(16).padStart(12, "0")}`,
  };
}
type OutputApi = typeof import("./nativeOutputDelivery");
function nativeMetadata(
  api: OutputApi,
  source: ReturnType<typeof receipt>,
  line: string,
  sequence = 1,
) {
  return {
    version: 1 as const,
    qualified: false as const,
    processEpoch: "12121212-1212-4121-8121-121212121212",
    streamEpoch: source.constructionId,
    streamKind: "process" as const,
    sessionId: source.sessionId,
    sourceStoreId: "fixture-store",
    sourceProfileId: "fixture-profile",
    storeInstance: "23232323-2323-4232-8232-232323232323",
    processId: source.pid,
    ownerEpoch: "34343434-3434-4343-8343-343434343434",
    sequence,
    channel: "stdout" as const,
    itemCount: 1,
    utf8Bytes: Buffer.byteLength(line),
    payloadSha256: createHash("sha256")
      .update(api.frameNativeOutputItems("stdout", [line]))
      .digest("hex"),
    digestEncoding: "bycoda-output-items-le/v1" as const,
    available: true,
    unavailableReason: null,
  };
}
async function fixture() {
  vi.resetModules();
  for (const bridge of [mocks.social, mocks.logs, mocks.conversation])
    bridge.mockReset().mockResolvedValue(null);
  let construction = 0;
  mocks.invoke
    .mockReset()
    .mockImplementation(async (command, args) =>
      command === "harness_spawn" ? receipt(args.sessionId, ++construction) : undefined,
    );
  const child = await import("./child");
  // Providers run only behind a backend (the Host); the mocked invoke stands in for it.
  child.configureChildBackend({ invoke: mocks.invoke as never, listen: async () => () => {} });
  const { JsonRpcClient } = await import("./jsonRpc");
  const { AcpClient } = await import("./acp");
  return { child, JsonRpcClient, AcpClient };
}
afterEach(() => {
  mocks.handlers.clear();
  vi.useRealTimers();
});

it("keeps the actual ACP construction across delayed MCP preparation instead of writing to a replacement", async () => {
  const { child, AcpClient } = await fixture();
  const original = child.createChildProcessHandle("shared#0");
  const acp = new AcpClient(original, {});
  await child.spawnChild(original, "agent", [], "/fixture");
  const bridge = deferred<null>();
  mocks.social.mockReturnValueOnce(bridge.promise);
  const old = acp.request("session/new", { mcpServers: [] }).catch((error: Error) => error);
  expect(mocks.social).toHaveBeenCalledWith("shared");
  const replacement = child.createChildProcessHandle("shared#0");
  await child.spawnChild(replacement, "agent", [], "/fixture");
  bridge.resolve(null);
  expect(await old).toEqual(
    expect.objectContaining({ message: expect.stringContaining("retired") }),
  );
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "harness_write")).toHaveLength(
    0,
  );
  expect(child.captureChildProcess("shared#0")).toBe(replacement);
  acp.close();
});

it("retains an already dispatched original RPC write past replacement and its bounded waiter without replay", async () => {
  const { child, JsonRpcClient } = await fixture();
  const original = child.createChildProcessHandle("same");
  const rpc = new JsonRpcClient(original, {}, { label: "original" });
  await child.spawnChild(original, "agent", [], "/fixture");
  const actual = deferred<void>();
  mocks.invoke.mockImplementationOnce(() => actual.promise);
  let retained: Promise<void> | undefined;
  let settled = false;
  vi.useFakeTimers();
  try {
    const waiter = rpc
      .respond(9, {}, (write) => {
        retained = write;
        void write.then(() => {
          settled = true;
        });
      })
      .catch((error: Error) => error);
    expect(retained).toBeDefined();
    const replacement = child.createChildProcessHandle("same");
    await child.spawnChild(replacement, "agent", [], "/fixture");
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await waiter).toEqual(
      expect.objectContaining({ message: expect.stringContaining("timed out") }),
    );
    expect(settled).toBe(false);
    actual.resolve();
    await retained;
    expect(settled).toBe(true);
    const writes = mocks.invoke.mock.calls.filter(([command]) => command === "harness_write");
    expect(writes).toHaveLength(1);
    expect(writes[0][1].constructionId).toBe(receipt("same", 1).constructionId);
    expect(child.captureChildProcess("same")).toBe(replacement);
  } finally {
    actual.resolve();
    await actual.promise;
    rpc.close();
  }
});

it("skips Native invalidation for uninvoked handles and captured Host backends", async () => {
  const { child } = await fixture();
  const api = await import("./nativeOutputDelivery");
  const source = receipt("shared-with-native-data", 7);
  api.observeNativeOutputBatch(
    source.sessionId,
    "stdout",
    ["Native comparison data"],
    nativeMetadata(api, source, "Native comparison data"),
  );
  const uninvoked = child.createChildProcessHandle(source.sessionId);
  child.invalidateChildOutput(uninvoked, "unstarted-client-closed");
  child.configureChildBackend({
    invoke: vi.fn(async () => ({ ...source, backend: "host" as const })) as never,
    listen: async () => () => {},
  });
  const host = child.createChildProcessHandle(source.sessionId);
  await child.spawnChild(host, "agent", [], "/fixture");
  child.invalidateChildOutput(host, "host-client-closed");
  const observed = api.inspectNativeOutputDelivery(source.sessionId);
  expect(observed.retentionUnavailable).toBe(false);
  expect(observed.streams[0].unavailableReason).toBeNull();
});
