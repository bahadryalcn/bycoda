import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerRecord } from "../../connections/public/serverInventory";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  supports: vi.fn(),
  invoke: vi.fn(),
  preview: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mock.invoke(...args),
  isTauri: () => true,
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostToolRequest: mock.request,
  hostToolSupports: mock.supports,
  SSH_DEVICE_SOURCES_CAPABILITY: "devices.sources.ssh.v1",
}));
vi.mock("../../connections/public/serverInventory", () => ({
  previewSshConfiguration: mock.preview,
  LOCAL_HOST_REACHABLE_EVENT: "bycoda:local-host-reachable",
}));

import {
  mapSshDeviceEndpoint,
  resolveSshDeviceEndpoint,
  sshDeviceErrorText,
  sshDeviceStateText,
  sshRouteRefusalText,
  sshServerAddress,
  supplySshDeviceSources,
  type SshDeviceSource,
} from "./sshDeviceSources";

const server = (overrides: Partial<ServerRecord> = {}): ServerRecord => ({
  id: "server-1",
  name: "Build Mac",
  kind: "ssh",
  metadata: { tags: [], favorite: false },
  sshEndpoint: { host: "mac.test", port: 22 },
  ...overrides,
});

describe("mapSshDeviceEndpoint", () => {
  it("maps the effective endpoint, preferring it over the editable base", () => {
    const mapped = mapSshDeviceEndpoint(
      server({
        sshEndpoint: { host: "base.test", port: 22 },
        effectiveSshEndpoint: {
          host: "mac.test",
          user: "dev",
          port: 2222,
          identityFile: "C:/keys/id",
          certificateFile: "C:/keys/id-cert.pub",
        },
      }),
    );
    expect(mapped).toEqual({
      ok: true,
      endpoint: {
        host: "mac.test",
        user: "dev",
        port: 2222,
        identityFile: "C:/keys/id",
        certificateFile: "C:/keys/id-cert.pub",
      },
    });
  });

  it("omits empty optional fields", () => {
    expect(mapSshDeviceEndpoint(server())).toEqual({
      ok: true,
      endpoint: { host: "mac.test", port: 22 },
    });
  });

  it("parses legacy and chained jump hosts, including IPv6 and ports", () => {
    const mapped = mapSshDeviceEndpoint(
      server({
        sshEndpoint: {
          host: "mac.test",
          port: 22,
          jumpHost: "ops@bastion.test:2200",
          jumpHosts: ["inner.test", "[fe80::1]:2022", "u@[::1]"],
        },
      }),
    );
    expect(mapped).toEqual({
      ok: true,
      endpoint: {
        host: "mac.test",
        port: 22,
        jumps: [
          { host: "bastion.test", user: "ops", port: 2200 },
          { host: "inner.test" },
          { host: "[fe80::1]", port: 2022 },
          { host: "[::1]", user: "u" },
        ],
      },
    });
  });

  it("keeps IPv6 brackets on the target and brackets a bare IPv6 target", () => {
    const mapped = (host: string) =>
      mapSshDeviceEndpoint(server({ sshEndpoint: { host, port: 22 } }));
    expect(mapped("fe80::1")).toEqual({ ok: true, endpoint: { host: "[fe80::1]", port: 22 } });
    expect(mapped("[fe80::1]")).toEqual({ ok: true, endpoint: { host: "[fe80::1]", port: 22 } });
    expect(mapped("mac.test")).toEqual({ ok: true, endpoint: { host: "mac.test", port: 22 } });
  });

  it.each(["", "@host", "host:0", "host:70000", "host:abc", "a:b:c", "[::1", "[::1]x"])(
    "refuses the unreadable jump %j",
    (jump) => {
      expect(
        mapSshDeviceEndpoint(
          server({ sshEndpoint: { host: "mac.test", port: 22, jumpHosts: [jump] } }),
        ),
      ).toEqual({ ok: false, refusal: "invalidJump" });
    },
  );

  it("refuses more than eight jumps", () => {
    const jumpHosts = Array.from({ length: 9 }, (_, index) => `j${index}.test`);
    expect(
      mapSshDeviceEndpoint(server({ sshEndpoint: { host: "mac.test", port: 22, jumpHosts } })),
    ).toEqual({ ok: false, refusal: "invalidJump" });
  });

  it("refuses unsupported routes locally", () => {
    const base = { host: "mac.test", port: 22 };
    expect(mapSshDeviceEndpoint(server({ kind: "host", sshEndpoint: base }))).toEqual({
      ok: false,
      refusal: "notSsh",
    });
    expect(mapSshDeviceEndpoint(server({ sshEndpoint: undefined }))).toEqual({
      ok: false,
      refusal: "noEndpoint",
    });
    expect(
      mapSshDeviceEndpoint(
        server({ sshEndpoint: { ...base, jumpPolicies: [{ host: "hop.test", port: 22 }] } }),
      ),
    ).toEqual({ ok: false, refusal: "jumpPolicies" });
    expect(
      mapSshDeviceEndpoint(
        server({ sshEndpoint: { ...base, httpProxy: { host: "proxy.test", port: 3128 } } }),
      ),
    ).toEqual({ ok: false, refusal: "httpProxy" });
    expect(mapSshDeviceEndpoint(server(), "powershell")).toEqual({
      ok: false,
      refusal: "powershell",
    });
    expect(mapSshDeviceEndpoint(server(), "posix").ok).toBe(true);
  });

  it("checks refusals on the effective endpoint, where group policies land", () => {
    expect(
      mapSshDeviceEndpoint(
        server({
          effectiveSshEndpoint: {
            host: "mac.test",
            port: 22,
            httpProxy: { host: "proxy.test", port: 3128 },
          },
        }),
      ),
    ).toEqual({ ok: false, refusal: "httpProxy" });
  });

  it("gives every refusal its own copy", () => {
    const texts = (
      ["notSsh", "noEndpoint", "jumpPolicies", "httpProxy", "powershell", "invalidJump"] as const
    ).map(sshRouteRefusalText);
    expect(new Set(texts).size).toBe(6);
  });
});

describe("resolveSshDeviceEndpoint", () => {
  beforeEach(() => mock.preview.mockReset());

  it("reads the shell of a group-managed server before mapping", async () => {
    mock.preview.mockResolvedValue({ configuration: { shellKind: "powershell" } });
    const record = server({
      metadata: {
        tags: [],
        favorite: false,
        sshInheritance: { groupId: "g", fields: [], environment: true },
      },
    });
    expect(await resolveSshDeviceEndpoint(record)).toEqual({ ok: false, refusal: "powershell" });
    expect(mock.preview).toHaveBeenCalledWith("server-1", record.metadata.sshInheritance, true);
  });

  it("skips the preview for a server without group defaults", async () => {
    expect((await resolveSshDeviceEndpoint(server())).ok).toBe(true);
    expect(mock.preview).not.toHaveBeenCalled();
  });
});

describe("source copy", () => {
  it.each([
    ["DEVICE_SSH_CLIENT_MISSING", "Install the OpenSSH client on this computer."],
    ["DEVICE_SSH_NEEDS_DESKTOP", "Open bycoda on this computer to supply the saved server."],
    [
      "DEVICE_SSH_HOST_KEY",
      "Unknown or changed host key. Connect once from Servers and verify it.",
    ],
    ["DEVICE_SSH_AUTH", "The key was refused or needs a passphrase. Load it in the ssh agent."],
    ["DEVICE_SSH_UNREACHABLE", "Could not reach the server (resolve, connect or timeout)."],
    ["DEVICE_SSH_NODE", "Node 22.12 or newer with npm was not found on the server."],
    ["DEVICE_SSH_BOOTSTRAP", "Could not install the device runner (space, permissions, digest)."],
    ["DEVICE_SSH_DISCONNECTED", "Connection lost; the last action may not have run."],
    [
      "DEVICE_SSH_ROUTE_UNSUPPORTED",
      "This server's routing or shell is not supported for devices.",
    ],
  ])("maps %s to clear copy", (code, text) => {
    expect(sshDeviceErrorText({ code, message: "raw host message" })).toBe(text);
  });

  it("passes remote SDK and simulator errors through unchanged", () => {
    expect(sshDeviceErrorText({ code: "DEVICE_IOS_BOOT", message: "Simulator failed" })).toBe(
      "Simulator failed",
    );
  });

  it("describes each state, with an error's mapped copy for the error state", () => {
    const base: SshDeviceSource = {
      id: "ssh:0123456789abcdef",
      serverId: "server-1",
      name: "Build Mac",
      state: "connected",
    };
    expect(sshDeviceStateText(base)).toBe("Connected");
    expect(sshDeviceStateText({ ...base, state: "connecting" })).toBe("Connecting…");
    expect(sshDeviceStateText({ ...base, state: "needsDesktop" })).toBe(
      "Waiting for this computer",
    );
    expect(sshDeviceStateText({ ...base, state: "disconnected" })).toBe("Not connected");
    expect(
      sshDeviceStateText({
        ...base,
        state: "error",
        error: { code: "DEVICE_SSH_AUTH", message: "x" },
      }),
    ).toBe("The key was refused or needs a passphrase. Load it in the ssh agent.");
    expect(sshDeviceStateText({ ...base, state: "error" })).toBe("Connection failed");
  });

  it("labels a server by user and host", () => {
    expect(
      sshServerAddress(
        server({ effectiveSshEndpoint: { host: "mac.test", user: "dev", port: 22 } }),
      ),
    ).toBe("dev@mac.test");
    expect(sshServerAddress(server())).toBe("mac.test");
  });

  it("refuses a saved server whose inherited group failed resolution instead of falling back to raw sshEndpoint", async () => {
    const broken = server({
      effectiveSshEndpoint: undefined,
      configurationError: "Selected SSH group no longer exists",
    });
    expect(mapSshDeviceEndpoint(broken)).toEqual({ ok: false, refusal: "configurationError" });
    expect(await resolveSshDeviceEndpoint(broken)).toEqual({
      ok: false,
      refusal: "configurationError",
    });
    expect(sshRouteRefusalText("configurationError")).toBe("Invalid configuration");
  });
});

describe("supplySshDeviceSources", () => {
  const waiting: SshDeviceSource = {
    id: "ssh:0123456789abcdef",
    serverId: "server-1",
    name: "Build Mac",
    state: "needsDesktop",
  };
  beforeEach(() => {
    mock.request.mockReset();
    mock.supports.mockReset().mockResolvedValue(true);
    mock.invoke.mockReset().mockResolvedValue([server()]);
    mock.preview.mockReset();
  });

  it("does nothing on a Host without the capability", async () => {
    mock.supports.mockResolvedValue(false);
    expect(await supplySshDeviceSources()).toBeUndefined();
    expect(mock.request).not.toHaveBeenCalled();
  });

  it("sends the saved server's endpoint for each source in state needsDesktop only", async () => {
    const connected: SshDeviceSource = {
      ...waiting,
      id: "ssh:fedcba9876543210",
      state: "connected",
    };
    mock.request.mockImplementation(async (_cwd, _capability, method) =>
      method === "devices.sources.list"
        ? { sources: [waiting, connected] }
        : { source: { ...waiting, state: "connected" } },
    );
    const result = await supplySshDeviceSources();
    const connects = mock.request.mock.calls.filter(
      (call) => call[2] === "devices.sources.connect",
    );
    expect(connects).toHaveLength(1);
    expect(connects[0]?.[3]).toEqual({
      id: waiting.id,
      endpoint: { host: "mac.test", port: 22 },
    });
    expect(result?.sources.map((source) => source.state)).toEqual(["connected", "connected"]);
    expect(result?.problems).toEqual({});
  });

  it("reports a removed server or refused route without calling connect", async () => {
    mock.request.mockResolvedValue({
      sources: [waiting, { ...waiting, id: "ssh:1111111111111111", serverId: "gone" }],
    });
    mock.invoke.mockResolvedValue([
      server({
        sshEndpoint: { host: "mac.test", port: 22, httpProxy: { host: "p.test", port: 3128 } },
      }),
    ]);
    const result = await supplySshDeviceSources();
    expect(mock.request.mock.calls.some((call) => call[2] === "devices.sources.connect")).toBe(
      false,
    );
    expect(result?.problems[waiting.id]).toBe(sshRouteRefusalText("httpProxy"));
    expect(result?.problems["ssh:1111111111111111"]).toBe(
      "The saved server was removed. Remove this source too.",
    );
  });

  it("keeps one source's failure from stopping the others and shares concurrent runs", async () => {
    const second = { ...waiting, id: "ssh:2222222222222222", serverId: "server-2" };
    mock.invoke.mockResolvedValue([server(), server({ id: "server-2" })]);
    mock.request.mockImplementation(async (_cwd, _capability, method, params) => {
      if (method === "devices.sources.list") return { sources: [waiting, second] };
      if (params.id === waiting.id) throw new Error("Host refused");
      return { source: { ...second, state: "connected" } };
    });
    const [first, again] = await Promise.all([supplySshDeviceSources(), supplySshDeviceSources()]);
    expect(first).toBe(again);
    expect(first?.problems[waiting.id]).toBe("Host refused");
    expect(first?.sources.find((source) => source.id === second.id)?.state).toBe("connected");
    expect(
      mock.request.mock.calls.filter((call) => call[2] === "devices.sources.list"),
    ).toHaveLength(1);
  });
});
