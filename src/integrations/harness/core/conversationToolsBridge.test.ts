import { afterEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("./child", () => ({ invokeProviderCommand: invoke }));
afterEach(() => vi.useRealTimers());
import {
  clearConversationToolsBridgeCache,
  conversationToolsAcpServers,
  conversationToolsBridge,
  conversationToolsSpawnArgs,
  externalMcpGeneration,
  hubPermissionScope,
  hubServerScope,
} from "./conversationToolsBridge";
import { socialSpawnArgs } from "./socialBridge";

const bridge = {
  command: "C:\\Program Files\\nodejs\\node.exe",
  args: ["G:\\bycoda Host\\host.mjs"],
};
it("checks the scoped ByWire shortcut against plan, indexing, and direct-call permissions", async () => {
  invoke.mockResolvedValueOnce("read");
  expect(await hubPermissionScope("owner", "mcp__bycoda-conversation__bywire", {})).toBe("read");
  expect(invoke).toHaveBeenLastCalledWith("harness_hub_tool_scope", {
    sessionId: "owner",
    group: "conversation",
    toolId: "conversation:mcp.execute",
  });
  invoke.mockResolvedValueOnce("read");
  expect(
    await hubPermissionScope("owner", "mcp__bywire__bywire", {
      call: "stripe/list",
      max: "amount",
    }),
  ).toBe("read");
  expect(invoke).toHaveBeenLastCalledWith("harness_hub_tool_scope", {
    sessionId: "owner",
    group: "conversation",
    toolId: "conversation:mcp.execute",
  });
  expect(
    await hubPermissionScope("owner", "mcp__bycoda-conversation__bywire", {
      describe: "stripe",
    }),
  ).toBeUndefined();
  invoke.mockResolvedValueOnce("host");
  expect(
    await hubPermissionScope("owner", "mcp__bycoda-conversation__bywire", {
      call: "stripe/stripe_api_write",
      arguments: { amount: 100 },
      requestId: "w1",
    }),
  ).toBe("host");
  expect(invoke).toHaveBeenLastCalledWith("harness_hub_tool_scope", {
    sessionId: "owner",
    group: "conversation",
    toolId: "conversation:mcp.tools.call",
    call: "stripe/stripe_api_write",
  });
  invoke.mockResolvedValueOnce("host");
  expect(
    await hubPermissionScope("owner", "mcp__bycoda-conversation__bywire", {
      resource: "docs/file:///a.md",
    }),
  ).toBe("host");
  expect(invoke).toHaveBeenLastCalledWith("harness_hub_tool_scope", {
    sessionId: "owner",
    group: "conversation",
    toolId: "conversation:mcp.tools.call",
  });
  expect(await hubPermissionScope("owner", "bywire", {})).toBeUndefined();
});
it("gets call permission from the Host and ignores an unscoped wrapper name", async () => {
  const name = "mcp__bycoda-conversation__conversation_tools_call";
  const input = { id: "conversation:sessions.read", input: { sessionId: "target" } };
  invoke.mockResolvedValueOnce("read");
  expect(await hubPermissionScope("owner", name, input)).toBe("read");
  expect(invoke).toHaveBeenLastCalledWith("harness_hub_tool_scope", {
    sessionId: "owner",
    group: "conversation",
    toolId: "conversation:sessions.read",
  });
  expect(await hubPermissionScope("owner", "conversation_tools_call", input)).toBeUndefined();
  invoke.mockRejectedValueOnce(new Error("Authority revoked"));
  expect(await hubPermissionScope("owner", name, input)).toBeUndefined();
});

it("asks the Host whether an MCP tool or elicitation server is Hub-gated, never for built-ins", async () => {
  invoke.mockClear();
  invoke.mockResolvedValueOnce("host");
  expect(await hubPermissionScope("s", "mcp__docs_v2__search", {})).toBe("host");
  expect(invoke).toHaveBeenLastCalledWith("harness_hub_tool_scope", {
    sessionId: "s",
    toolName: "mcp__docs_v2__search",
  });
  invoke.mockResolvedValueOnce("host");
  expect(await hubPermissionScope("s", "docs.v2:search", {})).toBe("host");
  // An unexpected answer or a failed lookup keeps the provider's prompt.
  invoke.mockResolvedValueOnce("allow");
  expect(await hubPermissionScope("s", "mcp__docs__search", {})).toBeUndefined();
  invoke.mockRejectedValueOnce(new Error("offline"));
  expect(await hubPermissionScope("s", "mcp__docs__search", {})).toBeUndefined();
  const calls = invoke.mock.calls.length;
  for (const name of ["Bash", "Edit", "mcp__", "mcp__docs__", ":search"])
    expect(hubPermissionScope("s", name, {})).toBeUndefined();
  expect(invoke.mock.calls.length).toBe(calls);
  invoke.mockResolvedValueOnce("host");
  expect(await hubServerScope("s", "docs")).toBe("host");
  expect(invoke).toHaveBeenLastCalledWith("harness_hub_tool_scope", {
    sessionId: "s",
    server: "docs",
  });
  // The gateway call relays a Host `host` answer as well.
  invoke.mockResolvedValueOnce("host");
  expect(
    await hubPermissionScope("s", "mcp__bycoda-conversation__conversation_tools_call", {
      id: "external:docs:search",
      input: {},
    }),
  ).toBe("host");
});

it("reads bycoda's own catalog without a prompt only on the exact server", async () => {
  const search = "conversation_tools_search";
  const describe = "conversation_tools_describe";
  expect(await hubPermissionScope("owner", `bycoda_conversation:${search}`, {})).toBeUndefined();
  expect(await hubPermissionScope("owner", `bycoda-conversation:${search}`, {})).toBe("read");
  expect(
    await hubPermissionScope("owner", `bycoda-conversation:${describe}`, {
      ids: ["conversation:notes.read"],
    }),
  ).toBe("read");
});
describe("Provider conversation tool bridge", () => {
  it("merges conversation tool MCP with existing Claude social and custom tools", () => {
    const args = socialSpawnArgs("claude", ["--print", "--output-format", "stream-json"], bridge);
    const launch = conversationToolsSpawnArgs("claude", args, bridge);
    expect(launch.filter((arg) => arg === "--mcp-config")).toHaveLength(1);
    const config = JSON.parse(launch[launch.indexOf("--mcp-config") + 1]);
    expect(Object.keys(config.mcpServers)).toEqual(["bycoda-social", "bycoda-conversation"]);
    expect(config.mcpServers["bycoda-conversation"].args).toEqual([
      ...bridge.args,
      "conversation-mcp",
    ]);
    expect(JSON.stringify(config)).not.toContain("TOKEN");
    const custom = [
      "--print",
      "--mcp-config",
      JSON.stringify({ mcpServers: { custom: { command: "custom" } } }),
    ];
    const merged = conversationToolsSpawnArgs("claude", custom, bridge);
    expect(JSON.parse(merged[merged.indexOf("--mcp-config") + 1]).mcpServers.custom).toEqual({
      command: "custom",
    });
    expect(custom).toHaveLength(3);
  });

  it("adds Codex environment forwarding after social configuration and keeps helper/auth launches intact", () => {
    const args = conversationToolsSpawnArgs(
      "codex",
      socialSpawnArgs("codex", ["app-server"], bridge),
      bridge,
    );
    expect(args.join(" ")).toContain("mcp_servers.bycoda-conversation.env_vars=");
    expect(args.join(" ")).toContain("BYCODA_APP_ENDPOINT");
    expect(args.join(" ")).toContain("BYCODA_APP_TOKEN");
    expect(args.join(" ")).toContain("mcp_servers.bycoda-social.command=");
    expect(args.at(-1)).toBe("app-server");
    for (const [provider, input] of [
      ["claude", ["auth", "login"]],
      ["claude", ["--strict-mcp-config"]],
      ["claude", ["--max-turns", "1"]],
      ["codex", ["login"]],
      ["codex", ["help", "app-server"]],
    ] as const)
      expect(conversationToolsSpawnArgs(provider, [...input], bridge)).toEqual(input);
    expect(conversationToolsSpawnArgs("codex", ["app-server"], null)).toEqual(["app-server"]);
  });

  it("uses ACP metadata without credentials", () => {
    expect(conversationToolsAcpServers(bridge)).toEqual([
      {
        name: "bycoda-conversation",
        command: bridge.command,
        args: [...bridge.args, "conversation-mcp"],
        env: [],
      },
    ]);
  });

  it("wires every Hub-hosted server as an ext-mcp ACP entry except ones the agent loads itself", () => {
    const hosted = (name: string, sources: string[]) => ({
      name,
      codexName: name.replaceAll(".", "-"),
      url: `http://127.0.0.1:4555/mcp/ext/${name}`,
      kind: "http" as const,
      sources,
    });
    const withManaged = {
      ...bridge,
      externalMcp: {
        native: { cursor: ["same-name"] },
        servers: [
          hosted("bycoda-linear-1234", ["bycoda"]),
          hosted("inherited.stdio", ["claude", "codex-project"]),
          hosted("cursor-own", ["cursor"]),
          hosted("cursor-repo", ["claude", "cursor-project"]),
          hosted("same-name", ["claude"]),
          {
            name: "passthrough-http",
            codexName: "passthrough-http",
            url: "https://example.test/mcp",
            kind: "http" as const,
            sources: ["bycoda"],
            passthrough: {
              url: "https://example.test/mcp",
              aliases: { claude: [], codex: [], opencode: [] },
            },
          },
          hosted("bycoda-social", ["bycoda"]),
          hosted("empty-sources", []),
        ],
        disable: { claude: [], codex: [] },
      },
    };
    const names = (provider?: string) =>
      conversationToolsAcpServers(withManaged, provider).map((server) => server.name);
    const conversation = {
      name: "bycoda-conversation",
      command: bridge.command,
      args: [...bridge.args, "conversation-mcp"],
      env: [],
    };
    expect(conversationToolsAcpServers(withManaged, "grok")).toEqual([
      conversation,
      ...["bycoda-linear-1234", "inherited.stdio", "cursor-own", "cursor-repo", "same-name"].map(
        (name) => ({
          name,
          command: bridge.command,
          args: [...bridge.args, "ext-mcp", name],
          env: [],
        }),
      ),
      {
        name: "empty-sources",
        command: bridge.command,
        args: [...bridge.args, "ext-mcp", "empty-sources"],
        env: [],
      },
    ]);
    // Cursor loads its own and its repository's servers, and one of the same name.
    expect(names("cursor")).toEqual([
      "bycoda-conversation",
      "bycoda-linear-1234",
      "inherited.stdio",
      "empty-sources",
    ]);
    // OpenCode gets the Hub servers through its inline configuration only.
    expect(names("opencode")).toEqual(["bycoda-conversation"]);
  });

  it("clears cached bridge answers on demand and exposes externalMcpGeneration", async () => {
    invoke.mockResolvedValueOnce({
      ...bridge,
      externalMcp: { servers: [], disable: { claude: [], codex: [] }, generation: 1 },
    });
    expect(await externalMcpGeneration("hub-gen")).toBe(1);
    clearConversationToolsBridgeCache();
    invoke.mockResolvedValueOnce({
      ...bridge,
      externalMcp: { servers: [], disable: { claude: [], codex: [] }, generation: 2 },
    });
    expect(await externalMcpGeneration("hub-gen")).toBe(2);
  });

  it("normalizes child suffixes, caches only executable metadata and retries offline hosts after a short pause", async () => {
    vi.useFakeTimers();
    invoke.mockRejectedValueOnce(new Error("Offline"));
    expect(await conversationToolsBridge("logs-offline")).toBeNull();
    const offlineCalls = invoke.mock.calls.length;
    expect(await conversationToolsBridge("logs-offline#2")).toBeNull();
    expect(invoke.mock.calls).toHaveLength(offlineCalls);
    vi.advanceTimersByTime(30_001);
    invoke.mockResolvedValueOnce({ ...bridge, token: "never-in-renderer" });
    expect(await conversationToolsBridge("logs-offline#2")).toEqual(bridge);
    expect(invoke).toHaveBeenLastCalledWith("harness_conversation_tools_bridge", {
      sessionId: "logs-offline",
    });
    const calls = invoke.mock.calls.length;
    expect(await conversationToolsBridge("logs-offline#3")).toEqual(bridge);
    expect(invoke.mock.calls).toHaveLength(calls);
    invoke.mockResolvedValueOnce({ command: "node", args: [17] });
    expect(await conversationToolsBridge("logs-malformed")).toBeNull();
  });

  it("asks the Host again after its restart window instead of reusing the earlier executable", async () => {
    vi.useFakeTimers();
    invoke.mockResolvedValueOnce({ ...bridge, command: "old-host-node" });
    expect((await conversationToolsBridge("host-restart"))?.command).toBe("old-host-node");
    const calls = invoke.mock.calls.length;
    expect((await conversationToolsBridge("host-restart#2"))?.command).toBe("old-host-node");
    expect(invoke.mock.calls).toHaveLength(calls);
    vi.advanceTimersByTime(5_001);
    // The restarting Host does not answer: no bridge, never the old one.
    invoke.mockRejectedValueOnce(new Error("Host restarting"));
    expect(await conversationToolsBridge("host-restart")).toBeNull();
    vi.advanceTimersByTime(2_001);
    invoke.mockResolvedValueOnce({ ...bridge, command: "new-host-node" });
    expect((await conversationToolsBridge("host-restart"))?.command).toBe("new-host-node");
    // Another session never inherits this session's answer.
    invoke.mockResolvedValueOnce({ ...bridge, command: "other-host-node" });
    expect((await conversationToolsBridge("host-restart-other"))?.command).toBe("other-host-node");
  });

  it("keeps a valid MCP hub declaration on the bridge and drops a malformed one", async () => {
    const externalMcp = {
      servers: [
        {
          name: "arc",
          url: "http://127.0.0.1:4555/mcp/ext/arc",
          kind: "stdio",
          sources: ["user"],
        },
      ],
      disable: { claude: [], codex: ["arc"] },
    };
    invoke.mockResolvedValueOnce({ ...bridge, externalMcp, token: "never" });
    const found = await conversationToolsBridge("hub-valid");
    // Parsing fills `codexName` from `name` when the host does not send one.
    expect(found).toEqual({
      ...bridge,
      externalMcp: {
        ...externalMcp,
        disable: { ...externalMcp.disable, opencode: [] },
        servers: externalMcp.servers.map((server) => ({ ...server, codexName: server.name })),
      },
    });
    invoke.mockResolvedValueOnce({ ...bridge, externalMcp: { servers: "nope", disable: {} } });
    expect(await conversationToolsBridge("hub-malformed")).toEqual(bridge);
  });

  it("moves hub servers onto the broker origin from mcpUrl and keeps passthrough URLs", async () => {
    const hub = {
      name: "arc",
      url: "http://127.0.0.1:4555/mcp/ext/arc",
      kind: "stdio",
      sources: ["user"],
    };
    const passthrough = {
      name: "uiarc",
      url: "https://uiarc.dev/api/mcp",
      kind: "http",
      sources: ["user"],
      passthrough: {
        url: "https://uiarc.dev/api/mcp",
        aliases: { claude: ["uiarc"], codex: [], opencode: [] },
      },
    };
    const externalMcp = { servers: [hub, passthrough], disable: { claude: [], codex: [] } };
    invoke.mockResolvedValueOnce({
      ...bridge,
      mcpUrl: "http://127.0.0.1:5511/mcp/conversation",
      externalMcp,
    });
    const found = await conversationToolsBridge("hub-broker-origin");
    expect(found?.externalMcp?.servers.map((server) => server.url)).toEqual([
      "http://127.0.0.1:5511/mcp/ext/arc",
      "https://uiarc.dev/api/mcp",
    ]);
    // Without a broker url the published relay url is the only one the launch can use.
    invoke.mockResolvedValueOnce({ ...bridge, externalMcp });
    const unbrokered = await conversationToolsBridge("hub-no-broker");
    expect(unbrokered?.externalMcp?.servers[0].url).toBe("http://127.0.0.1:4555/mcp/ext/arc");
  });

  it("sets a 300 s per-server deadline for bycoda-conversation on Claude and Codex only", () => {
    // Claude per-server `timeout` (ms) overrides MCP_TOOL_TIMEOUT; Codex `tool_timeout_sec` (s).
    const claudeStdio = conversationToolsSpawnArgs(
      "claude",
      ["--print", "--output-format", "stream-json"],
      bridge,
    );
    const stdioConfig = JSON.parse(claudeStdio[claudeStdio.indexOf("--mcp-config") + 1]);
    expect(stdioConfig.mcpServers["bycoda-conversation"].timeout).toBe(300_000);
    const http = { ...bridge, mcpUrl: "http://127.0.0.1:5175/mcp/conversation" };
    const claudeHttp = conversationToolsSpawnArgs("claude", ["--print"], http);
    const httpConfig = JSON.parse(claudeHttp[claudeHttp.indexOf("--mcp-config") + 1]);
    expect(httpConfig.mcpServers["bycoda-conversation"]).toMatchObject({
      type: "http",
      timeout: 300_000,
    });
    const codexStdio = conversationToolsSpawnArgs("codex", ["app-server"], bridge);
    expect(codexStdio).toContain("mcp_servers.bycoda-conversation.tool_timeout_sec=300");
    const codexHttp = conversationToolsSpawnArgs("codex", ["app-server"], http);
    expect(codexHttp).toEqual(
      expect.arrayContaining(["-c", "mcp_servers.bycoda-conversation.tool_timeout_sec=300"]),
    );
    expect(codexHttp.indexOf("mcp_servers.bycoda-conversation.tool_timeout_sec=300")).toBeLessThan(
      codexHttp.indexOf("app-server"),
    );
    // ACP mcpServers entries have no deadline field, so ACP providers get none from bycoda.
    expect(conversationToolsAcpServers(bridge)[0]).not.toHaveProperty("timeout");
    // Non-app-server Codex launches never receive the bycoda MCP server at all.
    expect(conversationToolsSpawnArgs("codex", ["exec"], bridge)).toEqual(["exec"]);
  });

  it("keeps Claude on the gateway during cold discovery and leaves isolated helpers alone", () => {
    const externalMcp = {
      servers: [
        {
          name: "arc",
          url: "http://127.0.0.1:4555/mcp/ext/arc",
          kind: "stdio" as const,
          sources: ["user"],
        },
      ],
      disable: { claude: [], codex: ["rea"] },
    };
    const withHub = { ...bridge, externalMcp };
    const interactive = ["--print", "--setting-sources=user,project,local", "--settings", "{}"];
    const launch = conversationToolsSpawnArgs("claude", [...interactive], withHub);
    expect(launch).toContain("--strict-mcp-config");
    expect(launch).toContain("--setting-sources=user,project,local");
    const config = JSON.parse(launch[launch.indexOf("--mcp-config") + 1]);
    expect(Object.keys(config.mcpServers)).toEqual(["bycoda-conversation", "arc"]);
    expect(config.mcpServers.arc.url).toBe("http://127.0.0.1:4555/mcp/ext/arc");
    const codex = conversationToolsSpawnArgs("codex", ["app-server"], withHub);
    expect(codex).not.toContain("mcp_servers.rea={enabled=false}");
    expect(codex.at(-1)).toBe("app-server");
    const isolated = [
      "--print",
      "--no-session-persistence",
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify({ mcpServers: {} }),
    ];
    expect(conversationToolsSpawnArgs("claude", [...isolated], withHub)).toEqual(isolated);
    expect(conversationToolsSpawnArgs("claude", [...interactive], { ...bridge })).toEqual([
      ...interactive,
      "--mcp-config",
      JSON.stringify({
        mcpServers: {
          "bycoda-conversation": {
            command: bridge.command,
            args: [...bridge.args, "conversation-mcp"],
            timeout: 300_000,
          },
        },
      }),
    ]);
  });

  it("picks up the MCP hub on a later launch when the first answer was published before the hub", async () => {
    vi.useFakeTimers();
    const mcpUrl = "http://127.0.0.1:4555/mcp/conversation";
    const externalMcp = {
      servers: [
        {
          name: "arc",
          url: "http://127.0.0.1:4555/mcp/ext/arc",
          kind: "stdio",
          sources: ["user"],
        },
      ],
      disable: { claude: [], codex: [] },
    };
    invoke.mockResolvedValueOnce({ ...bridge, mcpUrl });
    const early = await conversationToolsBridge("hub-late");
    expect(early?.externalMcp).toBeUndefined();
    const calls = invoke.mock.calls.length;
    await conversationToolsBridge("hub-late");
    expect(invoke.mock.calls).toHaveLength(calls);
    vi.advanceTimersByTime(10_001);
    invoke.mockResolvedValueOnce({ ...bridge, mcpUrl, externalMcp });
    const late = await conversationToolsBridge("hub-late");
    expect(late?.externalMcp?.servers).toHaveLength(1);
    await conversationToolsBridge("hub-late");
    expect(invoke.mock.calls).toHaveLength(calls + 1);
    // The resumed Claude launch from the installed-build report gains the hub wiring.
    const resume = [
      "--output-format",
      "stream-json",
      "--permission-prompt-tool",
      "stdio",
      "--setting-sources=user,project,local",
      "--settings",
      "{}",
      "--resume",
      "session-1",
    ];
    const launch = conversationToolsSpawnArgs("claude", resume, late);
    expect(launch.slice(0, resume.length)).toEqual(resume);
    expect(launch).toContain("--strict-mcp-config");
    const config = JSON.parse(launch[launch.lastIndexOf("--mcp-config") + 1]);
    expect(config.mcpServers.arc.url).toBe("http://127.0.0.1:4555/mcp/ext/arc");
    expect(config.mcpServers["bycoda-conversation"].url).toBe(mcpUrl);
  });

  it("wires default bykit MCP into Claude (including under --strict-mcp-config), Codex, and ACP without overwriting conflicts", async () => {
    const bykitMcp = { command: "/opt/bycoda/bin/bykit", args: ["mcp"] };
    const externalMcp = {
      servers: [
        {
          name: "arc",
          codexName: "arc",
          url: "http://127.0.0.1:4555/mcp/ext/arc",
          kind: "stdio" as const,
          sources: ["user"],
        },
      ],
      disable: { claude: [], codex: [] },
    };
    const withBykit = { ...bridge, externalMcp, bykitMcp };
    const withNative = {
      ...withBykit,
      externalMcp: { ...externalMcp, native: { gemini: ["bykit"] } },
    };
    expect(
      conversationToolsAcpServers(withNative, "gemini").map((server) => server.name),
    ).not.toContain("bykit");
    expect(
      conversationToolsAcpServers(withNative, "cursor").map((server) => server.name),
    ).toContain("bykit");
    const codexTable = 'mcp_servers.bykit={command="standalone",args=["mcp"]}';
    expect(
      conversationToolsSpawnArgs("codex", ["-c", codexTable, "app-server"], {
        ...bridge,
        bykitMcp,
      }).filter((arg) => arg.startsWith("mcp_servers.bykit")),
    ).toEqual([codexTable]);

    // Claude with externalMcp adds --strict-mcp-config AND keeps bykit in --mcp-config.
    const claudeLaunch = conversationToolsSpawnArgs("claude", ["--print"], withBykit);
    expect(claudeLaunch).toContain("--strict-mcp-config");
    const claudeConfig = JSON.parse(claudeLaunch[claudeLaunch.lastIndexOf("--mcp-config") + 1]);
    expect(claudeConfig.mcpServers.bykit).toEqual({
      ...bykitMcp,
      env: { BYKIT_AGENT: "claude" },
    });
    expect(claudeConfig.mcpServers.arc.url).toBe("http://127.0.0.1:4555/mcp/ext/arc");

    // Claude conflict protection: never overwrite a user-provided bykit MCP server.
    const userBykit = { command: "/custom/bykit", args: ["mcp", "--custom"] };
    const claudeConflict = conversationToolsSpawnArgs(
      "claude",
      ["--print", "--mcp-config", JSON.stringify({ mcpServers: { bykit: userBykit } })],
      { ...bridge, bykitMcp },
    );
    const conflictConfig = JSON.parse(
      claudeConflict[claudeConflict.lastIndexOf("--mcp-config") + 1],
    );
    expect(conflictConfig.mcpServers.bykit).toEqual(userBykit);

    // Claude isolated (--strict-mcp-config / --max-turns) never gets bykit.
    const isolated = ["--print", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'];
    expect(conversationToolsSpawnArgs("claude", isolated, withBykit)).toEqual(isolated);
    const maxTurns = ["--print", "--max-turns", "1"];
    expect(conversationToolsSpawnArgs("claude", maxTurns, withBykit)).toEqual(maxTurns);

    // Codex app-server gets mcp_servers.bykit.* and skips when a conflict exists.
    const codexLaunch = conversationToolsSpawnArgs("codex", ["app-server"], withBykit);
    expect(codexLaunch).toEqual(
      expect.arrayContaining([
        "-c",
        `mcp_servers.bykit.command=${JSON.stringify(bykitMcp.command)}`,
        "-c",
        'mcp_servers.bykit.args=["mcp"]',
        'mcp_servers.bykit.env.BYKIT_HOST_GUIDED="1"',
        'mcp_servers.bykit.env.BYKIT_AGENT="codex"',
      ]),
    );
    expect(codexLaunch.at(-1)).toBe("app-server");
    const codexConflict = conversationToolsSpawnArgs(
      "codex",
      ["-c", 'mcp_servers.bykit.command="/custom/bykit"', "app-server"],
      { ...bridge, bykitMcp },
    );
    expect(codexConflict.filter((arg) => arg.startsWith("mcp_servers.bykit.command="))).toEqual([
      'mcp_servers.bykit.command="/custom/bykit"',
    ]);
    expect(codexConflict.some((arg) => arg.includes("BYKIT_HOST_GUIDED"))).toBe(false);

    // ACP appends bykit unless externalMcp already defines a bykit server.
    expect(conversationToolsAcpServers({ ...bridge, bykitMcp })).toEqual([
      {
        name: "bycoda-conversation",
        command: bridge.command,
        args: [...bridge.args, "conversation-mcp"],
        env: [],
      },
      {
        name: "bykit",
        command: bykitMcp.command,
        args: ["mcp"],
        env: [],
      },
    ]);
    expect(conversationToolsAcpServers({ ...bridge, bykitMcp }, "antigravity").at(-1)?.env).toEqual(
      [{ name: "BYKIT_AGENT", value: "antigravity" }],
    );
    expect(
      conversationToolsAcpServers({ ...bridge, bykitMcp }, "private-profile").at(-1)?.env,
    ).toEqual([]);
    const acpConflict = conversationToolsAcpServers({
      ...bridge,
      externalMcp: {
        servers: [
          {
            name: "bykit",
            codexName: "bykit",
            url: "http://127.0.0.1:4555/mcp/ext/bykit",
            kind: "stdio",
            sources: ["bycoda"],
          },
        ],
        disable: { claude: [], codex: [] },
      },
      bykitMcp,
    });
    expect(acpConflict.filter((server) => server.name === "bykit")).toHaveLength(1);
    expect(acpConflict.find((server) => server.name === "bykit")?.args).toContain("ext-mcp");

    // Bridge lookup validates and preserves bykitMcp metadata.
    invoke.mockResolvedValueOnce({ ...bridge, bykitMcp });
    expect(await conversationToolsBridge("bykit-valid")).toMatchObject({ bykitMcp });
    invoke.mockResolvedValueOnce({ ...bridge, bykitMcp: { command: "bad\npath", args: ["mcp"] } });
    expect((await conversationToolsBridge("bykit-invalid"))?.bykitMcp).toBeUndefined();
  });
});
