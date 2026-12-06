import { mkdtempSync, rmSync } from "node:fs";
import { Server as NetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostEngine } from "../engine";
import * as mobileNetwork from "../mobile/mobile-network";
import { createHostServer } from "../server";
import { HostStore } from "../store";

const TAILNET_ADDRESS = "100.97.82.0";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
  vi.restoreAllMocks();
});

async function startHost(directory: string) {
  const store = new HostStore(join(directory, "host.db"));
  const engine = new HostEngine(store, {});
  const server = await createHostServer(engine, ["codex"]);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    await server.closeResources();
    await engine.close();
    await store.close();
    throw error;
  }
  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}/rpc`;
  const call = async (method: string, params: unknown, token: string) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        version: 1,
        environmentId: store.environmentId,
        method,
        params,
      }),
    });
    return {
      status: response.status,
      value: (await response.json()) as { result?: any; error?: string },
    };
  };
  let closed = false;
  const stop = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await server.closeResources();
    await engine.close();
    await store.close();
  };
  cleanups.push(stop);
  return { store, engine, server, call, stop };
}

describe("Tailscale phone listener restart persistence (#1511)", () => {
  it("closes the Tailscale listener on shutdown and restores it ready after Host restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-tailnet-restart-"));
    cleanups.push(async () => {
      rmSync(directory, { recursive: true, force: true });
    });

    vi.spyOn(mobileNetwork, "currentNetworkInterfaces").mockReturnValue({
      Tailscale: [
        {
          address: TAILNET_ADDRESS,
          netmask: "255.255.255.255",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: `${TAILNET_ADDRESS}/32`,
        },
      ],
    });

    const boundPorts = new Map<number, NetServer>();
    const serverPorts = new WeakMap<NetServer, number>();
    const realListen = NetServer.prototype.listen;
    const realAddress = NetServer.prototype.address;
    const realClose = NetServer.prototype.close;

    vi.spyOn(NetServer.prototype, "listen").mockImplementation(function (
      this: NetServer,
      ...args: unknown[]
    ) {
      if (typeof args[0] === "number" && args[1] === TAILNET_ADDRESS) {
        const port = args[0] === 0 ? 44000 + boundPorts.size : args[0];
        const callback = typeof args[2] === "function" ? (args[2] as () => void) : undefined;
        if (boundPorts.has(port)) {
          queueMicrotask(() => {
            this.emit("error", Object.assign(new Error("busy"), { code: "EADDRINUSE" }));
          });
          return this;
        }
        boundPorts.set(port, this);
        serverPorts.set(this, port);
        queueMicrotask(() => {
          this.emit("listening");
          callback?.();
        });
        return this;
      }
      return realListen.apply(this, args as Parameters<typeof realListen>);
    });

    vi.spyOn(NetServer.prototype, "address").mockImplementation(function (this: NetServer) {
      const port = serverPorts.get(this);
      if (port !== undefined) return { address: TAILNET_ADDRESS, port, family: "IPv4" };
      return realAddress.call(this);
    });

    vi.spyOn(NetServer.prototype, "close").mockImplementation(function (
      this: NetServer,
      callback?: (err?: Error) => void,
    ) {
      const port = serverPorts.get(this);
      if (port !== undefined) {
        serverPorts.delete(this);
        if (boundPorts.get(port) === this) boundPorts.delete(port);
        queueMicrotask(() => {
          this.emit("close");
          callback?.();
        });
        return this;
      }
      return realClose.call(this, callback);
    });

    const firstHost = await startHost(directory);
    const owner = await firstHost.store.issueDevice("Desktop", "desktop", true);

    const before = await firstHost.call("mobile.access.status", { mode: "tailscale" }, owner.token);
    expect(before.status).toBe(200);
    expect(before.value.result).toMatchObject({
      mode: "tailscale",
      state: "setup-required",
      addresses: [TAILNET_ADDRESS],
    });

    const enabled = await firstHost.call(
      "mobile.access.enable",
      { mode: "tailscale" },
      owner.token,
    );
    expect(enabled.status).toBe(200);
    expect(enabled.value.result).toMatchObject({
      mode: "tailscale",
      state: "ready",
      endpoint: expect.stringMatching(/^http:\/\/100\.97\.82\.0:\d+$/),
      lanKey: expect.any(String),
      tls: expect.objectContaining({
        endpoint: expect.stringMatching(/^wss:\/\/100\.97\.82\.0:\d+\/ws$/),
        caSpkiPin: expect.any(String),
      }),
    });
    expect(boundPorts.size).toBe(2);

    await firstHost.stop();
    expect(boundPorts.size).toBe(0);

    const restartedHost = await startHost(directory);
    await vi.waitFor(async () => {
      const status = await restartedHost.call(
        "mobile.access.status",
        { mode: "tailscale" },
        owner.token,
      );
      expect(status.status).toBe(200);
      expect(status.value.result).toMatchObject({
        mode: "tailscale",
        state: "ready",
        endpoint: enabled.value.result.endpoint,
        lanKey: enabled.value.result.lanKey,
        tls: expect.objectContaining({
          endpoint: enabled.value.result.tls.endpoint,
          caSpkiPin: enabled.value.result.tls.caSpkiPin,
        }),
      });
    });

    const described = await restartedHost.call("environment.describe", {}, owner.token);
    expect(described.status).toBe(200);
    expect(described.value.result.mobileRoutes).toEqual(
      expect.arrayContaining([
        {
          endpoint: enabled.value.result.endpoint,
          lanKey: enabled.value.result.lanKey,
        },
      ]),
    );
    expect(described.value.result.mobileTlsTailnet).toMatchObject({
      endpoint: enabled.value.result.tls.endpoint,
      caSpkiPin: enabled.value.result.tls.caSpkiPin,
    });

    await restartedHost.stop();
    expect(boundPorts.size).toBe(0);
  });
});
