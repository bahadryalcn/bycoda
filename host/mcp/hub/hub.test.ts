import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseExternalMcp,
  withExternalMcpArgs,
} from "../../../src/integrations/harness/core/externalMcpLaunch";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { McpHub, sharingOf } from "./hub";
import type { InventoryDefinition } from "./inventory";
import { AtomicWritePublishedError, writeFileAtomic } from "../../storage/atomic-write";

const atomicMock = vi.hoisted(() => ({
  realWrite: undefined as typeof writeFileAtomic | undefined,
}));
const fsHooks = vi.hoisted(() => ({
  unlinkErrorFor: undefined as undefined | ((target: string) => Error | undefined),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      const error = fsHooks.unlinkErrorFor?.(String(args[0]));
      if (error) throw error;
      return actual.unlink(...args);
    },
  };
});
vi.mock("../../storage/atomic-write", async (original) => {
  const actual = await original<typeof import("../../storage/atomic-write")>();
  atomicMock.realWrite = actual.writeFileAtomic;
  return { ...actual, writeFileAtomic: vi.fn(actual.writeFileAtomic) };
});

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-hub-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  fsHooks.unlinkErrorFor = undefined;
  if (atomicMock.realWrite) vi.mocked(writeFileAtomic).mockImplementation(atomicMock.realWrite);
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

it("manages Hub servers at machine and project scope without provider configuration", async () => {
  const machine = tempDir();
  const project = tempDir();
  const other = tempDir();
  const secrets = new Map<string, string>();
  const hub = new McpHub({
    dataDir: machine,
    inventory: async () => [],
    files: noUserFiles(machine),
    accountDirs: noAccounts,
    policy: async () => ({ version: 1, mode: "always", direct: [] }),
    projectCredentialValues: {
      get: async (key) => secrets.get(key),
      set: async (key, value) => {
        secrets.set(key, value);
      },
      delete: async (key) => {
        secrets.delete(key);
      },
    },
  });
  const authorize = vi.fn(async () => {});
  const name = "service";
  const config = { url: "https://one.example/mcp" };
  const added = await hub.manageServer({ action: "add", name, config }, undefined, authorize);
  if (!("revision" in added)) throw new Error("Expected a server.");
  const [machineEntry] = await hub.inventory();
  expect(machineEntry).toMatchObject({
    kind: "http",
    url: config.url,
    aliases: [],
    managed: { name, scope: "user" },
  });
  expect((await hub.inventory(other))[0]?.name).toBe(machineEntry.name);
  // A server added in bycoda is reached through the Hub's own address, never by its URL.
  expect((await hub.publication("http://host", other)).servers).toEqual([
    expect.objectContaining({ kind: "http", url: `http://host/mcp/ext/${machineEntry.name}` }),
  ]);
  await hub.setProjectCredentials(undefined, machineEntry.name, { Authorization: "machine" });
  await hub.setProjectCredentials(project, machineEntry.name, { Authorization: "project" });
  expect((await hub.projectCredentialsFor(project, machineEntry))?.values).toEqual({
    authorization: "Bearer project",
  });
  expect((await hub.projectCredentialsFor(other, machineEntry))?.values).toEqual({
    authorization: "Bearer machine",
  });
  await hub.manageServer(
    { action: "add", name, config: { command: "fixture", args: ["--stdio"] } },
    project,
    authorize,
  );
  // The same label on a different server is a second connection, not an override.
  const projectStdio = expect.objectContaining({
    kind: "stdio",
    command: "fixture",
    managed: expect.objectContaining({ scope: "project" }),
  });
  expect(await hub.inventory(project)).toEqual([
    expect.objectContaining({ kind: "http", managed: expect.objectContaining({ scope: "user" }) }),
    projectStdio,
  ]);
  expect(
    (await hub.publication("http://host", project)).servers.map((server) => server.kind),
  ).toEqual(["http", "stdio"]);
  const disabled = await hub.manageServer(
    { action: "setEnabled", name, revision: added.revision, enabled: false },
    undefined,
    authorize,
  );
  if (!("revision" in disabled)) throw new Error("Expected a server.");
  expect(await hub.inventory(other)).toEqual([]);
  expect(await hub.inventory(project)).toEqual([projectStdio]);
  expect((await hub.inventory(other, true))[0]?.managed?.enabled).toBe(false);
  await expect(
    hub.manageServer({ action: "remove", name, revision: added.revision }, undefined, authorize),
  ).rejects.toThrow("changed");
  const updated = await hub.manageServer(
    {
      action: "update",
      name,
      revision: disabled.revision,
      config: { url: "https://two.example/mcp" },
    },
    undefined,
    authorize,
  );
  if (!("revision" in updated)) throw new Error("Expected a server.");
  expect((await hub.inventory(undefined, true))[0]).toMatchObject({
    name: machineEntry.name,
    url: "https://two.example/mcp",
  });
  await hub.manageServer(
    { action: "remove", name, revision: updated.revision },
    undefined,
    authorize,
  );
  expect(await hub.inventory(undefined, true)).toEqual([]);
  expect(await hub.inventory(project)).toHaveLength(1);
  expect(authorize).toHaveBeenCalledTimes(5);
});

it("lets a project connection replace the machine one for the same server and choose its sharing", async () => {
  const machine = tempDir();
  const project = tempDir();
  const hub = hubWith(machine, []);
  const authorize = async () => {};
  const config = { command: "npx", args: ["-y", "hostinger-api-mcp"] };
  await hub.manageServer({ action: "add", name: "hostinger", config }, undefined, authorize);
  const added = await hub.manageServer(
    {
      action: "add",
      name: "hostinger-client",
      config: { command: "cmd", args: ["/c", "npx", "hostinger-api-mcp@latest"] },
    },
    project,
    authorize,
  );
  if (!("revision" in added)) throw new Error("Expected a server.");
  const [machineEntry] = await hub.inventory();
  const [effective, ...rest] = await hub.inventory(project);
  expect(rest).toEqual([]);
  expect(effective).toMatchObject({
    name: machineEntry.name,
    overridesGlobal: true,
    managed: { name: "hostinger-client", scope: "project" },
  });
  expect(sharingOf(effective)).toBe("session");
  await hub.manageServer(
    {
      action: "setSharing",
      name: "hostinger-client",
      revision: added.revision,
      sharing: "project",
    },
    project,
    authorize,
  );
  const [shared] = await hub.inventory(project);
  expect(sharingOf(shared)).toBe("project");
  await hub.manageServer(
    {
      action: "setSharing",
      name: "hostinger-client",
      revision: shared.profile!.revision,
      sharing: null,
    },
    project,
    authorize,
  );
  expect(sharingOf((await hub.inventory(project))[0])).toBe("session");
  hub.shutdown();
});

const definition = (
  name: string,
  dir: string,
  env: Record<string, string> = {},
): InventoryDefinition => ({
  name,
  source: "claude",
  sources: ["claude"],
  aliases: [{ provider: "claude", name }],
  kind: "stdio",
  command: process.execPath,
  args: [FIXTURE],
  env: { FAKE_MCP_START_LOG: join(dir, `${name}.starts`), ...env },
});

const withSharing = (def: InventoryDefinition, sharing: "shared"): InventoryDefinition => ({
  ...def,
  profile: { id: def.name, revision: "fixture", scope: "user", enabled: true, sharing },
});

const starts = (dir: string, name: string) => {
  const file = join(dir, `${name}.starts`);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").length : 0;
};

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {} },
};
const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
const call = (text: string, name = "echo") => ({
  jsonrpc: "2.0",
  id: 3,
  method: "tools/call",
  params: { name, arguments: { text } },
});

const noAccounts = async () => ({ claude: [], codex: [] });
const noUserFiles = (dir: string) => ({
  claudeConfig: join(dir, "no.json"),
  pluginsDir: join(dir, "no-plugins"),
  codexConfig: join(dir, "config.toml"),
});

const hubWith = (
  dir: string,
  defs: InventoryDefinition[],
  extra: Partial<ConstructorParameters<typeof McpHub>[0]> = {},
) =>
  new McpHub({
    dataDir: dir,
    inventory: async () => defs,
    files: noUserFiles(dir),
    accountDirs: noAccounts,
    policy: async () => ({ version: 1, mode: "always", direct: [] }),
    ...extra,
  });

describe("MCP hub children", () => {
  it("does not replay a catalog from a different effective launch folder", async () => {
    const dir = tempDir();
    const a = tempDir();
    const b = tempDir();
    const hub = hubWith(dir, [definition("folder-tools", dir)]);
    try {
      await hub.serve("folder-tools", "a", initialize, a);
      expect(await hub.peek("folder-tools", a)).toBeDefined();
      expect(await hub.peek("folder-tools", b)).toBeUndefined();
    } finally {
      hub.shutdown();
      await vi.waitFor(
        () => {
          // A child pins its cwd on Windows until its process exits.
          rmSync(a, { recursive: true, force: true });
        },
        { timeout: 2_000 },
      );
    }
  });

  it("shares automatically by whole connection name only, never by a command argument", () => {
    const dir = tempDir();
    expect(sharingOf(definition("rea", dir))).toBe("shared");
    for (const def of [
      definition("node_repl", dir),
      definition("rea-copy", dir),
      { ...definition("custom", dir), args: [FIXTURE, "--name=dokploy"] },
    ])
      expect(sharingOf(def)).toBe("session");
  });
  it.skipIf(process.platform !== "win32")(
    "persists credentials in the Windows vault without touching provider config",
    async () => {
      const dir = tempDir();
      const config = join(dir, "config.toml");
      const original = '[mcp_servers.dokploy]\ncommand = "node"\n';
      writeFileSync(config, original);
      const defs = [definition("dokploy", dir)];
      const token = "private-fixture-value";
      const hub = hubWith(dir, defs);
      await hub.setProjectCredentials(dir, "dokploy", { DOKPLOY_API_KEY: token });
      hub.shutdown();
      expect(readFileSync(config, "utf8")).toBe(original);
      const encrypted = join(dir, "mcp-hub", "project-credentials", "vault", "tokens.enc");
      expect(readFileSync(encrypted).includes(Buffer.from(token))).toBe(false);
      const reopened = hubWith(dir, defs);
      await expect(reopened.projectCredentialStatus(dir, "dokploy")).resolves.toEqual({
        kind: "stdio",
        configured: true,
      });
      await reopened.clearProjectCredentials(dir, "dokploy");
      expect((await reopened.projectCredentialStatus(dir, "dokploy")).configured).toBe(false);
      reopened.shutdown();
    },
  );

  it("launches an inherited shared stdio server with the selected project's credentials", async () => {
    const dir = tempDir();
    const other = tempDir();
    const values = new Map<string, string>();
    const defs = [
      withSharing(
        definition("dokploy", dir, { FAKE_MCP_PROJECT_TOKEN: "provider-value" }),
        "shared",
      ),
    ];
    const options = {
      projectCredentialValues: {
        get: async (ref: string) => values.get(ref),
        set: async (ref: string, value: string) => {
          values.set(ref, value);
        },
        delete: async (ref: string) => {
          values.delete(ref);
        },
      },
    };
    const writer = hubWith(dir, defs, options);
    await writer.setProjectCredentials(dir, "dokploy", { FAKE_MCP_PROJECT_TOKEN: "first-value" });
    await writer.setProjectCredentials(other, "dokploy", {
      FAKE_MCP_PROJECT_TOKEN: "second-value",
    });
    writer.shutdown();
    const hub = hubWith(dir, defs, options);
    const readToken = async (cwd?: string) =>
      (await hub.serve("dokploy", "same-session", call("", "profile-check"), cwd))?.result
        .structuredContent.account;
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    try {
      expect(await readToken(dir)).toBe(hash("first-value"));
      expect(await readToken(other)).toBe(hash("second-value"));
      expect(await readToken()).toBe(hash("provider-value"));
      expect(
        (await hub.serve("dokploy", "same-session", call("", "project-env"), dir))?.result
          .content[0].text,
      ).toBe("[secret:mcp]");
      await hub.setProjectCredentials(dir, "dokploy", { FAKE_MCP_PROJECT_TOKEN: "updated-value" });
      expect(await readToken(dir)).toBe(hash("updated-value"));
      await hub.clearProjectCredentials(dir, "dokploy");
      expect(await readToken(dir)).toBe(hash("provider-value"));
      expect(await readToken(other)).toBe(hash("second-value"));
    } finally {
      hub.shutdown();
    }
  });

  it("fills the cache once, then serves initialize and tools/list without starting a child", async () => {
    const dir = tempDir();
    const defs = [definition("fake-a", dir)];
    const first = hubWith(dir, defs);
    const filled = await first.serve("fake-a", "session-1", initialize);
    expect(filled?.result).toMatchObject({ serverInfo: { name: "fake" } });
    expect(starts(dir, "fake-a")).toBe(1);
    first.shutdown();

    const second = hubWith(dir, defs);
    await second.serve("fake-a", "session-2", initialize);
    const tools = await second.serve("fake-a", "session-2", list);
    expect(tools?.result.tools[0].name).toBe("echo");
    expect(starts(dir, "fake-a")).toBe(1);
    expect((await second.status()).running).toBe(0);
    second.shutdown();
  });

  it("starts the child on tools/call and remaps each client id", async () => {
    const dir = tempDir();
    const hub = hubWith(dir, [definition("fake-a", dir)]);
    const reply = await hub.serve("fake-a", "session-1", { ...call("hi"), id: "client-9" });
    expect(reply?.id).toBe("client-9");
    expect(reply?.result.content[0].text).toMatch(/^hi:\d+$/);
    expect(starts(dir, "fake-a")).toBe(1);
    hub.shutdown();
  });

  it("returns undefined for notifications and does not start a child for them", async () => {
    const dir = tempDir();
    const hub = hubWith(dir, [definition("fake-a", dir)]);
    expect(
      await hub.serve("fake-a", "session-1", {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    ).toBeUndefined();
    expect(starts(dir, "fake-a")).toBe(0);
    hub.shutdown();
  });

  it("stops an idle child and restarts it on the next call", async () => {
    const dir = tempDir();
    const hub = hubWith(dir, [definition("fake-a", dir)], { idleMs: { session: 50 } });
    await hub.serve("fake-a", "session-1", call("one"));
    expect((await hub.status()).running).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await hub.status()).running).toBe(0);
    await hub.serve("fake-a", "session-1", call("two"));
    expect(starts(dir, "fake-a")).toBe(2);
    hub.shutdown();
  });

  it("shares one child when explicitly selected and isolates automatic servers", async () => {
    const dir = tempDir();
    const shared = hubWith(dir, [withSharing(definition("rea", dir), "shared")]);
    await shared.serve("rea", "session-1", call("a"));
    await shared.serve("rea", "session-2", call("b"));
    expect(starts(dir, "rea")).toBe(1);
    expect((await shared.status()).running).toBe(1);
    shared.shutdown();

    const isolated = hubWith(dir, [definition("fake-a", dir)]);
    await isolated.serve("fake-a", "session-1", call("a"));
    await isolated.serve("fake-a", "session-2", call("b"));
    expect(starts(dir, "fake-a")).toBe(2);
    expect((await isolated.status()).running).toBe(2);
    isolated.shutdown();
  });

  it("measures cold start and CPU for eight concurrent session calls through the Hub", async () => {
    async function measure(name: string, sharing?: "shared") {
      const dir = tempDir();
      const def = definition(name, dir);
      const hub = hubWith(dir, [sharing ? withSharing(def, sharing) : def], {
        policy: async () => ({ version: 1, mode: "always", direct: [] }),
      });
      try {
        const published = await hub.publication("http://127.0.0.1:1/mcp/conversation");
        expect(published.servers[0]).toMatchObject({ name, kind: "stdio" });
        const start = performance.now();
        const replies = await Promise.all(
          Array.from({ length: 8 }, (_, index) =>
            hub.serve(name, `measure-${index}`, call("", "measure-start")),
          ),
        );
        const wallMs = performance.now() - start;
        const processes = new Map<number, number>();
        for (const reply of replies) {
          const { pid, cpu } = reply?.result?.structuredContent ?? {};
          const ms = (cpu.user + cpu.system) / 1000;
          processes.set(pid, Math.max(ms, processes.get(pid) ?? 0));
        }
        return {
          processes: starts(dir, name),
          distinctPids: processes.size,
          cpuMs: Number([...processes.values()].reduce((sum, ms) => sum + ms, 0).toFixed(1)),
          wallMs: Number(wallMs.toFixed(1)),
        };
      } finally {
        await hub.shutdown();
      }
    }
    const perSession = await measure("isolated");
    const shared = await measure("rea", "shared");
    expect(perSession).toMatchObject({ processes: 8, distinctPids: 8 });
    expect(shared).toMatchObject({ processes: 1, distinctPids: 1 });
    console.info("MCP Hub eight-session fixture", { perSession, shared });
  });

  it("returns a JSON-RPC error when the child crashes, then restarts on the next call", async () => {
    const dir = tempDir();
    const hub = hubWith(dir, [definition("fake-a", dir)]);
    const crashed = await hub.serve("fake-a", "session-1", call("x", "crash"));
    expect(crashed?.error?.code).toBe(-32603);
    expect(crashed?.error?.message).toContain("exited");
    const recovered = await hub.serve("fake-a", "session-1", call("again"));
    expect(recovered?.result.content[0].text).toMatch(/^again:\d+$/);
    expect(starts(dir, "fake-a")).toBe(2);
    hub.shutdown();
  });

  it("evicts idle shared children before perSession ones at the cap", async () => {
    const dir = tempDir();
    const hub = hubWith(
      dir,
      [definition("fake-a", dir), definition("rea", dir), definition("fake-b", dir)],
      { maxChildren: 2 },
    );
    await hub.serve("fake-a", "session-1", call("a"));
    await hub.serve("rea", "shared", call("r"));
    // A child lists its tools after the handshake, and a child with a request in flight is never evicted.
    await vi.waitFor(async () =>
      expect((await hub.status()).children.map((child) => child.pending)).toEqual([0, 0]),
    );
    await hub.serve("fake-b", "session-2", call("b"));
    const status = await hub.status();
    expect(status.running).toBe(2);
    expect(status.children.map((child) => child.name).sort()).toEqual(["fake-a", "fake-b"]);
    hub.shutdown();
  });

  it("never runs a child for an unknown or http-only name", async () => {
    const dir = tempDir();
    const hub = hubWith(dir, [
      {
        ...definition("remote", dir),
        kind: "http",
        url: "https://example.test/mcp",
        command: undefined,
        args: undefined,
        env: undefined,
      },
    ]);
    await expect(hub.serve("remote", "s", call("x"))).rejects.toThrow("Unknown MCP server.");
    await expect(hub.serve("missing", "s", call("x"))).rejects.toThrow("Unknown MCP server.");
    hub.shutdown();
  });

  it("reports a spawn failure without leaking launch secrets", async () => {
    const dir = tempDir();
    const secret = "s3cr3t-value-123";
    const broken: InventoryDefinition = {
      ...definition("fake-a", dir, { SECRET_TOKEN: secret }),
      command: join(dir, "no-such-binary-xyz"),
      args: ["--token", secret],
    };
    const hub = hubWith(dir, [broken]);
    const reply = await hub.serve("fake-a", "session-1", call("x"));
    expect(reply?.error?.message).toContain("failed to start");
    expect(JSON.stringify(reply)).not.toContain(secret);
    expect(JSON.stringify(await hub.status())).not.toContain(secret);
    hub.shutdown();
  });

  it("publishes stdio entries as hub URLs and http entries as passthrough", async () => {
    const dir = tempDir();
    const hub = hubWith(dir, [
      definition("fake-a", dir),
      {
        ...definition("remote", dir),
        kind: "http",
        url: "https://example.test/mcp",
        headers: { Authorization: "Bearer ${REMOTE_TOKEN}" },
        command: undefined,
        args: undefined,
        env: undefined,
      },
    ]);
    const published = await hub.publication("http://127.0.0.1:4555");
    expect(published.servers).toEqual([
      expect.objectContaining({
        name: "fake-a",
        kind: "stdio",
        url: "http://127.0.0.1:4555/mcp/ext/fake-a",
      }),
      expect.objectContaining({
        name: "remote",
        kind: "http",
        passthrough: {
          url: "https://example.test/mcp",
          headers: { Authorization: "Bearer ${REMOTE_TOKEN}" },
          aliases: { claude: ["remote"], codex: [], opencode: [] },
        },
      }),
    ]);
    expect(JSON.stringify(published)).not.toContain(FIXTURE);
    expect(published.disable).toEqual({ claude: ["fake-a"], codex: [], opencode: [] });
    hub.shutdown();
  });

  it("publishes codex-safe names and only disables codex servers that exist in config.toml", async () => {
    const dir = tempDir();
    const codexConfig = join(dir, "config.toml");
    writeFileSync(
      codexConfig,
      [
        "[mcp_servers.dokploy]",
        'command = "npx"',
        '[mcp_servers."quoted.name"]',
        'command = "node"',
        "[mcp_servers.off]",
        "enabled = false",
        "[[skills.config]]",
        'path = "/skills/example/SKILL.md"',
        "enabled = false",
        "",
      ].join("\n"),
    );
    const codex = (name: string): InventoryDefinition => ({
      ...definition(name, dir),
      source: "codex",
      sources: ["codex"],
      aliases: [{ provider: "codex", name }],
    });
    const hub = hubWith(
      dir,
      [
        codex("dokploy"),
        codex("quoted.name"),
        codex("ghost"),
        codex("my.server"),
        definition("fake-a", dir),
      ],
      {},
    );
    const published = await hub.publication("http://127.0.0.1:4555");
    const codexNames = Object.fromEntries(
      published.servers.map((server) => [server.name, server.codexName]),
    );
    expect(codexNames).toEqual({
      dokploy: "dokploy-hub",
      "quoted.name": "quoted-name-hub",
      ghost: "ghost",
      "my.server": "my-server",
      "fake-a": "fake-a",
    });
    // `ghost` is not in config.toml, so Codex must not be asked to disable it.
    expect(published.disable.codex).toEqual(["dokploy", "quoted.name"]);
    hub.shutdown();
  });

  it("publishes a session's project servers only when its project is known", async () => {
    const dir = tempDir();
    const global = definition("fake-a", dir);
    const projectServer: InventoryDefinition = {
      ...definition("proj-only", dir),
      source: "claude-project",
      sources: ["claude-project"],
    };
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      files: noUserFiles(dir),
      accountDirs: noAccounts,
      inventory: async (cwd) => (cwd ? [global, projectServer] : [global]),
      projectCwd: async (projectId) => (projectId === "p1" ? join(dir, "app") : undefined),
    });
    const url = "http://127.0.0.1:4555/mcp/conversation";
    const withProject = (await hub.externalMcp(url, "p1")) as {
      externalMcp: { servers: { name: string }[] };
    };
    expect(withProject.externalMcp.servers.map((server) => server.name)).toEqual([
      "fake-a",
      "proj-only",
    ]);
    const globalOnly = (await hub.externalMcp(url, undefined)) as {
      externalMcp: { servers: { name: string }[] };
    };
    expect(globalOnly.externalMcp.servers.map((server) => server.name)).toEqual(["fake-a"]);
    hub.shutdown();
  });
});

describe("MCP hub describe budget and warm-up", () => {
  const url = "http://127.0.0.1:4321/mcp/conversation";

  it("answers without externalMcp when discovery is slower than the wait", async () => {
    const dir = tempDir();
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      externalMcpWaitMs: 30,
      inventory: () => new Promise(() => undefined),
    });
    const started = Date.now();
    expect(await hub.externalMcp(url)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("includes externalMcp when discovery finishes within the wait", async () => {
    const dir = tempDir();
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      externalMcpWaitMs: 1_000,
      inventory: async () => [definition("fake-a", dir)],
    });
    const result = (await hub.externalMcp(url)) as { externalMcp: { servers: { name: string }[] } };
    expect(result.externalMcp.servers.map((server) => server.name)).toEqual(["fake-a"]);
  });

  it("answers a known publication at once even when discovery has become slow", async () => {
    const dir = tempDir();
    let calls = 0;
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      externalMcpWaitMs: 30,
      inventory: () => {
        calls += 1;
        // First discovery is fast; every later one hangs (a busy Host).
        return calls === 1
          ? Promise.resolve([definition("fake-a", dir)])
          : new Promise(() => undefined);
      },
    });
    const first = (await hub.externalMcp(url)) as { externalMcp: { servers: { name: string }[] } };
    expect(first.externalMcp.servers.map((server) => server.name)).toEqual(["fake-a"]);
    const started = Date.now();
    const again = (await hub.externalMcp(url)) as { externalMcp: { servers: { name: string }[] } };
    expect(again.externalMcp.servers.map((server) => server.name)).toEqual(["fake-a"]);
    expect(Date.now() - started).toBeLessThan(25);
    expect(calls).toBe(1);
  });

  it("warm runs discovery once and swallows failures", async () => {
    const dir = tempDir();
    let calls = 0;
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      inventory: async () => {
        calls += 1;
        throw new Error("boom");
      },
    });
    expect(() => hub.warm(4321)).not.toThrow();
    await vi.waitFor(() => expect(calls).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
  });

  it("answers a cold project on a known origin with user-scope publication so Claude keeps --strict-mcp-config", async () => {
    const dir = tempDir();
    const projectACwd = join(dir, "project-a");
    const projectBCwd = join(dir, "project-b");
    const global = definition("user-srv", dir);
    const projectAOnly: InventoryDefinition = {
      ...definition("proj-a-only", dir),
      source: "claude-project",
      sources: ["claude-project"],
    };
    const projectBOnly: InventoryDefinition = {
      ...definition("proj-b-only", dir),
      source: "claude-project",
      sources: ["claude-project"],
    };
    let resolveProjectB!: (defs: InventoryDefinition[]) => void;
    const projectBDeferred = new Promise<InventoryDefinition[]>((resolve) => {
      resolveProjectB = resolve;
    });
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      files: noUserFiles(dir),
      accountDirs: noAccounts,
      externalMcpWaitMs: 30,
      projectCwd: async (projectId) =>
        projectId === "p-a" ? projectACwd : projectId === "p-b" ? projectBCwd : undefined,
      inventory: async (cwd) => {
        if (cwd === projectACwd) return [global, projectAOnly];
        if (cwd === projectBCwd) return await projectBDeferred;
        return [global];
      },
    });
    try {
      // Warm origin through project A (which has a project-scoped server).
      const fromA = (await hub.externalMcp(url, "p-a")) as {
        externalMcp: { servers: { name: string }[] };
      };
      expect(fromA.externalMcp.servers.map((server) => server.name)).toEqual([
        "user-srv",
        "proj-a-only",
      ]);

      // Cold project B whose discovery is slow must immediately receive a user-scope publication
      // without leaking project A's project-scoped server, and Claude must get --strict-mcp-config.
      const started = monotonicNow();
      const firstB = await hub.externalMcp(url, "p-b");
      expect(elapsedSince(started)).toBeLessThan(25);
      expect(firstB).toBeDefined();
      const parsed = parseExternalMcp(firstB?.externalMcp);
      expect(parsed).toBeDefined();
      expect(parsed!.servers.map((server) => server.name)).toEqual(["user-srv"]);
      const claudeArgv = withExternalMcpArgs(
        "claude",
        [
          "--print",
          "--mcp-config",
          JSON.stringify({ mcpServers: { "bycoda-conversation": { url } } }),
        ],
        parsed!,
      );
      expect(claudeArgv).toContain("--strict-mcp-config");

      // Background refresh for project B lands and subsequent calls see project B's own server.
      resolveProjectB([global, projectBOnly]);
      await vi.waitFor(async () => {
        const refreshed = (await hub.externalMcp(url, "p-b")) as {
          externalMcp: { servers: { name: string }[] };
        };
        expect(refreshed.externalMcp.servers.map((server) => server.name)).toEqual([
          "user-srv",
          "proj-b-only",
        ]);
      });
    } finally {
      await hub.shutdown();
    }
  });

  it("pre-warms a newly opened project key off the request path", async () => {
    const dir = tempDir();
    const projectCwd = join(dir, "opened-project");
    const global = definition("user-srv", dir);
    const projectOnly: InventoryDefinition = {
      ...definition("opened-only", dir),
      source: "claude-project",
      sources: ["claude-project"],
    };
    const seenCwds: (string | undefined)[] = [];
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      files: noUserFiles(dir),
      accountDirs: noAccounts,
      projectCwd: async (projectId) => (projectId === "opened" ? projectCwd : undefined),
      inventory: async (cwd) => {
        seenCwds.push(cwd);
        return cwd === projectCwd ? [global, projectOnly] : [global];
      },
    });
    try {
      hub.warm(4321);
      hub.warmProject(projectCwd);
      await vi.waitFor(() => expect(seenCwds).toContain(projectCwd));
      const result = (await hub.externalMcp(url, "opened")) as {
        externalMcp: { servers: { name: string }[] };
      };
      expect(result.externalMcp.servers.map((server) => server.name)).toEqual([
        "user-srv",
        "opened-only",
      ]);
    } finally {
      await hub.shutdown();
    }
  });

  it("uses an in-flight warm(port) publication when a cold project scan is still slow, and re-warms after resetPublications", async () => {
    const dir = tempDir();
    const projectCwd = join(dir, "cold-boot-project");
    const global = definition("user-srv", dir);
    let resolveWarm!: (defs: InventoryDefinition[]) => void;
    const warmDeferred = new Promise<InventoryDefinition[]>((resolve) => {
      resolveWarm = resolve;
    });
    let globalCalls = 0;
    const hub = new McpHub({
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      dataDir: dir,
      files: noUserFiles(dir),
      accountDirs: noAccounts,
      externalMcpWaitMs: 250,
      projectCwd: async (projectId) => (projectId === "cold-boot" ? projectCwd : undefined),
      inventory: async (cwd) => {
        if (cwd === projectCwd) return new Promise(() => undefined);
        globalCalls += 1;
        return globalCalls === 1 ? await warmDeferred : [global];
      },
    });
    try {
      // Host boot warm is still in flight when the first cold project arrives.
      hub.warm(4321);
      const pendingProject = hub.externalMcp(url, "cold-boot");
      resolveWarm([global]);
      const published = await pendingProject;
      expect(published).toBeDefined();
      const parsed = parseExternalMcp(published?.externalMcp);
      expect(parsed?.servers.map((server) => server.name)).toEqual(["user-srv"]);
      expect(withExternalMcpArgs("claude", ["--print"], parsed!)).toContain("--strict-mcp-config");

      // After resetPublications, the warmed origin refreshes in the background automatically.
      hub.resetPublications();
      await vi.waitFor(() => expect(globalCalls).toBe(2));
    } finally {
      await hub.shutdown();
    }
  });

  it("imports a discovered server into managed servers with one action and stores manual OAuth secrets in vault", async () => {
    const dir = tempDir();
    const claudeConfig = join(dir, ".claude.json");
    writeFileSync(
      claudeConfig,
      JSON.stringify({
        mcpServers: {
          linear: { type: "http", url: "https://mcp.linear.app/mcp" },
        },
      }),
    );
    const vault = new Map<string, string>();
    const secretStore = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => void vault.set(ref, value),
      delete: async (ref: string) => void vault.delete(ref),
    };
    const hub = new McpHub({
      dataDir: dir,
      files: {
        claudeConfig,
        pluginsDir: join(dir, "no-plugins"),
        codexConfig: join(dir, "no-codex.toml"),
      },
      accountDirs: async () => ({ claude: [], codex: [] }),
      adoptedValues: secretStore,
      projectCredentialValues: secretStore,
    });
    const imported = (await hub.manageServer(
      { action: "import", name: "linear" },
      undefined,
      async () => {},
    )) as { name: string; hubName: string; revision: string; needsSignIn: boolean };
    expect(imported.name).toBe("linear");
    expect(imported.needsSignIn).toBe(true);

    // Update the managed server with a manual OAuth client + secret and verify secret stays in vault only.
    const updated = (await hub.manageServer(
      {
        action: "update",
        name: imported.name,
        revision: imported.revision,
        config: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          oauth: { clientId: "client-abc", issuer: "https://auth.linear.app" },
        },
        oauthClientSecret: "super-secret-value",
      },
      undefined,
      async () => {},
    )) as { id: string; config: { oauth?: { clientId: string; hasClientSecret?: boolean } } };
    expect(updated.config.oauth).toEqual({
      clientId: "client-abc",
      issuer: "https://auth.linear.app",
      hasClientSecret: true,
    });
    const savedJson = readFileSync(join(dir, "mcp-hub", "servers", "global.json"), "utf8");
    expect(savedJson).not.toContain("super-secret-value");
    const def = (await hub.inventory(undefined, true)).find(
      (item) => item.managed?.name === "linear",
    );
    expect(def?.oauthClient?.hasClientSecret).toBe(true);
    const withSecret = await hub.oauthServerRefWithSecrets(def!);
    expect(withSecret.oauthClient?.clientSecret).toBe("super-secret-value");
  });

  it("reports incomplete HTTP header transfers without leaking values and keeps OAuth off when credentials are missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-import-partial-"));
    dirs.push(dir);
    const claudeConfig = join(dir, ".claude.json");
    writeFileSync(
      claudeConfig,
      JSON.stringify({
        mcpServers: {
          templated: {
            type: "http",
            url: "https://api.example.test/mcp",
            headers: {
              "X-Tenant": "acme-tenant-secret",
              Authorization: "Bearer ${API_TOKEN}",
            },
          },
          reservedOnly: {
            type: "http",
            url: "https://reserved.example.test/mcp",
            headers: {
              Accept: "application/json",
            },
          },
          reservedMixed: {
            type: "http",
            url: "https://mixed.example.test/mcp",
            headers: {
              "X-Tenant": "mixed-tenant",
              Accept: "application/json",
            },
          },
          vaultFail: {
            type: "http",
            url: "https://fail.example.test/mcp",
            headers: {
              Authorization: "Bearer top-secret-token",
            },
          },
        },
      }),
    );
    const vault = new Map<string, string>();
    let failWrites = false;
    const secretStore = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => {
        if (failWrites) throw new Error("vault locked");
        vault.set(ref, value);
      },
      delete: async (ref: string) => void vault.delete(ref),
    };
    const open = () =>
      new McpHub({
        dataDir: dir,
        files: {
          claudeConfig,
          pluginsDir: join(dir, "no-plugins"),
          codexConfig: join(dir, "no-codex.toml"),
        },
        accountDirs: async () => ({ claude: [], codex: [] }),
        adoptedValues: secretStore,
        projectCredentialValues: secretStore,
      });

    const hub = open();
    const templated = (await hub.manageServer(
      { action: "import", name: "templated" },
      undefined,
      async () => {},
    )) as {
      hubName: string;
      needsSignIn: boolean;
      needsCredentials?: boolean;
      warnings?: { setting: string; name?: string; reason: string }[];
    };
    expect(templated.needsSignIn).toBe(false);
    expect(templated.needsCredentials).toBe(true);
    expect(templated.warnings).toEqual([
      { setting: "header", name: "Authorization", reason: "templated" },
    ]);
    expect(JSON.stringify(templated)).not.toContain("acme-tenant-secret");
    expect(JSON.stringify(templated)).not.toContain("${API_TOKEN}");

    // Completing missing Authorization after import merges case-insensitively on the Host without dropping X-Tenant.
    const mergedResult = await hub.setProjectCredentials(
      undefined,
      templated.hubName,
      { Authorization: "completed-secret" },
      { merge: true },
    );
    expect(mergedResult).toEqual({ kind: "http", configured: true });
    expect(JSON.stringify(mergedResult)).not.toContain("acme-tenant-secret");
    expect(JSON.stringify(mergedResult)).not.toContain("completed-secret");

    const reopenedAfterComplete = open();
    const templatedDef = (await reopenedAfterComplete.inventory(undefined, true)).find(
      (item) => item.managed?.name === "templated",
    );
    expect(templatedDef).toBeDefined();
    expect(
      await reopenedAfterComplete.projectCredentialsFor(undefined, templatedDef!),
    ).toMatchObject({
      values: {
        "x-tenant": "acme-tenant-secret",
        authorization: "Bearer completed-secret",
      },
    });

    // Case-insensitive merge updates matching header name while preserving the other header.
    await reopenedAfterComplete.setProjectCredentials(
      undefined,
      templated.hubName,
      { "x-tenant": "updated-tenant" },
      { merge: true },
    );
    const reopenedAfterUpdate = open();
    expect(await reopenedAfterUpdate.projectCredentialsFor(undefined, templatedDef!)).toMatchObject(
      {
        values: {
          "x-tenant": "updated-tenant",
          authorization: "Bearer completed-secret",
        },
      },
    );

    // Explicit removal still clears all saved headers.
    await reopenedAfterUpdate.clearProjectCredentials(undefined, templated.hubName);
    expect(await open().projectCredentialsFor(undefined, templatedDef!)).toBeUndefined();

    const reservedOnly = (await hub.manageServer(
      { action: "import", name: "reservedOnly" },
      undefined,
      async () => {},
    )) as {
      needsSignIn: boolean;
      needsCredentials?: boolean;
      warnings?: { setting: string; name?: string; reason: string }[];
    };
    expect(reservedOnly.needsSignIn).toBe(true);
    expect(reservedOnly.needsCredentials).toBeUndefined();
    expect(reservedOnly.warnings).toEqual([
      { setting: "header", name: "Accept", reason: "reserved" },
    ]);
    expect(JSON.stringify(reservedOnly)).not.toContain("application/json");

    const reservedMixed = (await hub.manageServer(
      { action: "import", name: "reservedMixed" },
      undefined,
      async () => {},
    )) as {
      needsSignIn: boolean;
      needsCredentials?: boolean;
      warnings?: { setting: string; name?: string; reason: string }[];
    };
    expect(reservedMixed.needsSignIn).toBe(false);
    expect(reservedMixed.needsCredentials).toBeUndefined();
    expect(reservedMixed.warnings).toEqual([
      { setting: "header", name: "Accept", reason: "reserved" },
    ]);
    const reopened = open();
    const mixedDef = (await reopened.inventory(undefined, true)).find(
      (item) => item.managed?.name === "reservedMixed",
    );
    expect(mixedDef).toBeDefined();
    expect(await reopened.projectCredentialsFor(undefined, mixedDef!)).toMatchObject({
      values: { "x-tenant": "mixed-tenant" },
    });

    failWrites = true;
    const failed = (await hub.manageServer(
      { action: "import", name: "vaultFail" },
      undefined,
      async () => {},
    )) as {
      needsSignIn: boolean;
      needsCredentials?: boolean;
      warnings?: { setting: string; name?: string; reason: string }[];
    };
    expect(failed.needsSignIn).toBe(false);
    expect(failed.needsCredentials).toBe(true);
    expect(failed.warnings).toEqual([
      { setting: "header", name: "Authorization", reason: "storageFailed" },
    ]);
    expect(JSON.stringify(failed)).not.toContain("top-secret-token");
  });

  it("keeps managed server vault and JSON consistent across pre-rename and post-rename publication failures", async () => {
    const dir = tempDir();
    const vault = new Map<string, string>();
    let failNextDelete = false;
    const secretStore = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => void vault.set(ref, value),
      delete: async (ref: string) => {
        if (failNextDelete) {
          failNextDelete = false;
          throw new Error("transient vault delete failure");
        }
        vault.delete(ref);
      },
    };
    const makeHub = () =>
      new McpHub({
        dataDir: dir,
        files: noUserFiles(dir),
        accountDirs: noAccounts,
        adoptedValues: secretStore,
        projectCredentialValues: secretStore,
      });
    const hub = makeHub();
    const registryFile = join(dir, "mcp-hub", "servers", "global.json");

    // 1. Pre-rename failure on add: newly inserted secret is removed and JSON stays missing.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("ENOSPC"));
    await expect(
      hub.manageServer(
        {
          action: "add",
          name: "linear",
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: "secret-v1",
        },
        undefined,
        async () => {},
      ),
    ).rejects.toThrow("ENOSPC");
    expect(vault.size).toBe(0);
    expect(existsSync(registryFile)).toBe(false);

    // Succeed add so we have an existing managed server with secret-v1.
    const added = (await hub.manageServer(
      {
        action: "add",
        name: "linear",
        config: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          oauth: { clientId: "client-1" },
        },
        oauthClientSecret: "secret-v1",
      },
      undefined,
      async () => {},
    )) as { id: string; revision: string };
    const secretKey = `managed-oauth-secret:${added.id}`;
    expect(vault.get(secretKey)).toBe("secret-v1");

    // 2. Pre-rename failure on replacement: prior secret-v1 is restored and old revision remains persisted.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("EBUSY"));
    await expect(
      hub.manageServer(
        {
          action: "update",
          name: "linear",
          revision: added.revision,
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: "secret-v2",
        },
        undefined,
        async () => {},
      ),
    ).rejects.toThrow("EBUSY");
    expect(vault.get(secretKey)).toBe("secret-v1");
    expect(JSON.parse(readFileSync(registryFile, "utf8"))[0].revision).toBe(added.revision);

    // 3. Pre-rename failure on clear: secret-v1 stays intact because delete is deferred until publication.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("EBUSY"));
    await expect(
      hub.manageServer(
        {
          action: "update",
          name: "linear",
          revision: added.revision,
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: null,
        },
        undefined,
        async () => {},
      ),
    ).rejects.toThrow("EBUSY");
    expect(vault.get(secretKey)).toBe("secret-v1");
    expect(JSON.parse(readFileSync(registryFile, "utf8"))[0].config.oauth.hasClientSecret).toBe(
      true,
    );

    // 4. Pre-rename failure on remove: secret-v1 stays intact and server remains persisted.
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error("EBUSY"));
    await expect(
      hub.manageServer(
        { action: "remove", name: "linear", revision: added.revision },
        undefined,
        async () => {},
      ),
    ).rejects.toThrow("EBUSY");
    expect(vault.get(secretKey)).toBe("secret-v1");
    expect(JSON.parse(readFileSync(registryFile, "utf8"))).toHaveLength(1);

    // 5. Post-rename failure (AtomicWritePublishedError) on replacement: new secret-v2 is retained.
    vi.mocked(writeFileAtomic).mockImplementationOnce(async (...args) => {
      await atomicMock.realWrite!(...args);
      throw new AtomicWritePublishedError(new Error("dir sync failed"));
    });
    await expect(
      hub.manageServer(
        {
          action: "update",
          name: "linear",
          revision: added.revision,
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: "secret-v2",
        },
        undefined,
        async () => {},
      ),
    ).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(vault.get(secretKey)).toBe("secret-v2");
    const reloaded = makeHub();
    const afterPublished = (await reloaded.inventory(undefined, true)).find(
      (item) => item.managed?.name === "linear",
    );
    expect(afterPublished?.managed?.revision).not.toBe(added.revision);
    expect(
      (await reloaded.oauthServerRefWithSecrets(afterPublished!)).oauthClient?.clientSecret,
    ).toBe("secret-v2");

    // 6. Post-rename failure on clear: deferred delete still runs and removes the cleared secret.
    vi.mocked(writeFileAtomic).mockImplementationOnce(async (...args) => {
      await atomicMock.realWrite!(...args);
      throw new AtomicWritePublishedError(new Error("dir sync failed"));
    });
    await expect(
      hub.manageServer(
        {
          action: "update",
          name: "linear",
          revision: afterPublished!.managed!.revision,
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: null,
        },
        undefined,
        async () => {},
      ),
    ).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(vault.has(secretKey)).toBe(false);

    // 7. Recoverable cleanup when vault delete fails after a published remove.
    const currentAfterClear = (await hub.inventory(undefined, true)).find(
      (item) => item.managed?.name === "linear",
    )!;
    const restored = (await hub.manageServer(
      {
        action: "update",
        name: "linear",
        revision: currentAfterClear.managed!.revision,
        config: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          oauth: { clientId: "client-1" },
        },
        oauthClientSecret: "secret-v3",
      },
      undefined,
      async () => {},
    )) as { revision: string };
    expect(vault.get(secretKey)).toBe("secret-v3");
    failNextDelete = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await hub.manageServer(
        { action: "remove", name: "linear", revision: restored.revision },
        undefined,
        async () => {},
      );
    } finally {
      warn.mockRestore();
    }
    expect(JSON.parse(readFileSync(registryFile, "utf8"))).toHaveLength(0);
    // Subsequent call retries and completes the pending cleanup.
    await hub.manageServer(
      {
        action: "add",
        name: "other",
        config: { type: "stdio", command: "node" },
      },
      undefined,
      async () => {},
    );
    expect(vault.has(secretKey)).toBe(false);
  });

  it("reconciles vault set() throwing AtomicWritePublishedError and persists failed deletes for retry on a new instance", async () => {
    const dir = tempDir();
    const vault = new Map<string, string>();
    let throwAfterSet = false;
    let failDeletes = false;
    const secretStore = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => {
        vault.set(ref, value);
        if (throwAfterSet) {
          throwAfterSet = false;
          throw new AtomicWritePublishedError(new Error("vault dir sync failed"));
        }
      },
      delete: async (ref: string) => {
        if (failDeletes) throw new Error("persistent vault delete failure");
        vault.delete(ref);
      },
    };
    const makeHub = () =>
      new McpHub({
        dataDir: dir,
        files: noUserFiles(dir),
        accountDirs: noAccounts,
        adoptedValues: secretStore,
        projectCredentialValues: secretStore,
      });
    const hub = makeHub();
    const registryFile = join(dir, "mcp-hub", "servers", "global.json");

    // 1. Add where vault set() publishes then throws AtomicWritePublishedError: secret is deleted.
    throwAfterSet = true;
    await expect(
      hub.manageServer(
        {
          action: "add",
          name: "linear",
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: "secret-new-published",
        },
        undefined,
        async () => {},
      ),
    ).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(vault.size).toBe(0);
    expect(existsSync(registryFile)).toBe(false);

    // Succeed add with secret-v1.
    const added = (await hub.manageServer(
      {
        action: "add",
        name: "linear",
        config: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          oauth: { clientId: "client-1" },
        },
        oauthClientSecret: "secret-v1",
      },
      undefined,
      async () => {},
    )) as { id: string; revision: string };
    const secretKey = `managed-oauth-secret:${added.id}`;

    // 2. Replacement where vault set() publishes then throws AtomicWritePublishedError: prior secret-v1 restored.
    throwAfterSet = true;
    await expect(
      hub.manageServer(
        {
          action: "update",
          name: "linear",
          revision: added.revision,
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: "secret-v2-published",
        },
        undefined,
        async () => {},
      ),
    ).rejects.toBeInstanceOf(AtomicWritePublishedError);
    expect(vault.get(secretKey)).toBe("secret-v1");

    // 3. Delete keeps failing across the first instance; persistent cleanup record holds no secret value
    //    and a brand-new McpHub instance retries and deletes the orphaned secret on startup.
    failDeletes = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await hub.manageServer(
        { action: "remove", name: "linear", revision: added.revision },
        undefined,
        async () => {},
      );
    } finally {
      warn.mockRestore();
    }
    expect(vault.get(secretKey)).toBe("secret-v1");
    const cleanupFile = join(dir, "mcp-hub", "servers", "pending-secret-cleanup.json");
    expect(existsSync(cleanupFile)).toBe(true);
    const cleanupJson = readFileSync(cleanupFile, "utf8");
    expect(cleanupJson).toContain(secretKey);
    expect(cleanupJson).not.toContain("secret-v1");

    // Restart with a fresh McpHub instance once vault deletes recover.
    failDeletes = false;
    const restarted = makeHub();
    await restarted.inventory(undefined, true);
    expect(vault.has(secretKey)).toBe(false);
    expect(existsSync(cleanupFile)).toBe(false);
  });

  it("refuses to reuse a server secret ref while its pending-secret-cleanup record cannot be unlinked", async () => {
    const dir = tempDir();
    const vault = new Map<string, string>();
    let failDeletes = false;
    const secretStore = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => {
        vault.set(ref, value);
      },
      delete: async (ref: string) => {
        if (failDeletes) throw new Error("vault delete failed");
        vault.delete(ref);
      },
    };
    const makeHub = () =>
      new McpHub({
        dataDir: dir,
        files: noUserFiles(dir),
        accountDirs: noAccounts,
        adoptedValues: secretStore,
        projectCredentialValues: secretStore,
      });
    const hub = makeHub();
    const added = (await hub.manageServer(
      {
        action: "add",
        name: "linear",
        config: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          oauth: { clientId: "client-1" },
        },
        oauthClientSecret: "secret-v1",
      },
      undefined,
      async () => {},
    )) as { id: string; revision: string };
    const secretKey = `managed-oauth-secret:${added.id}`;
    const cleanupFile = join(dir, "mcp-hub", "servers", "pending-secret-cleanup.json");

    // Clearing the secret while vault delete fails persists the cleanup record.
    failDeletes = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let cleared: { id: string; revision: string };
    try {
      cleared = (await hub.manageServer(
        {
          action: "update",
          name: "linear",
          revision: added.revision,
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: null,
        },
        undefined,
        async () => {},
      )) as { id: string; revision: string };
      // Vault delete recovers, but unlinking pending-secret-cleanup.json fails.
      failDeletes = false;
      fsHooks.unlinkErrorFor = (target) =>
        target.endsWith("pending-secret-cleanup.json")
          ? Object.assign(new Error("unlink EACCES"), { code: "EACCES" })
          : undefined;
      await expect(
        hub.manageServer(
          {
            action: "update",
            name: "linear",
            revision: cleared.revision,
            config: {
              type: "http",
              url: "https://mcp.linear.app/mcp",
              oauth: { clientId: "client-1" },
            },
            oauthClientSecret: "secret-v2",
          },
          undefined,
          async () => {},
        ),
      ).rejects.toThrow(/cleanup/i);
    } finally {
      warn.mockRestore();
    }
    expect(vault.get(secretKey)).toBeUndefined();
    expect(existsSync(cleanupFile)).toBe(true);

    // Once unlink recovers, saving the new secret succeeds and survives a restart.
    fsHooks.unlinkErrorFor = undefined;
    const restarted = makeHub();
    await restarted.manageServer(
      {
        action: "update",
        name: "linear",
        revision: cleared.revision,
        config: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          oauth: { clientId: "client-1" },
        },
        oauthClientSecret: "secret-v2",
      },
      undefined,
      async () => {},
    );
    const afterRestart = makeHub();
    await afterRestart.inventory(undefined, true);
    expect(vault.get(secretKey)).toBe("secret-v2");
    expect(existsSync(cleanupFile)).toBe(false);
  });

  it("ignores a corrupt pending-secret-cleanup file with a warning, allows saving a secret, and keeps it across restart", async () => {
    const dir = tempDir();
    const cleanupFile = join(dir, "mcp-hub", "servers", "pending-secret-cleanup.json");
    mkdirSync(join(dir, "mcp-hub", "servers"), { recursive: true });
    writeFileSync(cleanupFile, "{corrupt json");

    const vault = new Map<string, string>();
    const secretStore = {
      get: async (ref: string) => vault.get(ref),
      set: async (ref: string, value: string) => {
        vault.set(ref, value);
      },
      delete: async (ref: string) => {
        vault.delete(ref);
      },
    };
    const makeHub = () =>
      new McpHub({
        dataDir: dir,
        files: noUserFiles(dir),
        accountDirs: noAccounts,
        adoptedValues: secretStore,
        projectCredentialValues: secretStore,
      });

    const hub = makeHub();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let added: { id: string; revision: string };
    try {
      added = (await hub.manageServer(
        {
          action: "add",
          name: "linear",
          config: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            oauth: { clientId: "client-1" },
          },
          oauthClientSecret: "secret-fresh",
        },
        undefined,
        async () => {},
      )) as { id: string; revision: string };
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
    const secretKey = `managed-oauth-secret:${added.id}`;
    expect(existsSync(cleanupFile)).toBe(false);

    const restarted = makeHub();
    await restarted.inventory(undefined, true);
    expect(vault.get(secretKey)).toBe("secret-fresh");
  });
});
