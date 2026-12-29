import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { hostRpcSupported } from "../../src/shared/model/host-contracts/methods";

const captured = vi.hoisted(() => ({ capabilities: [] as string[] }));
vi.mock("../transport/ws/server", async (original) => ({
  ...(await original<typeof import("../transport/ws/server")>()),
  attachHostWebSocketTransport: (options: { capabilities: string[] }) => {
    captured.capabilities = options.capabilities;
    return { close: async () => undefined };
  },
}));
vi.mock("../dev-servers/dev-server-tunnel", () => ({
  TUNNEL_CAPABILITY: "transport.ws.tunnel.v1",
  attachDevServerTunnel: () => ({ close: async () => undefined }),
}));

import { GROUP_LOCK_REMOTE_CAPABILITY } from "../../src/shared/model/host-contracts/group-lock";
import { WORK_COMPOSE_CAPABILITY } from "../../src/shared/model/host-contracts/work-draft";
import { createRegistryRuntime } from "./registry";
import { hasOwnerRpcMethod } from "./owner-rpc";
import { createWebsocketRuntime } from "./websocket";
import { HOST_WS_READ_CAPABILITY } from "../transport/ws/server";
import { getHostRpcMethod } from "../../src/shared/model/host-contracts/methods";

// Offered dynamically in environment.describe only while a desktop window is beating.
const CONDITIONAL_WS_CAPABILITIES = new Set<string>([GROUP_LOCK_REMOTE_CAPABILITY]);

function registryMethods(): readonly string[] {
  const noop = () => async () => undefined;
  const service = new Proxy<Record<string, unknown>>(
    {},
    {
      get: (_target, prop) => {
        if (prop === "environmentId") return "environment";
        if (prop === "store") return { environmentId: "environment" };
        if (prop === "live") return { groupLock: {} };
        return noop();
      },
    },
  );
  const dependencies = new Proxy<Record<string, unknown>>(
    {},
    {
      get: (_target, prop) => {
        if (prop === "featureDirectory") return "/tmp/bycoda-test";
        if (prop === "crewOperation" || prop === "queueOperation") return noop;
        return service;
      },
    },
  );
  return createRegistryRuntime(dependencies as never).domainDispatcher.methods;
}

describe("Host websocket capabilities", () => {
  it("lets the phone's background voice socket send the spoken message", async () => {
    const { websocket } = createWebsocketRuntime({
      server: createServer(),
      engine: { store: { environmentId: "environment" } },
      deviceHost: {},
      domainDispatcher: { methods: [] },
    } as never);
    await websocket.close();
    // The server adds the read capability itself; the voice socket cannot fall back to HTTP,
    // so every method its policy allows must be supported on the socket.
    const capabilities = [...captured.capabilities, HOST_WS_READ_CAPABILITY];
    for (const method of [
      "assistant.request",
      "projects.directory",
      "voice.local.start",
      "voice.local.transcribe",
      "voice.local.speak",
    ])
      expect(hostRpcSupported(method, capabilities), method).toBe(true);
  });

  it("advertises work.compose.v1 and every unconditional capability required by WS registry methods", async () => {
    const { websocket } = createWebsocketRuntime({
      server: createServer(),
      engine: { store: { environmentId: "environment" } },
      deviceHost: {},
      domainDispatcher: { methods: [] },
    } as never);
    await websocket.close();
    const capabilities = [...captured.capabilities, HOST_WS_READ_CAPABILITY];
    expect(capabilities).toContain(WORK_COMPOSE_CAPABILITY);
    // Group lock remote unlock requires a live desktop window and must not be statically advertised.
    expect(capabilities).not.toContain(GROUP_LOCK_REMOTE_CAPABILITY);
    const missing = registryMethods()
      .filter((method) => {
        const required = getHostRpcMethod(method)?.requiredCapability;
        return !(required && CONDITIONAL_WS_CAPABILITIES.has(required))
          ? !hostRpcSupported(method, capabilities)
          : false;
      })
      .map((method) => `${method} (${getHostRpcMethod(method)?.requiredCapability ?? "none"})`);
    expect(missing).toEqual([]);
  });

  it("routes every WS registry method through HTTP dispatchOwnerRpc", () => {
    const missing = registryMethods().filter((method) => !hasOwnerRpcMethod(method));
    expect(missing).toEqual([]);
  });
});
