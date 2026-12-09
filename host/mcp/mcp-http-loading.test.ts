import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpHttp } from "./mcp-http";
import { McpHub } from "./hub/hub";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(withProjectCredentials = false) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-loading-"));
  dirs.push(dir);
  const resetPublications = vi.fn();
  const memoryStops: { name: string; scope: string; rssBytes: number; at: number }[] = [];
  const hub = {
    dataDir: dir,
    resetPublications,
    memoryReport: () => ({ memoryLimitBytes: 2 * 1024 ** 3, memoryStops }),
    oauthSignedIn: async () => withProjectCredentials,
    oauthServerRef: McpHub.prototype.oauthServerRef,
    oauthProjectScoped: async () => false,
    hubConnects: async ({ kind }: { kind: string }) => kind === "stdio" || withProjectCredentials,
    discoveryStatus: async () => undefined,
    projectCredentialsFor: async (cwd: string | undefined, { name }: { name: string }) =>
      cwd && withProjectCredentials && (name === "alpha" || name === "remote")
        ? { scope: "project", values: { TOKEN: "SECRET" } }
        : undefined,
    inventory: async () => [
      {
        name: "zeta",
        kind: "stdio",
        source: "claude",
        sources: ["claude"],
        aliases: [],
        command: "SECRET-cmd",
        args: ["SECRET-arg"],
        env: { TOKEN: "SECRET" },
      },
      {
        name: "alpha",
        kind: "stdio",
        source: "claude",
        sources: ["claude"],
        aliases: [{ provider: "claude", name: "alpha" }],
        command: "x",
        args: [],
        env: {},
      },
      {
        name: "remote",
        kind: "http",
        source: "codex",
        sources: ["codex"],
        aliases: [],
        url: "https://SECRET.example/mcp",
        headers: { Authorization: "SECRET" },
      },
    ],
  };
  const store = {
    ready: Promise.resolve(),
    authenticated: async (token: string) => token === "owner",
    db: {
      exec: async () => {},
      withAuthorization: async (_check: unknown, run: () => Promise<unknown>) => await run(),
    },
  };
  const http = new McpHttp({ store, hub } as never);
  const call = async (method: string, input: Record<string, unknown>, token = "owner") => {
    let body = "";
    const handled = await http.rpc(method, input, token, {
      end: (text: string) => (body = text),
    } as never);
    return { handled, result: body ? JSON.parse(body).result : undefined };
  };
  return {
    dir,
    call,
    resetPublications,
    memoryStops,
    file: join(dir, "mcp-hub", "loading.json"),
  };
}

describe("mcp.hub.loading owner RPCs", () => {
  it("rejects callers without an owner credential", async () => {
    const s = setup();
    await expect(s.call("mcp.hub.loading.get", {}, "nobody")).rejects.toThrow(/Owner device/);
    await expect(
      s.call("mcp.hub.loading.set", { mode: "always", direct: [] }, "x"),
    ).rejects.toThrow(/Owner device/);
    expect(s.resetPublications).not.toHaveBeenCalled();
  });

  it("returns the default policy and sorted hub-hosted names", async () => {
    const s = setup();
    const { result } = await s.call("mcp.hub.loading.get", {});
    expect(result).toEqual({
      policy: { version: 1, mode: "onDemand", direct: [], revision: 0 },
      corrupt: false,
      managedServers: true,
      connectionChecks: true,
      nativeMcpMayLoad: [],
      builtInSessions: [],
      servers: ["alpha", "zeta"],
      inventory: [
        {
          name: "alpha",
          kind: "stdio",
          source: "claude",
          sources: ["claude"],
          aliases: [{ provider: "claude", name: "alpha" }],
          signedIn: false,
        },
        {
          name: "remote",
          kind: "http",
          source: "codex",
          sources: ["codex"],
          aliases: [],
          signedIn: false,
        },
        {
          name: "zeta",
          kind: "stdio",
          source: "claude",
          sources: ["claude"],
          aliases: [],
          signedIn: false,
        },
      ],
    });
  });

  it("reports memory stops of connections in this view with the limit", async () => {
    const s = setup();
    s.memoryStops.push(
      { name: "zeta", scope: "session", rssBytes: 3 * 1024 ** 3, at: 1_000 },
      { name: "elsewhere", scope: "shared", rssBytes: 5 * 1024 ** 3, at: 2_000 },
    );
    const { result } = await s.call("mcp.hub.loading.get", {});
    expect(result.memoryLimitBytes).toBe(2 * 1024 ** 3);
    expect(result.memoryStops).toEqual([
      { name: "zeta", scope: "session", rssBytes: 3 * 1024 ** 3, at: 1_000 },
    ]);
  });

  it("never exposes launch or endpoint secrets in the inventory", async () => {
    const s = setup();
    const { result } = await s.call("mcp.hub.loading.get", {});
    const text = JSON.stringify(result);
    for (const key of ["command", "args", "env", "url", "headers"])
      expect(text).not.toContain(`"${key}"`);
    expect(text).not.toContain("SECRET");
  });

  it("reports project credentials and offers every hosted connection for session wiring", async () => {
    const s = setup(true);
    const { result } = await s.call("mcp.hub.loading.get", { cwd: s.dir });
    expect(result.servers).toEqual(["alpha", "remote", "zeta"]);
    expect(result.inventory).toEqual([
      expect.objectContaining({ name: "alpha", projectCredentialsConfigured: true }),
      expect.objectContaining({ name: "remote", projectCredentialsConfigured: true }),
      expect.objectContaining({ name: "zeta", projectCredentialsConfigured: false }),
    ]);
    expect(JSON.stringify(result)).not.toContain("SECRET");
  });

  it("validates, persists atomically and resets publications", async () => {
    const s = setup();
    const { result } = await s.call("mcp.hub.loading.set", {
      mode: "onDemand",
      direct: ["alpha"],
      expectedRevision: 0,
    });
    expect(result.policy).toEqual({ version: 1, mode: "onDemand", direct: ["alpha"], revision: 1 });
    expect(JSON.parse(readFileSync(s.file, "utf8")).direct).toEqual(["alpha"]);
    expect(s.resetPublications).toHaveBeenCalledOnce();
    for (const bad of [
      { mode: "sometimes", direct: [] },
      { mode: "always", direct: ["../evil"] },
      { mode: "always" },
    ])
      await expect(s.call("mcp.hub.loading.set", { ...bad, expectedRevision: 1 })).rejects.toThrow(
        /Invalid MCP loading/,
      );
    expect(s.resetPublications).toHaveBeenCalledOnce();
  });

  it("requires a revision for loading policy writes", async () => {
    const s = setup();
    await expect(s.call("mcp.hub.loading.set", { mode: "always", direct: [] })).rejects.toThrow(
      /Invalid MCP loading/,
    );
    await s.call("mcp.hub.loading.set", { mode: "always", direct: [], expectedRevision: 0 });
    await expect(
      s.call("mcp.hub.loading.set", {
        mode: "onDemand",
        direct: [],
        expectedRevision: 0,
      }),
    ).rejects.toThrow(/changed/);
  });

  it("flags a corrupt file and refuses to overwrite it", async () => {
    const s = setup();
    mkdirSync(join(s.dir, "mcp-hub"));
    writeFileSync(s.file, "{not json");
    const { result } = await s.call("mcp.hub.loading.get", {});
    expect(result.corrupt).toBe(true);
    expect(result.policy.mode).toBe("onDemand");
    await expect(
      s.call("mcp.hub.loading.set", { mode: "always", direct: [], expectedRevision: 0 }),
    ).rejects.toThrow(/corrupt/);
    expect(readFileSync(s.file, "utf8")).toBe("{not json");
    expect(s.resetPublications).not.toHaveBeenCalled();
  });

  it("repairs a corrupt file only on the explicit repair flag and keeps the damaged copy", async () => {
    const s = setup();
    mkdirSync(join(s.dir, "mcp-hub"));
    writeFileSync(s.file, "{not json");
    const { result } = await s.call("mcp.hub.loading.set", {
      mode: "onDemand",
      direct: [],
      expectedRevision: 0,
      repair: true,
    });
    expect(result.corrupt).toBe(false);
    expect(readFileSync(`${s.file}.corrupt`, "utf8")).toBe("{not json");
    const { result: read } = await s.call("mcp.hub.loading.get", {});
    expect(read.corrupt).toBe(false);
  });
});

describe("mcp.oauth owner RPCs", () => {
  function oauthSetup() {
    const start = vi.fn(async () => ({
      authorizationUrl: "https://auth.example/authorize",
      expiresAt: 1,
    }));
    const signOut = vi.fn(async () => undefined);
    const hub = {
      dataDir: "unused",
      inventory: async () => [
        { name: "remote", kind: "http", url: "https://remote.example/mcp" },
        { name: "local", kind: "stdio" },
      ],
      oauthSignedIn: async () => false,
      oauthServerRef: McpHub.prototype.oauthServerRef,
      oauthServerRefWithSecrets: async (
        def: Parameters<McpHub["oauthServerRef"]>[0],
        cwd?: string,
      ) => McpHub.prototype.oauthServerRef(def, cwd),
      oauth: {
        start,
        signOut,
        status: async (servers: { name: string }[]) =>
          servers.map((server) => ({ name: server.name, state: "none" })),
      },
    };
    const store = {
      ready: Promise.resolve(),
      authenticated: async (token: string) => token === "owner",
      db: {
        exec: async () => {},
        withAuthorization: async (_check: unknown, run: () => Promise<unknown>) => await run(),
      },
    };
    const http = new McpHttp({ store, hub } as never);
    const call = async (method: string, input: Record<string, unknown>, token = "owner") => {
      let body = "";
      await http.rpc(method, input, token, { end: (text: string) => (body = text) } as never);
      return JSON.parse(body).result;
    };
    return { call, start, signOut };
  }

  it("requires the owner credential before any sign-in work", async () => {
    const s = oauthSetup();
    for (const method of [
      "mcp.oauth.start",
      "mcp.oauth.status",
      "mcp.oauth.signOut",
      "mcp.oauth.cancel",
    ])
      await expect(s.call(method, { name: "remote" }, "nobody")).rejects.toThrow(/Owner device/);
    expect(s.start).not.toHaveBeenCalled();
    expect(s.signOut).not.toHaveBeenCalled();
  });

  it("validates input, only offers http servers and passes the inventory URL", async () => {
    const s = oauthSetup();
    await expect(s.call("mcp.oauth.start", { name: "local" })).rejects.toThrow(
      "Unknown MCP server.",
    );
    await expect(s.call("mcp.oauth.signOut", { name: "a b" })).rejects.toThrow(/Invalid/);
    expect(await s.call("mcp.oauth.status", {})).toEqual({
      servers: [{ name: "remote", state: "none" }],
    });
    expect((await s.call("mcp.oauth.start", { name: "remote" })).authorizationUrl).toContain(
      "https://auth.example",
    );
    expect(s.start).toHaveBeenCalledWith(
      { name: "remote", url: "https://remote.example/mcp" },
      undefined,
    );
    expect(await s.call("mcp.oauth.signOut", { name: "remote" })).toEqual({ signedOut: true });
  });
});
