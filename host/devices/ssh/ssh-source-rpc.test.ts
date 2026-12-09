import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callRoomDevice } from "../../assistant/room/assistant-room-devices";
import {
  conversationToolCatalog,
  sessionConversationToolCatalog,
} from "../../conversation/conversation-tools";
import { bindNativeDevicesOwner } from "../../ports/native-devices";
import { HostStore } from "../../store";
import {
  DEVICE_SOURCES_SSH_CAPABILITY,
  NATIVE_DEVICES_RPC_SCHEMAS,
  DEVICE_LIFECYCLE_RPC_SCHEMAS,
} from "../../../src/shared/model/host-contracts/native-devices";
import { runnerBundleFromBytes } from "./ssh-bootstrap";
import { compositeDeviceId, sshSourceIdFor } from "./ssh-endpoint";
import {
  SSH_SOURCES_CAPABILITY,
  SSH_SOURCE_METHODS,
  SshDeviceSources,
  handleSshSourceRpc,
  isSshSourceMethod,
  type SshSourceMethod,
} from "./ssh-source-rpc";
import {
  ENDPOINT,
  fakeRemote,
  fakeRunnerHost,
  type FakeRemoteOptions,
} from "./ssh-fakes.test-support";
import { MAX_SSH_SOURCES } from "./ssh-source-store";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setup(options: FakeRemoteOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ssh-rpc-"));
  const store = new HostStore(join(dir, "host.db"));
  const remote = fakeRemote(options);
  const sources = new SshDeviceSources(store, {
    bundle: async () => runnerBundleFromBytes(Buffer.from("// runner")),
    findClient: () => "ssh",
    spawn: remote.spawn,
    sessionTiming: { handshakeMs: 500, pingMs: 5_000, missLimit: 2, graceMs: 30 },
    bootstrapTiming: { probeMs: 500, uploadMs: 500, finalizeMs: 500 },
  });
  cleanups.push(async () => {
    await sources.dispose();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const rpc = (method: SshSourceMethod, params: Record<string, unknown>, thisComputer = true) =>
    handleSshSourceRpc(sources, { method, params, thisComputer });
  return { sources, remote, rpc, store };
}

describe("devices.sources.* owner RPC", () => {
  it("saves, lists and removes sources from this computer", async () => {
    const { rpc } = setup();
    expect(await rpc("devices.sources.list", {})).toEqual({ sources: [] });
    const saved = (await rpc("devices.sources.save", { serverId: "server-1", name: "Studio" })) as {
      source: { id: string };
    };
    expect(saved.source).toEqual({
      id: sshSourceIdFor("server-1"),
      serverId: "server-1",
      name: "Studio",
      state: "needsDesktop",
    });
    expect(await rpc("devices.sources.list", {})).toEqual({ sources: [saved.source] });
    expect(await rpc("devices.sources.remove", { id: saved.source.id })).toEqual({ removed: true });
    expect(await rpc("devices.sources.list", {})).toEqual({ sources: [] });
  });

  it("limits the list to eight sources", async () => {
    const { rpc } = setup();
    for (let index = 0; index < MAX_SSH_SOURCES; index++)
      await rpc("devices.sources.save", { serverId: `server-${index}`, name: `Mac ${index}` });
    await expect(rpc("devices.sources.save", { serverId: "extra", name: "Extra" })).rejects.toThrow(
      /DEVICE_SSH_SOURCE_LIMIT/,
    );
  });

  it("lets any owner credential read the list but only this computer change it", async () => {
    const { rpc } = setup();
    await expect(rpc("devices.sources.list", {}, false)).resolves.toEqual({ sources: [] });
    for (const [method, params] of [
      ["devices.sources.save", { serverId: "s", name: "n" }],
      ["devices.sources.remove", { id: sshSourceIdFor("s") }],
      ["devices.sources.connect", { id: sshSourceIdFor("s"), endpoint: ENDPOINT }],
    ] as const)
      await expect(rpc(method, params, false)).rejects.toThrow(/DEVICE_SSH_DESKTOP_REQUIRED/);
  });

  it("rejects unexpected parameters", async () => {
    const { rpc } = setup();
    await expect(rpc("devices.sources.list", { extra: 1 })).rejects.toThrow(/Unexpected/);
    await expect(
      rpc("devices.sources.save", { serverId: "s", name: "n", argv: ["-oProxyCommand=x"] }),
    ).rejects.toThrow(/Unexpected/);
    await expect(
      rpc("devices.sources.connect", { id: sshSourceIdFor("s"), endpoint: ENDPOINT, argv: [] }),
    ).rejects.toThrow(/Unexpected/);
  });

  it("refuses to connect an unknown source or an unsupported route", async () => {
    const { rpc } = setup();
    await expect(
      rpc("devices.sources.connect", { id: sshSourceIdFor("gone"), endpoint: ENDPOINT }),
    ).rejects.toThrow(/DEVICE_SOURCE_UNKNOWN/);
    await expect(
      rpc("devices.sources.connect", { id: "nope", endpoint: ENDPOINT }),
    ).rejects.toThrow(/DEVICE_SOURCE_UNKNOWN/);
    const { source } = (await rpc("devices.sources.save", { serverId: "s", name: "n" })) as {
      source: { id: string };
    };
    await expect(
      rpc("devices.sources.connect", { id: source.id, endpoint: { host: "h", httpProxy: {} } }),
    ).rejects.toThrow(/DEVICE_SSH_ROUTE_UNSUPPORTED/);
    await expect(
      rpc("devices.sources.connect", { id: source.id, endpoint: { host: "-oProxyCommand=x" } }),
    ).rejects.toThrow(/DEVICE_SSH_ENDPOINT_INVALID/);
  });

  it("connects with the desktop's endpoint and reports the source, never the endpoint", async () => {
    const { rpc, remote } = setup();
    const { source } = (await rpc("devices.sources.save", { serverId: "s", name: "Studio" })) as {
      source: { id: string };
    };
    const result = (await rpc("devices.sources.connect", {
      id: source.id,
      endpoint: ENDPOINT,
    })) as { source: Record<string, unknown> };
    expect(result.source).toMatchObject({
      id: source.id,
      state: "connected",
      platforms: { ios: true, android: false },
    });
    expect(JSON.stringify(result)).not.toContain(ENDPOINT.host);
    expect(remote.calls[0].args).toContain(ENDPOINT.host);
  });

  it("reports a failed connection in the source instead of throwing", async () => {
    const { rpc } = setup({
      failures: [{ command: /^sh -s$/, code: 255, stderr: "Host key verification failed." }],
    });
    const { source } = (await rpc("devices.sources.save", { serverId: "s", name: "Studio" })) as {
      source: { id: string };
    };
    const result = (await rpc("devices.sources.connect", {
      id: source.id,
      endpoint: ENDPOINT,
    })) as { source: Record<string, unknown> };
    expect(result.source).toMatchObject({ state: "error", error: { code: "DEVICE_SSH_HOST_KEY" } });
  });

  it("reports a source removed while connecting instead of crashing", async () => {
    const children: { stdout: { write: (text: string) => unknown } }[] = [];
    const { rpc } = setup({ rawSession: (child) => void children.push(child) });
    const { source } = (await rpc("devices.sources.save", { serverId: "s", name: "Studio" })) as {
      source: { id: string };
    };
    const connecting = rpc("devices.sources.connect", { id: source.id, endpoint: ENDPOINT }).catch(
      (error: unknown) => error,
    );
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await rpc("devices.sources.remove", { id: source.id });
    children[0].stdout.write('{"t":"hello","v":1,"platform":"darwin","node":"v22.12.0"}\n');
    const error = await connecting;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/DEVICE_SOURCE_UNKNOWN/);
  });

  it("removing a connected source ends its session", async () => {
    const runner = fakeRunnerHost();
    const { rpc } = setup({ host: runner });
    const { source } = (await rpc("devices.sources.save", { serverId: "s", name: "Studio" })) as {
      source: { id: string };
    };
    await rpc("devices.sources.connect", { id: source.id, endpoint: ENDPOINT });
    await rpc("devices.sources.remove", { id: source.id });
    expect(runner.dispose).toHaveBeenCalledTimes(1);
  });

  it("offers saved sources as agent machines and refuses unsaved ones", async () => {
    const { sources } = setup();
    await sources.save("server-1", "Studio Mac");
    expect(await sources.machines()).toEqual([
      { id: sshSourceIdFor("server-1"), name: "Studio Mac", kind: "sshDevices" },
    ]);
    await expect(sources.host(sshSourceIdFor("other"))).rejects.toThrow(/DEVICE_SOURCE_UNKNOWN/);
  });
});

describe("ingress and catalogs", () => {
  it("keeps the methods out of every agent, Room and voice catalog", () => {
    const names = [...conversationToolCatalog(true), ...sessionConversationToolCatalog()].flatMap(
      (tool) => [tool.action, tool.name],
    );
    expect(names.filter((name) => /devices[._]sources/.test(name))).toEqual([]);
    for (const method of SSH_SOURCE_METHODS) {
      expect(isSshSourceMethod(method)).toBe(true);
      expect(names).not.toContain(method);
    }
    expect(isSshSourceMethod("devices.list")).toBe(false);
  });

  it("advertises the capability from the environment", () => {
    expect(SSH_SOURCES_CAPABILITY).toBe("devices.sources.ssh.v1");
    expect(DEVICE_SOURCES_SSH_CAPABILITY).toBe("devices.sources.ssh.v1");
    const environment = readFileSync(join(__dirname, "../../server/environment.ts"), "utf8");
    expect(environment).toContain("DEVICE_SOURCES_SSH_CAPABILITY,");
  });

  it("registers the owner methods with a deadline and refuses Room use of composite ids", async () => {
    const ownerRpc = readFileSync(join(__dirname, "../../server/owner-rpc.ts"), "utf8");
    for (const method of SSH_SOURCE_METHODS)
      expect(ownerRpc).toContain(`"${method}": handleDevicesRpc`);
    expect(ownerRpc).toContain('"devices.sources.connect": 200_000');
    const composite = compositeDeviceId(sshSourceIdFor("s"), "emulator-5554");
    await expect(
      callRoomDevice(
        {} as never,
        {} as never,
        "devices.capture",
        { deviceId: composite },
        { threadId: "thread", signal: new AbortController().signal },
        async () => true,
        async () => true,
      ),
    ).rejects.toThrow(/focused session/);
  });
});

describe("sourceId on whole-host device calls", () => {
  const id = sshSourceIdFor("server-1");
  it("accepts a well-formed source id and nothing else", () => {
    const list = NATIVE_DEVICES_RPC_SCHEMAS["devices.list"].params;
    expect(list.safeParse({ sourceId: id }).success).toBe(true);
    expect(list.safeParse({ sourceId: "ssh:xyz" }).success).toBe(false);
    expect(list.safeParse({ sourceId: id, extra: 1 }).success).toBe(false);
    expect(
      NATIVE_DEVICES_RPC_SCHEMAS["devices.boot"].params.safeParse({ deviceId: "d", sourceId: id })
        .success,
    ).toBe(false);
    expect(
      DEVICE_LIFECYCLE_RPC_SCHEMAS["devices.setup"].params.safeParse({
        agentAccess: true,
        sourceId: id,
      }).success,
    ).toBe(true);
  });

  function owner(source: unknown) {
    const host = {
      source,
      list: vi.fn(),
      control: { holders: async () => new Map() },
    };
    const store = { db: { withAuthorization: async (_a: unknown, run: () => unknown) => run() } };
    return bindNativeDevicesOwner(
      { store: store as never, host: host as never, previews: {} as never },
      "principal",
      async () => true,
    );
  }
  const retain = () => {};

  it("selects the source for whole-host calls", async () => {
    const list = vi.fn(async () => ({ devices: [], errors: [] }));
    const source = vi.fn(async () => ({ list }));
    const result = await owner(source).call("devices.list", { sourceId: id }, retain);
    expect(source).toHaveBeenCalledWith(id);
    expect(list).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ devices: [], errors: [] });
  });

  it("refuses an invalid source id, a host without sources and device-scoped use", async () => {
    await expect(
      owner(vi.fn()).call("devices.list", { sourceId: "ssh:xyz" }, retain),
    ).rejects.toThrow();
    await expect(owner(undefined).call("devices.list", { sourceId: id }, retain)).rejects.toThrow(
      /DEVICE_SOURCE_UNKNOWN/,
    );
    await expect(
      owner(vi.fn()).call("devices.boot", { sourceId: id, deviceId: "d" }, retain),
    ).rejects.toThrow(/whole-host/);
  });
});
