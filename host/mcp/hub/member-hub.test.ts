import { describe, expect, it, vi } from "vitest";
import {
  CREW_TOOLS_KEY,
  DELEGATION_PARENT_KEY,
} from "../../../src/shared/model/host-contracts/delegation";
import { mcpDelegation } from "./approval-policy";
import { memberMcpHub, openCodeWiredTool, wiredHubTool, wiredMcpServers } from "./member-hub";

const hubServer = {
  name: "arc",
  codexName: "arc",
  url: "http://127.0.0.1:4555/mcp/ext/arc",
  kind: "stdio",
  sources: [],
};
const published = {
  externalMcp: {
    servers: [hubServer, { ...hubServer, name: "docs", codexName: "docs" }],
    disable: { claude: [], codex: [] },
  },
};
const hub = { externalMcp: vi.fn(async () => published) };
const crew = (servers: string[]) => ({
  [CREW_TOOLS_KEY]: JSON.stringify({ preset: "custom", mcpServers: servers }),
});
const child = (parentSessionId: string) => ({
  [DELEGATION_PARENT_KEY]: JSON.stringify({
    parentSessionId,
    runId: "run",
    kind: "subagent",
    model: "m",
    startedAt: 1,
  }),
});
const names = (out: { externalMcp: unknown } | undefined) =>
  (out!.externalMcp as { servers: { name: string }[] }).servers.map((server) => server.name);
/** A Host with no delegation store record: the settings marker alone tells a child. */
const marker = async (_sessionId: string, settings?: Readonly<Record<string, string>>) =>
  mcpDelegation(settings);

it("records only configured MCP URLs on this process relay, with the keys the provider shows", () => {
  const relay = "http://127.0.0.1:4555";
  const config = JSON.stringify({
    mcpServers: {
      docs: { url: `${relay}/mcp/ext/docs` },
      foreign: { url: "http://127.0.0.1:1000/mcp/ext/other" },
    },
  });
  const inline = JSON.stringify({
    mcp: { servers: { issues: { url: `${relay}/mcp/ext/issues` } } },
  });
  expect(
    wiredMcpServers(
      [
        "--mcp-config",
        config,
        "--append-system-prompt",
        `Reference ${relay}/mcp/ext/prose`,
        "-c",
        `mcp_servers.record-hub.url="${relay}/mcp/ext/record.v2"`,
      ],
      inline,
      relay,
    ),
  ).toEqual({
    names: ["docs", "record.v2", "issues"],
    keys: ["docs", "record-hub", "issues"],
    otherKeys: ["foreign"],
  });
});

describe("wiredHubTool", () => {
  const keys = { hub: new Set(["docs", "linear.app"]), other: new Set(["docs__x", "mine"]) };

  it("matches the server keys this launch wired, never the name shape alone", () => {
    expect(wiredHubTool(keys, { toolName: "mcp__docs__search" })).toBe(true);
    expect(wiredHubTool(keys, { toolName: "mcp__linear_app__list" })).toBe(true);
    expect(wiredHubTool(keys, { toolName: "linear.app:list" })).toBe(true);
    expect(wiredHubTool(keys, { toolName: "mcp__mine__docs" })).toBe(false);
    expect(wiredHubTool(keys, { toolName: "mcp__other__search" })).toBe(false);
    expect(wiredHubTool(keys, { toolName: "mcp__docs__" })).toBe(false);
    expect(wiredHubTool(keys, { toolName: "Bash" })).toBe(false);
  });

  it("gives a tool to the longest key, and a tie to the provider's own server", () => {
    expect(wiredHubTool(keys, { toolName: "mcp__docs__x__run" })).toBe(false);
    const tie = { hub: new Set(["a.b"]), other: new Set(["a_b"]) };
    expect(wiredHubTool(tie, { toolName: "mcp__a_b__run" })).toBe(false);
  });

  it("matches an elicitation server by its exact key", () => {
    expect(wiredHubTool(keys, { server: "docs" })).toBe(true);
    expect(wiredHubTool(keys, { server: "mine" })).toBe(false);
    expect(wiredHubTool(keys, { server: "Docs" })).toBe(false);
  });
});

describe("openCodeWiredTool", () => {
  const keys = {
    hub: new Set(["github", "my_server", "linear.app"]),
    other: new Set(["bycoda-hub-hosted-stub"]),
  };

  it("matches OpenCode's `<key>_<tool>` names against the keys this launch wired", () => {
    expect(openCodeWiredTool(keys, "github_create_issue")).toBe(true);
    expect(openCodeWiredTool(keys, "my_server_search")).toBe(true);
    expect(openCodeWiredTool(keys, "linear_app_list")).toBe(true);
    expect(openCodeWiredTool(keys, "github_")).toBe(false);
    expect(openCodeWiredTool(keys, "gitlab_create_issue")).toBe(false);
    expect(openCodeWiredTool(keys, "my_search")).toBe(false);
    expect(openCodeWiredTool(keys, "external_directory")).toBe(false);
    expect(openCodeWiredTool(keys, undefined)).toBe(false);
  });

  it("keeps the prompt when another key the provider loads also prefixes the name", () => {
    // The owner's own `github_enterprise` server shows `github_enterprise_delete_repo` too.
    expect(openCodeWiredTool(keys, "github_enterprise_delete_repo", ["github_enterprise"])).toBe(
      false,
    );
    const overlap = { hub: new Set(["docs_admin"]), other: new Set(["docs"]) };
    expect(openCodeWiredTool(overlap, "docs_admin_reset")).toBe(false);
    // Sanitized keys collide: `a.b` and `a_b` both show `a_b_`.
    expect(openCodeWiredTool({ hub: new Set(["a.b"]), other: new Set(["a_b"]) }, "a_b_run")).toBe(
      false,
    );
    // Two wired keys may overlap: either way the Host gates the call.
    expect(openCodeWiredTool({ hub: new Set(["a", "a_b"]), other: new Set() }, "a_b_run")).toBe(
      true,
    );
  });
});

describe("memberMcpHub", () => {
  it("passes the hub through for sessions without an allowlist", async () => {
    const wrapped = memberMcpHub(hub, async () => undefined, marker);
    expect(await wrapped.externalMcp("http://x/mcp/conversation", "p", "s1")).toBe(published);
    expect(await wrapped.externalMcp("http://x/mcp/conversation", "p")).toBe(published);
  });

  it("narrows to the member's allowlist and looks the session up without its suffix", async () => {
    const settings = vi.fn(async () => crew(["docs"]));
    const out = await memberMcpHub(hub, settings, marker).externalMcp("u", "p", "s1#2");
    expect(settings).toHaveBeenCalledWith("s1");
    expect(names(out)).toEqual(["docs"]);
    expect((out!.externalMcp as { disable: { codex: string[] } }).disable.codex).toEqual(["arc"]);
  });

  it("gives a delegated child only its running parent's wired servers, within its crew list", async () => {
    const wiredOf = vi.fn((id: string) => (id === "parent" ? ["arc", "docs"] : undefined));
    const plain = memberMcpHub(hub, async () => child("parent"), marker);
    expect(names(await plain.externalMcp("u", "p", "kid", wiredOf))).toEqual(["arc", "docs"]);
    expect(wiredOf).toHaveBeenCalledWith("parent");
    const member = memberMcpHub(
      hub,
      async () => ({ ...child("parent"), ...crew(["docs"]) }),
      marker,
    );
    expect(names(await member.externalMcp("u", "p", "kid", wiredOf))).toEqual(["docs"]);
    const orphan = memberMcpHub(hub, async () => child("gone"), marker);
    expect(names(await orphan.externalMcp("u", "p", "kid", wiredOf))).toEqual([]);
  });

  it("narrows a child the delegation store links even when its settings lack the marker", async () => {
    const wiredOf = (id: string) => (id === "parent" ? ["arc"] : undefined);
    const delegation = vi.fn(async () => ({
      kind: "subagent" as const,
      parentSessionId: "parent",
      readOnly: false,
    }));
    const linked = memberMcpHub(hub, async () => crew(["arc", "docs"]), delegation);
    expect(names(await linked.externalMcp("u", "p", "kid#1", wiredOf))).toEqual(["arc"]);
    expect(delegation).toHaveBeenCalledWith("kid", crew(["arc", "docs"]));
  });

  it("starts a child without Hub servers when metadata is missing, but refuses a crew member", async () => {
    const empty = { externalMcp: vi.fn(async () => undefined) };
    expect(
      await memberMcpHub(empty, async () => child("parent"), marker).externalMcp(
        "u",
        "p",
        "kid",
        () => ["docs"],
      ),
    ).toBeUndefined();
    await expect(
      memberMcpHub(empty, async () => crew(["docs"]), marker).externalMcp("u", "p", "s"),
    ).rejects.toThrow(/cannot be restricted/);
  });
});
