import { describe, expect, it } from "vitest";
import {
  codexExternalMcpArgs,
  codexBycodaOnlyMcpConfig,
  codexExternalMcpConfig,
  codexThreadMcpConfig,
  narrowExternalMcp,
  narrowPublishedMcp,
  opencodeConfigContent,
  parseExternalMcp,
  rebaseExternalMcp,
  withExternalMcpArgs,
  wiresHostedMcp,
  opencodeLaunchEnv,
  type ExternalMcp,
} from "./externalMcpLaunch";
import { DELEGATION_PARENT_KEY } from "../../../shared/model/host-contracts/delegation";
import { MCP_SCOPE_BYCODA, MCP_SCOPE_KEY } from "./nativeToolLimits";

const hub = {
  name: "arc",
  // The user's codex config already defines a stdio `arc`, so Codex gets a distinct key.
  codexName: "arc-hub",
  url: "http://127.0.0.1:4555/mcp/ext/arc",
  kind: "stdio",
  sources: ["user"],
} as const;
const passthrough = {
  name: "uiarc",
  url: "https://uiarc.dev/api/mcp",
  kind: "http",
  sources: ["user"],
  passthrough: {
    url: "https://uiarc.dev/api/mcp",
    headers: { "X-Team": "${TEAM_NAME}" },
    aliases: { claude: ["uiarc"], codex: ["uiarc"], opencode: ["uiarc"] },
  },
};
const external = parseExternalMcp({
  servers: [hub, passthrough],
  disable: { claude: ["rea"], codex: ["rea", "a.b"] },
}) as ExternalMcp;

it("labels every provider with an MCP transport as wiring the session's Hub servers", () => {
  for (const provider of ["claude", "codex", "opencode", "cursor", "grok", "hermes", "fx", "acp"])
    expect(wiresHostedMcp(provider, false)).toBe(true);
  // Pi and Oh My Pi reach the Hub through the Host CLI; a child follows its parent's wiring.
  for (const provider of ["pi", "omp"]) expect(wiresHostedMcp(provider, false)).toBe(false);
  expect(wiresHostedMcp("claude", true)).toBe(false);
});

it("leaves an HTTP passthrough in the provider's existing configuration", () => {
  const publication = {
    ...external,
    servers: [{ ...external.servers[1], codexName: "remote-hub" }],
  };
  expect(codexExternalMcpArgs(publication)).toEqual([]);
});

it("builds OpenCode hub overrides with remote entries winning overlaps", () => {
  const config = opencodeConfigContent({
    ...external,
    disable: { ...external.disable, opencode: ["arc", "old"] },
  });
  expect(JSON.parse(config!)).toEqual({
    mcp: {
      arc: {
        type: "remote",
        url: hub.url,
        headers: { Authorization: "Bearer {env:BYCODA_CONVERSATION_TOKEN}" },
        enabled: true,
      },
      old: { type: "local", command: ["bycoda-hub-hosted"], enabled: false },
    },
  });
  expect(
    opencodeConfigContent({ servers: [], disable: { claude: [], codex: [] } }),
  ).toBeUndefined();
});

const social = [
  "--mcp-config",
  JSON.stringify({ mcpServers: { "bycoda-social": { command: "s" } } }),
];
const claudeArgs = [
  "--print",
  "--setting-sources=user,project,local",
  "--settings",
  "{}",
  ...social,
];

describe("rebaseExternalMcp", () => {
  it("re-points hub servers at the broker origin and keeps published or passthrough urls otherwise", () => {
    const parsed = parseExternalMcp({
      servers: [hub, passthrough],
      disable: { claude: [], codex: [], opencode: [] },
    });
    expect(
      parseExternalMcp({ servers: [], disable: { claude: [], codex: [], opencode: ["rea"] } })
        ?.disable.opencode,
    ).toEqual(["rea"]);
    expect(
      parseExternalMcp({ servers: [], disable: { claude: [], codex: [], opencode: "rea" } }),
    ).toBeUndefined();
    if (!parsed) throw new Error("fixture must parse");
    const broker = rebaseExternalMcp(parsed, "http://127.0.0.1:5511/mcp/conversation");
    expect(broker.servers.map((server) => server.url)).toEqual([
      "http://127.0.0.1:5511/mcp/ext/arc",
      "https://uiarc.dev/api/mcp",
    ]);
    expect(rebaseExternalMcp(parsed, undefined)).toBe(parsed);
    expect(rebaseExternalMcp(parsed, "not a url")).toBe(parsed);
  });
});

describe("parseExternalMcp", () => {
  it("accepts dotted Hub names with a bare Codex key, and the native-name hint", () => {
    const dotted = { ...hub, name: "linear.app", codexName: "linear-app" };
    const parsed = parseExternalMcp({
      servers: [dotted],
      disable: { claude: [], codex: [] },
      native: { cursor: ["linear.app"], grok: "bad" },
    });
    expect(parsed?.servers.map(({ name, codexName }) => [name, codexName])).toEqual([
      ["linear.app", "linear-app"],
    ]);
    expect(parsed?.native).toEqual({ cursor: ["linear.app"] });
    expect(codexExternalMcpArgs(parsed!)[1]).toBe(`mcp_servers.linear-app.url="${hub.url}"`);
    for (const name of [".hidden", "a".repeat(65), "a b"])
      expect(
        parseExternalMcp({
          servers: [{ ...dotted, name }],
          disable: { claude: [], codex: [] },
        }),
      ).toBeUndefined();
    // Without its own Codex key a dotted name cannot be addressed by Codex.
    expect(
      parseExternalMcp({
        servers: [{ ...dotted, codexName: undefined }],
        disable: { claude: [], codex: [] },
      }),
    ).toBeUndefined();
    expect(narrowExternalMcp(parsed!, []).native).toEqual({ cursor: ["linear.app"] });
  });

  it("accepts the host contract and rejects anything malformed as a whole", () => {
    expect(external.servers.map((server) => server.name)).toEqual(["arc", "uiarc"]);
    // codexName defaults to name; a dotted or duplicate codexName rejects the whole payload.
    expect(external.servers.map((server) => server.codexName)).toEqual(["arc-hub", "uiarc"]);
    expect(
      parseExternalMcp({
        servers: [{ ...hub, codexName: "a.b" }],
        disable: { claude: [], codex: [] },
      }),
    ).toBeUndefined();
    expect(
      parseExternalMcp({
        servers: [hub, { ...hub, name: "second" }],
        disable: { claude: [], codex: [] },
      }),
    ).toBeUndefined();
    // An unconfigured user connector (empty url) is skipped on its own; a malformed hub
    // entry still rejects everything, because hub wiring changes the launch.
    expect(
      parseExternalMcp({
        servers: [hub, { ...passthrough, name: "blank", passthrough: { url: "" } }],
        disable: { claude: [], codex: [] },
      })?.servers.map((server) => server.name),
    ).toEqual(["arc"]);
    expect(
      parseExternalMcp({
        servers: [{ ...hub, url: "" }, passthrough],
        disable: { claude: [], codex: [] },
      }),
    ).toBeUndefined();
    expect(parseExternalMcp(undefined)).toBeUndefined();
    expect(parseExternalMcp({ servers: [], disable: { claude: [], codex: [] } })).toEqual({
      servers: [],
      disable: { claude: [], codex: [], opencode: [] },
    });
    const bad = [
      { ...hub, url: "https://evil.example/mcp" },
      { ...hub, url: "http://user:pw@127.0.0.1:4555/mcp" },
      { ...hub, name: "bycoda-conversation" },
      { ...hub, name: "has space" },
      { ...hub, kind: "websocket" },
      { ...hub, sources: [1] },
    ];
    for (const server of bad)
      expect(
        parseExternalMcp({ servers: [server], disable: { claude: [], codex: [] } }),
      ).toBeUndefined();
    // Malformed passthrough entries drop only themselves.
    for (const server of [
      { ...passthrough, passthrough: { url: "ftp://x", headers: {} } },
      { ...passthrough, passthrough: { url: "https://x", headers: { A: 1 } } },
    ])
      expect(
        parseExternalMcp({ servers: [server], disable: { claude: [], codex: [] } })?.servers,
      ).toEqual([]);
    expect(
      parseExternalMcp({ servers: [hub, hub], disable: { claude: [], codex: [] } }),
    ).toBeUndefined();
    expect(
      parseExternalMcp({ servers: [], disable: { claude: "rea", codex: [] } }),
    ).toBeUndefined();
    expect(
      parseExternalMcp({ servers: [hub], disable: { claude: [], codex: [] }, generation: 0 })
        ?.generation,
    ).toBe(0);
    expect(
      parseExternalMcp({ servers: [hub], disable: { claude: [], codex: [] }, generation: 4 })
        ?.generation,
    ).toBe(4);
    for (const generation of [-1, 1.5, Number.NaN, "2", null])
      expect(
        parseExternalMcp({ servers: [], disable: { claude: [], codex: [] }, generation }),
      ).toBeUndefined();
    const versioned = parseExternalMcp({
      servers: [hub, passthrough],
      disable: { claude: [], codex: [] },
      generation: 7,
    }) as ExternalMcp;
    expect(rebaseExternalMcp(versioned, "http://127.0.0.1:5511/mcp/conversation").generation).toBe(
      7,
    );
    expect(narrowExternalMcp(versioned, ["arc"]).generation).toBe(7);
  });
});

describe("Claude external MCP launch", () => {
  it("switches to strict MCP with hub HTTP entries, forwards passthrough and keeps other settings", () => {
    const args = withExternalMcpArgs("claude", claudeArgs, external);
    expect(args.filter((arg) => arg === "--strict-mcp-config")).toHaveLength(1);
    expect(args[args.indexOf("--strict-mcp-config") + 1]).toBe("--mcp-config");
    expect(args).toContain("--setting-sources=user,project,local");
    const config = JSON.parse(args[args.indexOf("--mcp-config") + 1]);
    expect(Object.keys(config.mcpServers)).toEqual(["bycoda-social", "arc", "uiarc"]);
    expect(config.mcpServers.arc).toEqual({
      type: "http",
      url: hub.url,
      headers: { Authorization: "Bearer ${BYCODA_CONVERSATION_TOKEN}" },
    });
    expect(config.mcpServers.uiarc).toEqual({
      type: "http",
      url: "https://uiarc.dev/api/mcp",
      headers: { "X-Team": "${TEAM_NAME}" },
    });
    expect(JSON.stringify(args)).not.toMatch(/sk-|secret|token-value/i);
  });

  it("omits headers for passthrough servers that declare none and adds a config when none exists", () => {
    const plain = parseExternalMcp({
      servers: [
        {
          ...passthrough,
          passthrough: { url: "https://a.example/mcp", aliases: passthrough.passthrough.aliases },
        },
      ],
      disable: { claude: [], codex: [] },
    }) as ExternalMcp;
    expect(withExternalMcpArgs("claude", ["--print"], plain)).toEqual([
      "--print",
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify({ mcpServers: { uiarc: { type: "http", url: "https://a.example/mcp" } } }),
    ]);
  });
});

describe("Codex external MCP launch", () => {
  it("defers disabling to the actual account and trusted project config", () => {
    const external: ExternalMcp = {
      servers: [],
      disable: { claude: [], codex: ["shadcn", "openaiDeveloperDocs", "missing", "a.b"] },
    };
    const project = {
      shadcn: { command: "npx", args: ["-y", "shadcn@latest", "mcp"] },
      openaiDeveloperDocs: { url: "https://developers.openai.com/mcp" },
    };
    expect(codexExternalMcpArgs(external)).toEqual([]);
    expect(codexExternalMcpConfig(external, {})).toEqual({});
    expect(codexExternalMcpConfig(external, { mcp_servers: project })).toEqual({
      "mcp_servers.shadcn.enabled": false,
      "mcp_servers.openaiDeveloperDocs.enabled": false,
    });
  });
  it("disables listed bare names, points hub servers at HTTP with the env-referenced token", () => {
    const args = codexExternalMcpArgs(external);
    expect(args).toEqual([
      "-c",
      `mcp_servers.arc-hub.url=${JSON.stringify(hub.url)}`,
      "-c",
      'mcp_servers.arc-hub.bearer_token_env_var="BYCODA_CONVERSATION_TOKEN"',
    ]);
    expect(args.join(" ")).not.toContain("Bearer");
  });

  it("prepends to app-server launches only and leaves other codex commands alone", () => {
    const launch = withExternalMcpArgs("codex", ["app-server"], external);
    expect(launch.at(-1)).toBe("app-server");
    expect(launch).not.toContain("mcp_servers.rea={enabled=false}");
    for (const input of [["login"], ["help", "app-server"]])
      expect(withExternalMcpArgs("codex", [...input], external)).toEqual(input);
  });
});

describe("unchanged launches", () => {
  it("leaves providers without a Claude or Codex app-server launch untouched", () => {
    expect(withExternalMcpArgs("gemini", ["--acp"], external)).toEqual(["--acp"]);
    expect(withExternalMcpArgs(undefined, ["--acp"], external)).toEqual(["--acp"]);
  });
});

describe("opencodeLaunchEnv", () => {
  it("rejects an oversized override instead of letting Native silently discard it", () => {
    const oversized = {
      ...external,
      servers: external.servers.map((server) => ({
        ...server,
        url: `http://127.0.0.1/${"x".repeat(65536)}`,
      })),
    };
    expect(() => opencodeLaunchEnv(oversized, "off")).toThrow("too large to apply");
  });
  it("adds compaction without replacing the MCP configuration and omits Default overrides", () => {
    const base = JSON.parse(opencodeLaunchEnv(external)!.OPENCODE_CONFIG_CONTENT);
    expect(JSON.parse(opencodeLaunchEnv(external, "off")!.OPENCODE_CONFIG_CONTENT)).toEqual({
      ...base,
      compaction: { auto: false },
    });
    expect(JSON.parse(opencodeLaunchEnv(undefined, "on")!.OPENCODE_CONFIG_CONTENT)).toEqual({
      compaction: { auto: true },
    });
  });
  it("wraps the inline config in the env OpenCode reads and stays absent without hub data", () => {
    const env = opencodeLaunchEnv(external);
    expect(Object.keys(env ?? {})).toEqual(["OPENCODE_CONFIG_CONTENT"]);
    expect(JSON.parse(env!.OPENCODE_CONFIG_CONTENT).mcp.arc.type).toBe("remote");
    expect(opencodeLaunchEnv(undefined)).toBeUndefined();
    expect(opencodeLaunchEnv({ servers: [], disable: { claude: [], codex: [] } })).toBeUndefined();
  });
  it("adds default bykit MCP for OpenCode v1 and v2 without overwriting a user bykit server", () => {
    const bykitMcp = { command: "/opt/bycoda/bin/bykit", args: ["mcp"] };
    const v1 = JSON.parse(
      opencodeLaunchEnv(undefined, undefined, 1, bykitMcp)!.OPENCODE_CONFIG_CONTENT,
    );
    expect(v1).toEqual({
      mcp: {
        bykit: { type: "local", command: ["/opt/bycoda/bin/bykit", "mcp"], enabled: true },
      },
    });
    const v2 = JSON.parse(
      opencodeLaunchEnv(external, undefined, 2, bykitMcp)!.OPENCODE_CONFIG_CONTENT,
    );
    expect(v2.mcp.servers.bykit).toEqual({
      type: "local",
      command: ["/opt/bycoda/bin/bykit", "mcp"],
    });
    // Conflict protection: if user already has a bykit server in externalMcp, do not overwrite it.
    const conflict = {
      ...external,
      servers: [
        {
          name: "bykit",
          codexName: "bykit",
          url: "http://127.0.0.1:4555/mcp/ext/bykit",
          kind: "stdio" as const,
          sources: ["opencode"],
        },
      ],
    };
    const merged = JSON.parse(
      opencodeLaunchEnv(conflict, undefined, 2, bykitMcp)!.OPENCODE_CONFIG_CONTENT,
    );
    expect(merged.mcp.servers.bykit.type).toBe("remote");
  });
});

describe("narrowing to a member's MCP allowlist", () => {
  it("drops unlisted hub servers and disables them in each provider", () => {
    const narrowed = narrowExternalMcp(external, ["uiarc"]);
    expect(narrowed.servers.map((server) => server.name)).toEqual(["uiarc"]);
    expect(narrowed.disable.claude).toEqual(["rea", "arc"]);
    expect(narrowed.disable.codex).toEqual(["rea", "a.b", "arc-hub"]);
    expect(narrowed.disable.opencode).toEqual(["arc"]);
    expect(codexExternalMcpArgs(narrowed)).not.toContain("mcp_servers.arc-hub={enabled=false}");
    expect(
      codexExternalMcpConfig(narrowed, { mcp_servers: { "arc-hub": { url: hub.url } } }),
    ).toEqual({ "mcp_servers.arc-hub.enabled": false });
  });

  it("an empty allowlist removes every hub server and Claude then loads only the hub config", () => {
    const narrowed = narrowExternalMcp(external, []);
    expect(narrowed.servers).toEqual([]);
    const args = withExternalMcpArgs("claude", ["--model", "x"], narrowed);
    expect(args).toContain("--strict-mcp-config");
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]!).mcpServers).toEqual({});
  });

  it("refuses to launch without readable hub metadata", () => {
    expect(() => narrowPublishedMcp(undefined, ["arc"])).toThrow(/cannot be restricted/);
    expect(() => narrowPublishedMcp({ externalMcp: { nope: 1 } }, ["arc"])).toThrow(
      /cannot be restricted/,
    );
    const published = narrowPublishedMcp({ externalMcp: external }, ["arc"]);
    expect(parseExternalMcp(published.externalMcp)?.servers.map((s) => s.name)).toEqual(["arc"]);
  });
});

describe("Codex bycoda-only MCP config for delegated children", () => {
  it("disables every configured server except bycoda's own, bare names only", () => {
    const config = {
      mcp_servers: {
        blender: { command: "uvx" },
        mem0: { url: "https://mem0.example/mcp" },
        "bycoda-conversation": { command: "node" },
        "bycoda-social": { url: "http://127.0.0.1/mcp/social" },
        "a.b": { command: "x" },
      },
    };
    expect(codexBycodaOnlyMcpConfig(config)).toEqual({
      "mcp_servers.blender.enabled": false,
      "mcp_servers.mem0.enabled": false,
      "mcp_servers.bycoda-social.enabled": false,
    });
    expect(codexBycodaOnlyMcpConfig({})).toEqual({});
  });

  it("keeps the Hub servers wired for the child enabled", () => {
    const config = {
      mcp_servers: {
        blender: { command: "uvx" },
        "arc-hub": { url: hub.url },
        uiarc: { url: passthrough.url },
      },
    };
    const settings = { [MCP_SCOPE_KEY]: MCP_SCOPE_BYCODA };
    expect(codexThreadMcpConfig(external, config, settings)).toEqual({
      "mcp_servers.blender.enabled": false,
      "mcp_servers.uiarc.enabled": false,
    });
  });

  it("pre-approves bycoda-conversation for Codex advisors running in Plan mode without widening subagents or owners", () => {
    const config = {
      mcp_servers: {
        blender: { command: "uvx" },
        "bycoda-conversation": { url: "http://127.0.0.1/mcp/conversation" },
      },
    };
    const advisorSettings = {
      [MCP_SCOPE_KEY]: MCP_SCOPE_BYCODA,
      [DELEGATION_PARENT_KEY]: JSON.stringify({
        parentSessionId: "parent",
        runId: "run-1",
        kind: "advisor",
        model: "codex:gpt-5.4",
        startedAt: 1,
      }),
    };
    const subagentSettings = {
      [MCP_SCOPE_KEY]: MCP_SCOPE_BYCODA,
      [DELEGATION_PARENT_KEY]: JSON.stringify({
        parentSessionId: "parent",
        runId: "run-2",
        kind: "subagent",
        model: "codex:gpt-5.4",
        startedAt: 1,
      }),
    };
    expect(codexThreadMcpConfig(undefined, config, advisorSettings)).toEqual({
      "mcp_servers.blender.enabled": false,
      "mcp_servers.bycoda-conversation.default_tools_approval_mode": "approve",
    });
    expect(codexThreadMcpConfig(undefined, config, subagentSettings)).toEqual({
      "mcp_servers.blender.enabled": false,
    });
    expect(codexThreadMcpConfig(undefined, config, {})).toEqual({});
  });

  it("adds --strict-mcp-config for Claude even when a user-scope fallback publication has no external servers", () => {
    const emptyFallback = parseExternalMcp({
      generation: 1,
      servers: [],
      disable: { claude: [], codex: [], opencode: [] },
    });
    expect(emptyFallback).toBeDefined();
    const args = withExternalMcpArgs("claude", claudeArgs, emptyFallback!);
    expect(args).toContain("--strict-mcp-config");
    expect(args.indexOf("--strict-mcp-config")).toBeLessThan(args.indexOf("--mcp-config"));
  });

  it("explicitly suppresses global bykit MCP in OpenCode and Codex when Bycoda does not wire it", () => {
    const ocV1 = JSON.parse(
      opencodeLaunchEnv(undefined, undefined, 1, undefined, true)!.OPENCODE_CONFIG_CONTENT,
    );
    expect(ocV1.mcp.bykit).toEqual({
      type: "local",
      command: ["bycoda-hub-hosted"],
      enabled: false,
    });
    const ocV2 = JSON.parse(
      opencodeLaunchEnv(undefined, undefined, 2, undefined, true)!.OPENCODE_CONFIG_CONTENT,
    );
    expect(ocV2.mcp.servers.bykit).toEqual({
      type: "local",
      command: ["bycoda-hub-hosted"],
      disabled: true,
    });

    expect(
      codexThreadMcpConfig(
        undefined,
        { mcp_servers: { bykit: { command: "bykit", args: ["mcp"] } } },
        {},
        true,
      ),
    ).toEqual({ "mcp_servers.bykit.enabled": false });
    expect(codexThreadMcpConfig(undefined, { mcp_servers: {} }, {}, true)).toEqual({});
  });
});
