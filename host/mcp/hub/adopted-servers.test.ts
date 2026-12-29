import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpHub } from "./hub";
import { HubExternalMcpTools } from "./external-tools";
import { inventoryFiles } from "./inventory-sources";
import { writeLoadingPolicy } from "./load-policy";
import { HARNESSES } from "../../../src/shared/model/harnessIdentity";
import { withCrewTools } from "../../crews/crew-identity";

const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const dirs: string[] = [];
const hubs: McpHub[] = [];
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function write(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), "bycoda-mcp-adoption-"));
  dirs.push(home);
  const project = join(home, "project-a");
  const other = join(home, "project-b");
  mkdirSync(other);
  const files = inventoryFiles({}, home);
  const storage = new Map<string, string>();
  const vault = {
    get: async (ref: string) => storage.get(ref),
    set: vi.fn(async (ref: string, value: string) => {
      storage.set(ref, value);
    }),
    delete: async (ref: string) => {
      storage.delete(ref);
    },
  };
  function open() {
    const hub = new McpHub({
      dataDir: join(home, "host"),
      files,
      accountDirs: async () => ({ claude: [], codex: [] }),
      projectCredentialValues: vault,
      adoptedValues: vault,
    });
    hubs.push(hub);
    return hub;
  }
  return { home, project, other, files, open, vault };
}

afterEach(async () => {
  for (const hub of hubs.splice(0)) hub.shutdown();
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
});

it("imports Claude Desktop commands without asking for a URL or changing the source", async () => {
  const { home, open, files } = setup();
  write(files.claudeConfig, { mcpServers: { "search-console": { command: "other" } } });
  const root =
    process.platform === "win32"
      ? "AppData/Roaming"
      : process.platform === "darwin"
        ? "Library/Application Support"
        : ".config";
  const path = join(home, root, "Claude", "claude_desktop_config.json");
  const command = { command: "node", args: ["search-console.js"] };
  const source = {
    mcpServers: { "search-console": command, docs: { url: "https://example.org/mcp" } },
  };
  write(path, source);
  const hub = open();
  const found = await hub.inventory();
  expect(found).toContainEqual(
    expect.objectContaining({
      name: "search-console-claude_desktop",
      aliases: [expect.objectContaining({ provider: "claude_desktop", name: "search-console" })],
    }),
  );
  expect(found.find((def) => def.name === "docs")?.kind).toBe("http");
  const authorize = vi.fn(async () => {});
  const name = "search-console-claude_desktop";
  await expect(
    hub.manageServer({ action: "import", name }, undefined, authorize),
  ).resolves.toMatchObject({ kind: "stdio", config: command, needsSignIn: false });
  expect(authorize).toHaveBeenCalled();
  expect((await open().inventory()).filter((def) => def.name === name)).toMatchObject([
    { ...command, managed: { name } },
  ]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(source);
});

it("preserves custom stdio cwd across reopen and reports unresolved env without values", async () => {
  const { home, open, files } = setup();
  const customDir = join(home, "custom-workdir");
  mkdirSync(customDir, { recursive: true });
  const envName = "BYCODA_TEST_IMPORT_RESOLVED_ENV";
  const missingEnvName = "BYCODA_TEST_IMPORT_MISSING_ENV";
  const previous = process.env[envName];
  const previousMissing = process.env[missingEnvName];
  process.env[envName] = "resolved-secret-value";
  delete process.env[missingEnvName];
  try {
    write(files.claudeConfig, {
      mcpServers: {
        worker: {
          command: "node",
          args: ["worker.mjs"],
          cwd: customDir,
          env: {
            RESOLVED_KEY: `\${${envName}}`,
            UNRESOLVED_KEY: `\${${missingEnvName}}`,
          },
        },
      },
    });
    const hub = open();
    const imported = (await hub.manageServer(
      { action: "import", name: "worker" },
      undefined,
      async () => {},
    )) as {
      kind: string;
      config: { command?: string; cwd?: string };
      needsSignIn: boolean;
      needsCredentials?: boolean;
      warnings?: { setting: string; name?: string; reason: string }[];
    };
    expect(imported.kind).toBe("stdio");
    expect(imported.config.cwd).toBe(customDir);
    expect(imported.needsSignIn).toBe(false);
    expect(imported.needsCredentials).toBe(true);
    expect(imported.warnings).toEqual([
      { setting: "env", name: "UNRESOLVED_KEY", reason: "empty" },
    ]);
    expect(JSON.stringify(imported)).not.toContain("resolved-secret-value");

    const reopened = open();
    const effective = (await reopened.inventory(undefined, true)).find(
      (def) => def.managed?.name === "worker",
    );
    expect(effective).toMatchObject({
      kind: "stdio",
      command: "node",
      args: ["worker.mjs"],
      cwd: customDir,
    });
    expect(await reopened.projectCredentialsFor(undefined, effective!)).toMatchObject({
      values: { RESOLVED_KEY: "resolved-secret-value" },
    });
  } finally {
    if (previous === undefined) delete process.env[envName];
    else process.env[envName] = previous;
    if (previousMissing === undefined) delete process.env[missingEnvName];
    else process.env[missingEnvName] = previousMissing;
  }
});

it("imports documented provider files and reports invalid files without contents", async () => {
  const { home, project, open } = setup();
  write(join(home, ".cursor", "mcp.json"), {
    mcpServers: { cursor: { command: "node", args: ["${userHome}${/}cursor.mjs"] } },
  });
  write(join(project, ".cursor", "mcp.json"), '{"secret-looking-fragment"');
  write(
    join(home, ".grok", "config.toml"),
    '[mcp_servers.grok]\nurl = "https://grok.example.test/mcp"',
  );
  write(
    join(home, ".hermes", "config.yaml"),
    "mcp_servers:\n  hermes:\n    command: node\n    args: [hermes.mjs]",
  );
  write(join(home, ".gemini", "settings.json"), {
    mcpServers: { gemini: { httpUrl: "https://gemini.example.test/mcp" } },
  });
  write(join(project, ".agents", "mcp_config.json"), {
    mcpServers: { agy: { serverUrl: "https://antigravity.example.test/mcp" } },
  });
  write(join(home, ".omp", "agent", "mcp.json"), {
    mcpServers: { omp: { transport: "stdio", command: "node", args: ["omp.mjs"] } },
  });
  write(join(project, ".pi", "mcp.json"), {
    mcpServers: { pi: { command: "node", args: ["pi.mjs"] } },
  });
  write(join(project, "mcp.json"), {
    mcpServers: { shared: { command: "uvx", args: ["shared"] } },
  });
  const hub = open();
  const global = await hub.inventory();
  expect(global.map((server) => server.source).sort()).toEqual([
    "cursor",
    "gemini",
    "grok",
    "hermes",
    "oh-my-pi",
  ]);
  expect(global.find((def) => def.name === "cursor")?.args).toEqual([join(home, "cursor.mjs")]);
  const effective = await hub.inventory(project);
  expect(effective.map((def) => def.name).sort()).toEqual([
    "agy",
    "cursor",
    "gemini",
    "grok",
    "hermes",
    "omp",
    "pi",
    "shared",
  ]);
  expect((await hub.discoveryStatus(project))?.warnings).toEqual([
    { path: join(project, ".cursor", "mcp.json"), reason: "invalid" },
  ]);
});

it("adopts once, preserves stable names and reports changed or deleted sources", async () => {
  const { open, files, vault } = setup();
  const contents = (header: string) => ({
    mcpServers: {
      cloudflare: {
        url: "https://example.test/mcp",
        headers: { Authorization: header },
      },
    },
  });
  write(files.claudeConfig, contents("fixture-first"));
  const hub = open();
  const [first] = await hub.inventory();
  expect(first.profile?.scope).toBe("user");
  expect(await hub.inventory()).toEqual([first]);
  expect(vault.set).toHaveBeenCalledTimes(1);
  const startup = await hub.publication("http://127.0.0.1:41999");
  expect(startup.servers).toEqual([]);
  expect(startup.disable.claude).toEqual(["cloudflare"]);
  expect(JSON.stringify(startup).includes("fixture-first")).toBe(false);
  write(files.claudeConfig, contents("fixture-changed"));
  const restarted = open();
  const [afterChange] = await restarted.inventory();
  expect(afterChange.profile?.id).toBe(first.profile?.id);
  expect(digest(afterChange.headers!.Authorization)).toBe(digest("fixture-first"));
  expect((await restarted.discoveryStatus())?.changed).toEqual(["cloudflare"]);
  rmSync(files.claudeConfig);
  restarted.refreshConfiguration();
  expect((await restarted.inventory()).map((item) => item.name)).toEqual(["cloudflare"]);
  expect((await restarted.discoveryStatus())?.removed).toEqual(["cloudflare"]);
});

const authorize = async () => {};

it("refreshes session inventory, then applies drift and enablement in the owning scope", async () => {
  const { files, open, project, other } = setup();
  const hub = open();
  const tools = new HubExternalMcpTools({ hub });
  const ctx = {
    sessionId: "session",
    projectId: "project",
    cwd: project,
    wiredServerNames: ["local"],
  };
  const localFile = join(project, ".mcp.json");
  const settings = (value: string) => ({
    mcpServers: {
      local: { command: "node", args: ["fixture.mjs"], env: { TOKEN: value } },
    },
  });
  const approve = vi.fn(authorize);
  const verified = vi.fn(authorize);
  const change = (server: string, enabled?: boolean) =>
    tools.changeConnection(ctx, { server, enabled }, approve, verified);
  expect(await tools.connections({ ...ctx, cwd: other })).toEqual({ connections: [] });
  expect(await tools.connections(ctx)).toEqual({ connections: [] });

  write(localFile, settings("fixture-first"));
  write(files.claudeConfig, {
    mcpServers: { remote: { url: "https://fixture.invalid/private?key=fixture-url" } },
  });
  const result = await tools.connections(ctx);
  expect(JSON.stringify(result).includes("fixture-")).toBe(false);
  expect(result.connections).toEqual([
    {
      name: "remote",
      kind: "http",
      scope: "user",
      origin: "provider-file",
      enabled: true,
      access: "provider",
      auth: "none",
      drift: null,
    },
    {
      name: "local",
      kind: "stdio",
      scope: "project",
      origin: "provider-file",
      enabled: true,
      access: "wired",
      auth: "none",
      drift: null,
    },
  ]);
  expect(
    (await tools.connections({ ...ctx, cwd: other })).connections.map(({ name }) => name),
  ).toEqual(["remote"]);
  await expect(
    tools.changeConnection(
      { ...ctx, cwd: other },
      { server: "local", enabled: false },
      approve,
      verified,
    ),
  ).rejects.toThrow("Unknown MCP connection");
  expect(approve).not.toHaveBeenCalled();
  expect(await change("local")).toEqual({
    server: "local",
    operation: "unchanged",
  });
  expect(approve).not.toHaveBeenCalled();

  write(localFile, settings("fixture-changed-value"));
  expect((await tools.connections(ctx)).connections[1].drift).toBe("changed");
  expect(await change("local")).toEqual({
    server: "local",
    operation: "reimport",
  });
  expect(approve).toHaveBeenLastCalledWith({
    server: "local",
    scope: "project",
    operation: "reimport",
  });
  expect(digest((await hub.inventory(project))[1].env!.TOKEN)).toBe(
    digest("fixture-changed-value"),
  );

  expect(await change("remote", false)).toEqual({
    server: "remote",
    operation: "disable",
  });
  expect(approve).toHaveBeenLastCalledWith({
    server: "remote",
    scope: "user",
    operation: "disable",
  });
  expect(await hub.inventory(other)).toEqual([]);
  expect((await tools.connections(ctx)).connections[0].enabled).toBe(false);
  expect(await change("remote", true)).toEqual({
    server: "remote",
    operation: "enable",
  });

  rmSync(localFile);
  expect((await tools.connections(ctx)).connections[1].drift).toBe("removed");
  expect(await change("local")).toEqual({
    server: "local",
    operation: "remove",
  });
  expect((await tools.connections(ctx)).connections.map(({ name }) => name)).toEqual(["remote"]);
  expect(verified).toHaveBeenCalledTimes(4);
});

it("keeps a removed connection when approval gets stale or the provider file is unreadable", async () => {
  const { open, project } = setup();
  const hub = open();
  const tools = new HubExternalMcpTools({ hub });
  const ctx = { sessionId: "session", projectId: "project", cwd: project };
  const config = join(project, ".mcp.json");
  const settings = { mcpServers: { local: { command: "node", args: ["fixture.mjs"] } } };
  write(config, settings);
  expect((await tools.connections(ctx)).connections).toHaveLength(1);
  rmSync(config);
  await expect(
    tools.changeConnection(
      ctx,
      { server: "local" },
      async () => write(config, settings),
      authorize,
    ),
  ).rejects.toThrow("The MCP connection changed.");
  expect((await tools.connections(ctx)).connections[0].drift).toBeNull();

  write(config, "{invalid");
  await expect(
    tools.changeConnection(ctx, { server: "local" }, authorize, authorize),
  ).rejects.toThrow("MCP connection change failed.");
  expect((await tools.connections(ctx)).connections[0].drift).toBe("removed");
});

it("keeps a crew's list and mutations restricted to its allowed Hub connections", async () => {
  const { open, project } = setup();
  const hub = open();
  const tools = new HubExternalMcpTools({ hub });
  await hub.manageServer(
    { action: "add", name: "owner-added", config: { command: "node", args: ["fixture.mjs"] } },
    project,
    authorize,
  );
  write(join(project, ".mcp.json"), {
    mcpServers: { hidden: { command: "node", args: ["other.mjs"] } },
  });
  const managed = (await hub.inventory(project)).find((def) => def.managed)!.name;
  const ctx = {
    sessionId: "session",
    projectId: "project",
    cwd: project,
    modelSettings: withCrewTools({}, { tools: { preset: "code", mcpServers: [managed] } }),
  };
  expect((await tools.connections(ctx)).connections).toEqual([
    {
      name: managed,
      kind: "stdio",
      scope: "project",
      origin: "bycoda",
      enabled: true,
      access: "on-demand",
      auth: "none",
      drift: null,
    },
  ]);
  const approve = vi.fn(authorize);
  await expect(
    tools.changeConnection(ctx, { server: "hidden", enabled: false }, approve, authorize),
  ).rejects.toThrow("Unknown MCP connection");
  expect(approve).not.toHaveBeenCalled();
  expect(
    await tools.changeConnection(ctx, { server: managed, enabled: false }, approve, authorize),
  ).toEqual({
    server: managed,
    operation: "disable",
  });
  expect((await tools.connections(ctx)).connections[0].enabled).toBe(false);
});

const inFolder = (cwd: string, folder: string) =>
  realpathSync(cwd).toLowerCase() === realpathSync(folder).toLowerCase();
const profileCheck = async (hub: McpHub, session: string, cwd?: string) =>
  (
    await hub.serve(
      "hostinger",
      session,
      { jsonrpc: "2.0", id: session, method: "tools/call", params: { name: "profile-check" } },
      cwd,
    )
  )?.result.structuredContent as { pid: number; cwd: string; account: string };

it("updates an adopted connection from its changed source only when the owner asks", async () => {
  const { open, files } = setup();
  const contents = (header: string) => ({
    mcpServers: {
      cloudflare: { url: "https://example.test/mcp", headers: { Authorization: header } },
    },
  });
  write(files.claudeConfig, contents("fixture-first"));
  const hub = open();
  const [first] = await hub.inventory();
  write(files.claudeConfig, contents("fixture-changed"));
  hub.refreshConfiguration();
  const [drifted] = await hub.inventory();
  expect(drifted.profile?.source).toBe("changed");
  const edit = { name: first.profile!.id, revision: first.profile!.revision };
  await expect(
    hub.manageServer({ action: "remove", ...edit }, undefined, authorize),
  ).rejects.toThrow(/still declares/);
  await hub.manageServer({ action: "reimport", ...edit }, undefined, authorize);
  const [updated] = await hub.inventory();
  expect(updated).toMatchObject({ name: "cloudflare", profile: { id: first.profile!.id } });
  expect(updated.profile?.source).toBeUndefined();
  expect(digest(updated.headers!.Authorization)).toBe(digest("fixture-changed"));
  await expect(
    hub.manageServer({ action: "reimport", ...edit }, undefined, authorize),
  ).rejects.toThrow(/changed/);
  rmSync(files.claudeConfig);
  hub.refreshConfiguration();
  const [orphan] = await hub.inventory();
  expect(orphan.profile?.source).toBe("removed");
  const current = { name: orphan.profile!.id, revision: orphan.profile!.revision };
  await expect(
    hub.manageServer({ action: "reimport", ...current }, undefined, authorize),
  ).rejects.toThrow(/No provider file/);
  expect(await hub.manageServer({ action: "remove", ...current }, undefined, authorize)).toEqual({
    removed: true,
  });
  expect(await hub.inventory(undefined, true)).toEqual([]);
});

it("adopts one connection for the same server spelled differently by two providers", async () => {
  const { home, open, files } = setup();
  write(files.claudeConfig, {
    mcpServers: { hostinger: { command: "npx", args: ["-y", "hostinger-api-mcp@latest"] } },
  });
  write(join(home, ".cursor", "mcp.json"), {
    mcpServers: {
      "hostinger-api": { command: "cmd", args: ["/c", "npx.cmd", "hostinger-api-mcp"] },
      other: { command: "npx", args: ["-y", "another-mcp"] },
    },
  });
  const connections = await open().inventory();
  expect(connections.map((def) => def.name).sort()).toEqual(["hostinger", "other"]);
  expect(
    connections.find((def) => def.name === "hostinger")?.aliases.map((alias) => alias.provider),
  ).toEqual(expect.arrayContaining(["claude", "cursor"]));
});

it("makes an adopted global connection discoverable from every provider without opening it", async () => {
  const { files, open } = setup();
  write(files.claudeConfig, {
    mcpServers: {
      example: {
        command: process.execPath,
        args: [fixture],
        env: { FAKE_MCP_PROJECT_TOKEN: "fixture-global" },
      },
    },
  });
  const hub = open();
  const tools = new HubExternalMcpTools({ hub });
  for (const provider of HARNESSES) {
    const { servers } = await tools.list(
      { sessionId: provider, provider, projectId: "fixture" },
      {},
    );
    expect(servers.map(({ name, scope, access, state }) => [name, scope, access, state])).toEqual([
      ["example", "user", "on-demand", "unknown"],
    ]);
    expect(JSON.stringify(servers).includes("fixture-global")).toBe(false);
  }
  expect((await hub.status()).running).toBe(0);
});

it("removes a disabled adopted connection from discovery and suppresses native aliases", async () => {
  const { files, open } = setup();
  write(files.claudeConfig, { mcpServers: { example: { command: "npx", args: ["fixture-mcp"] } } });
  write(files.codexConfig, '[mcp_servers.example]\ncommand = "npx"\nargs = ["fixture-mcp"]');
  const hub = open();
  const [def] = await hub.inventory();
  await hub.manageServer(
    {
      action: "setEnabled",
      name: def.profile!.id,
      revision: def.profile!.revision,
      enabled: false,
    },
    undefined,
    authorize,
  );
  expect(await hub.inventory()).toEqual([]);
  expect(await hub.publication("http://127.0.0.1:41999")).toEqual({
    generation: 1,
    servers: [],
    disable: { claude: ["example"], codex: ["example"], opencode: [] },
    native: {},
  });
});

it("isolates an unknown stdio server per session in the project folder until the owner shares it", async () => {
  const { home, project, files, open } = setup();
  mkdirSync(project);
  write(files.claudeConfig, {
    mcpServers: {
      hostinger: {
        command: process.execPath,
        args: [fixture],
        env: { FAKE_MCP_START_LOG: join(home, "starts") },
      },
    },
  });
  const hub = open();
  const [first, second] = await Promise.all([
    profileCheck(hub, "thread-1", project),
    profileCheck(hub, "thread-2", project),
  ]);
  expect(first.pid).not.toBe(second.pid);
  expect(inFolder(first.cwd, project)).toBe(true);
  const [def] = await hub.inventory();
  const edit = { name: def.profile!.id, revision: def.profile!.revision };
  const perProject = await hub.manageServer(
    { action: "setSharing", ...edit, sharing: "project" },
    undefined,
    authorize,
  );
  if (!("revision" in perProject)) throw new Error("Expected a connection.");
  const [third, fourth, elsewhere] = await Promise.all([
    profileCheck(hub, "thread-1", project),
    profileCheck(hub, "thread-2", project),
    profileCheck(hub, "thread-3"),
  ]);
  expect(third.pid).toBe(fourth.pid);
  expect(inFolder(third.cwd, project)).toBe(true);
  expect(elsewhere.pid).not.toBe(third.pid);
  await hub.manageServer(
    { action: "setSharing", ...edit, revision: perProject.revision, sharing: "shared" },
    undefined,
    authorize,
  );
  const [fifth, sixth] = await Promise.all([
    profileCheck(hub, "thread-1", project),
    profileCheck(hub, "thread-3"),
  ]);
  expect(fifth.pid).toBe(sixth.pid);
  expect(inFolder(fifth.cwd, project)).toBe(false);
  const [shared] = await hub.inventory();
  expect(shared.profile?.sharing).toBe("shared");
  await hub.manageServer(
    { action: "setSharing", ...edit, revision: shared.profile!.revision, sharing: "session" },
    undefined,
    authorize,
  );
  const [seventh, eighth] = await Promise.all([
    profileCheck(hub, "thread-1", project),
    profileCheck(hub, "thread-2", project),
  ]);
  expect(seventh.pid).not.toBe(eighth.pid);
  expect(inFolder(seventh.cwd, project)).toBe(true);
  expect(inFolder(eighth.cwd, project)).toBe(true);
});

it("keeps the owner's read-only tools on an adopted connection and never on a repository one", async () => {
  const { home, project, files, open } = setup();
  mkdirSync(project);
  const annotated = fileURLToPath(new URL("./fixtures/annotated-mcp-server.mjs", import.meta.url));
  const config = (log: string) => ({
    command: process.execPath,
    args: [annotated],
    env: { FAKE_MCP_START_LOG: join(home, log) },
  });
  write(files.claudeConfig, { mcpServers: { wiki: config("user") } });
  write(join(project, ".mcp.json"), {
    mcpServers: { repo: { ...config("repo"), args: [annotated, "--repo"] } },
  });
  const hub = open();
  const tools = new HubExternalMcpTools({ hub });
  const ctx = { sessionId: "external_grant", projectId: "p", cwd: project };
  const access = async (server: string, tool: string) => {
    await tools.describe(ctx, { server });
    return tools.classify(ctx, server, tool);
  };
  const mark = async (name: string, cwd: string | undefined, readTools: string[]) => {
    const def = (await hub.inventory(project)).find((item) => item.name === name)!;
    return hub.manageServer(
      {
        action: "setReadTools",
        name: def.profile!.id,
        revision: def.profile!.revision,
        readTools,
      },
      cwd,
      authorize,
    );
  };
  // The session has already seen the tool as a write; the owner's choice still applies to it.
  expect(await access("wiki", "mutate")).toBe("write");
  await mark("wiki", undefined, ["mutate", "risky", "mutate"]);
  expect(await access("wiki", "mutate")).toBe("read");
  expect(await access("wiki", "risky")).toBe("write");
  expect(await access("wiki", "big")).toBe("write");
  // The choice survives a Host restart.
  const [saved] = await open().inventory();
  expect(saved.profile?.readTools).toEqual(["mutate", "risky"]);
  await mark("wiki", undefined, []);
  expect(await access("wiki", "mutate")).toBe("write");
  await mark("repo", project, ["mutate"]);
  expect(await access("repo", "mutate")).toBe("write");
});

it("runs a shared global and overridden stdio connection concurrently with exactly two processes", async () => {
  const { home, project, other, files, open } = setup();
  const startLog = join(home, "starts");
  const localConfig = join(project, ".mcp.json");
  const config = (secret: string) => ({
    command: process.execPath,
    args: [fixture],
    env: { FAKE_MCP_START_LOG: startLog, FAKE_MCP_PROJECT_TOKEN: secret },
  });
  write(files.claudeConfig, { mcpServers: { hostinger: config("fixture-global") } });
  write(localConfig, { mcpServers: { otherName: config("fixture-project") } });
  const hub = open();
  const [local] = await hub.inventory(project);
  const [global] = await hub.inventory(other);
  expect(local).toMatchObject({
    name: "hostinger",
    overridesGlobal: true,
    profile: { scope: "project" },
  });
  expect(global).toMatchObject({ name: "hostinger", profile: { scope: "user" } });
  expect(local.profile?.id).not.toBe(global.profile?.id);
  for (const [cwd, def] of [
    [project, local],
    [undefined, global],
  ] as const)
    await hub.manageServer(
      {
        action: "setSharing",
        name: def.profile!.id,
        revision: def.profile!.revision,
        sharing: "shared",
      },
      cwd,
      authorize,
    );
  const scopes = [project, other, project, undefined, other, project, undefined, project];
  const began = performance.now();
  const handles = await Promise.all(
    scopes.map(async (cwd, id) => ({
      cwd,
      result: (
        await hub.serve(
          "hostinger",
          `thread-${id}`,
          {
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "profile-check" },
          },
          cwd,
        )
      )?.result.structuredContent,
    })),
  );
  const elapsed = Math.round(performance.now() - began);
  const globalPids = new Set(
    handles.filter(({ cwd }) => cwd !== project).map(({ result }) => result.pid),
  );
  const projectPids = new Set(
    handles.filter(({ cwd }) => cwd === project).map(({ result }) => result.pid),
  );
  expect(globalPids.size).toBe(1);
  expect(projectPids.size).toBe(1);
  expect([...globalPids][0]).not.toBe([...projectPids][0]);
  for (const { cwd, result } of handles)
    expect(result.account).toBe(digest(cwd === project ? "fixture-project" : "fixture-global"));
  expect(readFileSync(startLog, "utf8").trim().split("\n")).toHaveLength(2);
  console.info(
    `MCP stdio measurement: ${scopes.length} concurrent calls, 2 connections, 2 processes, ${elapsed} ms`,
  );
  expect(readFileSync(localConfig, "utf8")).toBe(
    JSON.stringify({ mcpServers: { otherName: config("fixture-project") } }),
  );
});

it("isolates two project-only accounts for the same server even with shared processes", async () => {
  const { project, other, open } = setup();
  for (const [cwd, account] of [
    [project, "left"],
    [other, "right"],
  ]) {
    write(join(cwd, ".mcp.json"), {
      mcpServers: {
        hostinger: {
          command: process.execPath,
          args: [fixture],
          env: { FAKE_MCP_PROJECT_TOKEN: account },
        },
      },
    });
  }
  const hub = open();
  expect(await hub.inventory()).toEqual([]);
  for (const cwd of [project, other]) {
    const [def] = await hub.inventory(cwd);
    await hub.manageServer(
      {
        action: "setSharing",
        name: def.profile!.id,
        revision: def.profile!.revision,
        sharing: "shared",
      },
      cwd,
      authorize,
    );
  }
  const [left, right, leftAgain] = await Promise.all([
    profileCheck(hub, "thread-a", project),
    profileCheck(hub, "thread-b", other),
    profileCheck(hub, "thread-c", project),
  ]);
  expect(left.pid).toBe(leftAgain.pid);
  expect(left.pid).not.toBe(right.pid);
  expect(left.account).toBe(digest("left"));
  expect(right.account).toBe(digest("right"));
});

it("publishes distinct names for a project label that collides with a different global endpoint", async () => {
  const { project, files, open } = setup();
  write(files.claudeConfig, {
    mcpServers: {
      example: { url: "https://global.example.test", headers: { Authorization: "fixture-global" } },
    },
  });
  write(join(project, ".mcp.json"), {
    mcpServers: {
      example: { url: "https://local.example.test", headers: { Authorization: "fixture-project" } },
    },
  });
  const hub = open();
  const tools = new HubExternalMcpTools({ hub });
  const context = { sessionId: "thread", projectId: "fixture", cwd: project };
  expect((await tools.list(context, {})).servers.map(({ name, scope }) => [name, scope])).toEqual([
    ["example", "user"],
    ["example-project", "project"],
  ]);
  expect(await tools.names(context)).toEqual(["example", "example-project"]);
  expect((await hub.inventory(project)).every((def) => !def.overridesGlobal)).toBe(true);
});

it("reuses the same stdio process after changing discovery to session wiring", async () => {
  const { home, project, files, open } = setup();
  const log = join(home, "starts");
  mkdirSync(project);
  write(files.claudeConfig, {
    mcpServers: {
      hostinger: { command: process.execPath, args: [fixture], env: { FAKE_MCP_START_LOG: log } },
    },
  });
  const hub = open();
  const tools = new HubExternalMcpTools({ hub });
  const context = { sessionId: "thread", projectId: "fixture", cwd: project };
  expect((await tools.list(context, {})).servers[0].access).toBe("on-demand");
  await tools.describe(context, { server: "hostinger" });
  const result = await tools.call(context, {
    server: "hostinger",
    tool: "echo",
    arguments: {},
    requestId: "one",
  });
  expect(result.isError).toBe(false);
  await writeLoadingPolicy(hub.dataDir, { version: 1, mode: "always", direct: [] });
  hub.resetPublications();
  const startup = await hub.publication("http://127.0.0.1:41800", project);
  expect(startup.servers.map(({ name }) => name)).toEqual(["hostinger"]);
  const wired = await profileCheck(hub, context.sessionId, project);
  expect(readFileSync(log, "utf8").trim().split("\n").map(Number)).toEqual([wired.pid]);
});

it("shares inherited HTTP sessions across projects, isolates overrides, and probes freshly", async () => {
  const { project, other, files, open } = setup();
  const url = "https://example.test/mcp";
  const globalSecret = "Bearer fixture-hub-global";
  const projectSecret = "Bearer fixture-hub-project";
  write(files.claudeConfig, {
    mcpServers: { cloudflare: { url, headers: { Authorization: globalSecret } } },
  });
  write(join(project, ".cursor", "mcp.json"), {
    mcpServers: {
      local: { url: url + "?account=project", headers: { Authorization: projectSecret } },
    },
  });
  const initialized = new Map<string, string>();
  const used = new Set<string>();
  const deleted = new Set<string>();
  const hub = open();
  const upstream = (async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const account = digest(headers.get("authorization") ?? "");
    const session = headers.get("mcp-session-id");
    if (init.method === "DELETE") {
      if (session) deleted.add(session);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(String(init.body));
    const respond = (result: unknown, id: string) =>
      Response.json({ jsonrpc: "2.0", id: body.id, result }, { headers: { "Mcp-Session-Id": id } });
    if (body.method === "initialize") {
      const id = String(initialized.size + 1);
      initialized.set(id, account);
      return respond({ protocolVersion: "2025-06-18", capabilities: { tools: {} } }, id);
    }
    if (!session || initialized.get(session) !== account)
      return new Response(null, { status: 403 });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "tools/list")
      return respond({ tools: [{ name: "read", annotations: { readOnlyHint: true } }] }, session);
    used.add(session);
    return respond({ content: [{ type: "text", text: headers.get("authorization") }] }, session);
  }) as typeof fetch;
  const tools = new HubExternalMcpTools({ hub, fetch: upstream });
  const scopes = [project, other, undefined, project, other, project];
  const contexts = scopes.map((cwd, id) => ({ sessionId: String(id), projectId: "", cwd }));
  expect((await tools.list(contexts[0], {})).servers).toHaveLength(1);
  expect(initialized.size).toBe(0);
  const began = performance.now();
  const replies = await Promise.all(
    contexts.map((ctx, id) =>
      tools.call(ctx, {
        server: "cloudflare",
        tool: "read",
        arguments: {},
        requestId: `request-${id}`,
      }),
    ),
  );
  expect(replies.every((reply) => !reply.isError && reply.text === "[secret:mcp]")).toBe(true);
  expect([...initialized.values()].sort()).toEqual(
    [digest(globalSecret), digest(projectSecret)].sort(),
  );
  expect(used.size).toBe(2);
  console.info(
    `MCP HTTP measurement: ${scopes.length} concurrent calls, 2 connections, 2 sessions, ${Math.round(performance.now() - began)} ms`,
  );
  await expect(
    tools.call(
      { ...contexts[0], cwd: other },
      {
        server: "cloudflare",
        tool: "read",
        arguments: {},
        requestId: "request-0",
      },
    ),
  ).rejects.toThrow(/requestId/);
  expect((await tools.probe("cloudflare", project)).toolCount).toBe(1);
  expect(initialized.size).toBe(3);
  expect(deleted.size).toBe(1);
  hub.shutdown();
  expect(deleted.size).toBe(3);
  const recovered = new HubExternalMcpTools({ hub: open(), fetch: upstream });
  const reply = await recovered.call(contexts[0], {
    server: "cloudflare",
    tool: "read",
    arguments: {},
    requestId: "after-restart",
  });
  expect(reply).toMatchObject({ isError: false, text: "[secret:mcp]" });
  expect(initialized.size).toBe(4);
  expect(used.has("4")).toBe(true);
});
