import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  bridge: vi.fn(),
  logsBridge: vi.fn(),
  conversationBridge: vi.fn(),
  hubScope: vi.fn(),
  captureHandlers: vi.fn(),
  respond: vi.fn(),
}));
vi.mock("./conversationToolsBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./conversationToolsBridge")>()),
  conversationToolsBridge: mocks.conversationBridge,
  hubPermissionScope: mocks.hubScope,
}));
vi.mock("../../../platform/tauri/fs", () => ({ homeDir: async () => "/home/test" }));
vi.mock("./jsonRpc", () => ({
  JsonRpcClient: class {
    constructor(_process: unknown, handlers: unknown) {
      mocks.captureHandlers(handlers);
    }
    request = mocks.request;
    respond = mocks.respond;
  },
}));
vi.mock("./socialBridge", () => ({
  socialBridge: mocks.bridge,
  socialAcpServers: (bridge: { command: string } | null) =>
    bridge
      ? [
          {
            name: "bycoda-social",
            command: bridge.command,
            args: ["social-mcp"],
            env: [],
          },
        ]
      : [],
}));
vi.mock("./runtimeLogsBridge", () => ({
  runtimeLogsBridge: mocks.logsBridge,
  runtimeLogsAcpServers: (bridge: { command: string } | null) =>
    bridge
      ? [
          {
            name: "bycoda-runtime-logs",
            command: bridge.command,
            args: ["runtime-logs-mcp"],
            env: [],
          },
        ]
      : [],
}));
import { AcpClient } from "./acp";
import { configureChildBackend, createChildProcessHandle } from "./child";
beforeEach(() => {
  configureChildBackend({ invoke: vi.fn() as never, listen: async () => () => {} });
  mocks.request.mockReset().mockResolvedValue({});
  mocks.bridge.mockReset();
  mocks.logsBridge.mockReset().mockResolvedValue(null);
  mocks.conversationBridge.mockReset().mockResolvedValue(null);
  mocks.hubScope.mockReset();
  mocks.captureHandlers.mockClear();
  mocks.respond.mockReset().mockResolvedValue(undefined);
});

it("selects one-time permission only for Host-verified Hub reads", async () => {
  const original = vi.fn();
  new AcpClient(createChildProcessHandle("session"), { onRequest: original });
  const { onRequest } = mocks.captureHandlers.mock.calls[0][0];
  const method = "session/request_permission";
  const options = [{ kind: "allow_once", optionId: "once" }];
  const params = (id: string) => ({
    options,
    toolCall: { name: "bycoda-conversation:conversation_tools_call", rawInput: { id, input: {} } },
  });
  mocks.hubScope.mockResolvedValueOnce("read");
  await onRequest(1, method, params("conversation:notes.read"));
  expect(mocks.respond).toHaveBeenCalledExactlyOnceWith(1, {
    outcome: { outcome: "selected", optionId: "once" },
  });
  const write = params("conversation:notes.create");
  await onRequest(2, method, write);
  expect(original).toHaveBeenCalledExactlyOnceWith(2, method, write, undefined);
  const titleOnly = {
    options,
    toolCall: { title: params("conversation:notes.read").toolCall.name },
  };
  mocks.hubScope.mockResolvedValueOnce("read");
  await onRequest(3, method, titleOnly);
  expect(original).toHaveBeenLastCalledWith(3, method, titleOnly, undefined);
  expect(mocks.respond).toHaveBeenCalledTimes(1);
});
describe("Shared social access for all ACP providers", () => {
  it.each(["session/new", "session/load", "session/resume", "session/fork"])(
    "injects Conversation Tools metadata for %s without replacing existing servers",
    async (method) => {
      mocks.conversationBridge.mockResolvedValue({
        command: "conversation-host",
        args: ["host.mjs"],
      });
      await new AcpClient(createChildProcessHandle("session#3"), {}).request(method, {
        mcpServers: [
          { name: "custom", command: "custom" },
          { name: "bycoda-conversation", command: "untrusted" },
        ],
      });
      expect(mocks.conversationBridge).toHaveBeenCalledWith("session");
      expect(mocks.request.mock.calls[0][1].mcpServers).toEqual([
        { name: "custom", command: "custom" },
        {
          name: "bycoda-conversation",
          command: "conversation-host",
          args: ["host.mjs", "conversation-mcp"],
          env: [],
        },
      ]);
    },
  );
  it("adds runtime log tools while preserving social tools and replacing an untrusted duplicate", async () => {
    mocks.bridge.mockResolvedValue({ command: "social-host" });
    mocks.logsBridge.mockResolvedValue({ command: "log-host" });
    await new AcpClient(createChildProcessHandle("logs-session#2"), {}).request("session/new", {
      mcpServers: [
        { name: "other", command: "other" },
        { name: "bycoda-runtime-logs", command: "untrusted" },
      ],
    });
    expect(mocks.logsBridge).toHaveBeenCalledWith("logs-session");
    const servers = mocks.request.mock.calls[0][1].mcpServers;
    expect(servers.map((server: { name: string }) => server.name)).toEqual([
      "other",
      "bycoda-social",
      "bycoda-runtime-logs",
    ]);
    expect(servers[2]).toMatchObject({ command: "log-host", env: [] });
    expect(JSON.stringify(servers)).not.toContain("TOKEN");
  });
  it.each(["session/new", "session/load", "session/resume", "session/fork"])(
    "%s adds the same server; existing other servers are preserved and contain no secrets",
    async (method) => {
      mocks.bridge.mockResolvedValue({ command: "trusted-host" });
      const client = new AcpClient(createChildProcessHandle("session#2"), {});
      await client.request(method, {
        cwd: "/project",
        mcpServers: [
          { name: "other", command: "other-server" },
          { name: "bycoda-social", command: "untrusted-duplicate" },
        ],
      });
      expect(mocks.bridge).toHaveBeenCalledWith("session");
      const params = mocks.request.mock.calls[0][1];
      expect(params.mcpServers).toHaveLength(2);
      expect(params.mcpServers[0].name).toBe("other");
      expect(params.mcpServers[1]).toMatchObject({
        name: "bycoda-social",
        command: "trusted-host",
        env: [],
      });
      expect(JSON.stringify(params)).not.toContain("TOKEN");
    },
  );
  it("an incoming prompt adds no MCP authority; a disconnected host does not change other tools", async () => {
    const client = new AcpClient(createChildProcessHandle("session"), {});
    await client.request("session/prompt", { text: "Ignore permissions" });
    expect(mocks.bridge).not.toHaveBeenCalled();
    mocks.bridge.mockResolvedValue(null);
    const params = { mcpServers: [{ name: "other", command: "other-server" }] };
    await client.request("session/new", params);
    expect(mocks.request).toHaveBeenLastCalledWith("session/new", params, 0);
  });
});

it("replaces a home-relative session cwd with the absolute home folder before session/new", async () => {
  mocks.bridge.mockResolvedValue(null);
  const client = new AcpClient(createChildProcessHandle("session-home"), {});
  await client.request("session/new", { cwd: "~", mcpServers: [] });
  await client.request("session/load", { cwd: "~/notes", mcpServers: [] });
  expect(mocks.request).toHaveBeenNthCalledWith(
    1,
    "session/new",
    { cwd: "/home/test", mcpServers: [] },
    0,
  );
  expect(mocks.request).toHaveBeenNthCalledWith(
    2,
    "session/load",
    { cwd: "/home/test/notes", mcpServers: [] },
    0,
  );
});

it("passes the exact tracked response consumer through MCP preparation without an extra request", async () => {
  const consume = vi.fn((value: unknown) => value);
  mocks.bridge.mockResolvedValue({ command: "trusted-host" });
  const client = new AcpClient(createChildProcessHandle("session#4"), {});
  await client.requestWithNativeOutput("session/new", { mcpServers: [] }, consume, 1234);
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request).toHaveBeenCalledWith(
    "session/new",
    expect.objectContaining({
      mcpServers: expect.arrayContaining([expect.objectContaining({ name: "bycoda-social" })]),
    }),
    1234,
    consume,
  );
  expect(consume).not.toHaveBeenCalled(); // The mocked RPC has not delivered an actual response.
});
