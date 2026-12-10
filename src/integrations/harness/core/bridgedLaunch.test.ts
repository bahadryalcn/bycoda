import { expect, it, vi } from "vitest";

vi.mock("./socialBridge", () => ({
  socialBridge: vi.fn(async () => null),
  socialSpawnArgs: vi.fn((_provider: unknown, args: string[]) => [...args, "--social"]),
}));
vi.mock("./runtimeLogsBridge", () => ({
  runtimeLogsBridge: vi.fn(async () => null),
  runtimeLogsSpawnArgs: vi.fn((_provider: unknown, args: string[]) => [...args, "--logs"]),
}));
vi.mock("./conversationToolsBridge", () => ({
  conversationToolsBridge: vi.fn(async () => ({ externalMcp: { servers: [] } })),
  conversationToolsSpawnArgs: vi.fn((_provider: unknown, args: string[]) => [...args, "--conv"]),
  hasClaudeMcpServer: vi.fn(() => false),
}));
vi.mock("./externalMcpLaunch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./externalMcpLaunch")>();
  return {
    ...actual,
    opencodeLaunchEnv: vi.fn(() => ({ OPENCODE_CONFIG_CONTENT: "{}" })),
  };
});

import { bridgedLaunch } from "./bridgedLaunch";
import { socialSpawnArgs } from "./socialBridge";
import { runtimeLogsSpawnArgs } from "./runtimeLogsBridge";
import { conversationToolsBridge, conversationToolsSpawnArgs } from "./conversationToolsBridge";
import { opencodeLaunchEnv } from "./externalMcpLaunch";

it("routes Claude and Codex through the bridge launch arguments without an environment", async () => {
  for (const provider of ["claude", "codex"] as const) {
    const launch = await bridgedLaunch(provider, "session", ["acp"]);
    expect(launch).toEqual({ launchArgs: ["acp", "--social", "--logs", "--conv"] });
  }
});

it("gives OpenCode an inline config environment and untouched arguments", async () => {
  const launch = await bridgedLaunch("opencode", "session", ["acp"]);
  expect(launch).toEqual({
    launchArgs: ["acp"],
    launchEnv: { OPENCODE_CONFIG_CONTENT: "{}" },
  });
  expect(vi.mocked(opencodeLaunchEnv)).toHaveBeenCalledWith(
    { servers: [] },
    undefined,
    2,
    undefined,
    true,
  );
});

it("leaves other providers alone", async () => {
  vi.mocked(conversationToolsBridge).mockClear();
  expect(await bridgedLaunch("grok", "session", ["--acp"])).toEqual({ launchArgs: ["--acp"] });
  expect(await bridgedLaunch(undefined, "session", [])).toEqual({ launchArgs: [] });
  expect(conversationToolsBridge).not.toHaveBeenCalled();
});

it("combines Host-owned groups and allows only the core beside existing permission rules", async () => {
  const conversation = vi.mocked(conversationToolsBridge);
  conversation.mockResolvedValueOnce({
    command: "node",
    args: [],
    hubGroups: ["social", "runtime-logs"],
  });
  const launch = await bridgedLaunch("claude", "session", ["--verbose", "--allowedTools", "Read"]);
  expect(launch.launchArgs.filter((arg) => arg === "--allowedTools")).toHaveLength(1);
  expect(launch.launchArgs).toEqual(
    expect.arrayContaining(["Read", "mcp__bycoda-conversation__conversation_tools_search"]),
  );
  expect(launch.launchArgs).not.toContain("mcp__bycoda-conversation__conversation_tools_call");
  expect(launch.launchArgs).not.toContain("mcp__bycoda-conversation__conversation_tools_describe");
  expect(launch.launchArgs.some((arg) => arg.startsWith("mcp__bycoda-social__"))).toBe(false);
});

it("passes the isolated OpenCode compaction override alongside bridge metadata", async () => {
  await bridgedLaunch("opencode", "session", ["serve"], "off");
  expect(opencodeLaunchEnv).toHaveBeenLastCalledWith({ servers: [] }, "off", 1, undefined, true);
});

it("starts a delegated Claude child with strict MCP and only the conversation bridge", async () => {
  const { socialBridge } = await import("./socialBridge");
  const { runtimeLogsBridge } = await import("./runtimeLogsBridge");
  vi.mocked(socialBridge).mockClear();
  vi.mocked(runtimeLogsBridge).mockClear();
  vi.mocked(conversationToolsBridge).mockClear();
  const launch = await bridgedLaunch("claude", "child", ["--verbose"], undefined, true);
  expect(launch.launchArgs[0]).toBe("--strict-mcp-config");
  expect(launch.launchArgs.filter((arg) => arg === "--strict-mcp-config")).toHaveLength(1);
  expect(launch.launchArgs).toContain("--conv");
  // The mocked launchers append their flag unconditionally; what matters is the bridge they get.
  expect(vi.mocked(socialSpawnArgs).mock.calls.at(-1)?.[2]).toBeNull();
  expect(vi.mocked(runtimeLogsSpawnArgs).mock.calls.at(-1)?.[2]).toBeNull();
  expect(socialBridge).not.toHaveBeenCalled();
  expect(runtimeLogsBridge).not.toHaveBeenCalled();
  // The Host already narrowed the child's Hub servers to its parent's wired ones.
  expect(vi.mocked(conversationToolsSpawnArgs).mock.calls.at(-1)?.[2]).toEqual({
    externalMcp: { servers: [] },
  });
});

it("leaves Codex launch args free of strict flags for a delegated child", async () => {
  const launch = await bridgedLaunch("codex", "child", ["app-server"], undefined, true);
  expect(launch.launchArgs).not.toContain("--strict-mcp-config");
  expect(vi.mocked(socialSpawnArgs).mock.calls.at(-1)?.[2]).toBeNull();
});

it("auto-allows all 8 read-only bykit MCP tools for interactive Claude sessions and omits them for children", async () => {
  const conversation = vi.mocked(conversationToolsBridge);
  const bykitMcp = { command: "/opt/bycoda/bin/bykit", args: ["mcp"] };
  conversation.mockResolvedValueOnce({
    command: "node",
    args: [],
    bykitMcp,
  });
  const owner = await bridgedLaunch("claude", "session", ["--verbose", "--allowedTools", "Read"]);
  expect(owner.launchArgs.filter((arg) => arg === "--allowedTools")).toHaveLength(1);
  expect(owner.launchArgs).toEqual(
    expect.arrayContaining([
      "Read",
      "mcp__bycoda-conversation__conversation_tools_search",
      "mcp__bykit__bykit_batch",
      "mcp__bykit__bykit_find",
      "mcp__bykit__bykit_read",
      "mcp__bykit__bykit_symbol",
      "mcp__bykit__bykit_json",
      "mcp__bykit__bykit_sql",
      "mcp__bykit__bykit_diff",
      "mcp__bykit__bykit_log",
    ]),
  );

  // Delegated children (bycodaMcpOnly) strip bykitMcp and never auto-allow bykit tools.
  conversation.mockResolvedValueOnce({
    command: "node",
    args: [],
    bykitMcp,
  });
  const child = await bridgedLaunch("claude", "child", ["--verbose"], undefined, true);
  expect(child.launchArgs).not.toContain("mcp__bykit__bykit_batch");
  expect(vi.mocked(conversationToolsSpawnArgs).mock.calls.at(-1)?.[2]).toMatchObject({
    bykitMcp: undefined,
  });

  // OpenCode passes bykitMcp through to opencodeLaunchEnv for interactive sessions, not children.
  conversation.mockResolvedValueOnce({
    command: "node",
    args: [],
    externalMcp: { servers: [], disable: { claude: [], codex: [] } },
    bykitMcp,
  });
  await bridgedLaunch("opencode", "session", ["acp"]);
  expect(opencodeLaunchEnv).toHaveBeenLastCalledWith(
    { servers: [], disable: { claude: [], codex: [] } },
    undefined,
    2,
    bykitMcp,
    false,
  );
  conversation.mockResolvedValueOnce({
    command: "node",
    args: [],
    bykitMcp,
  });
  await bridgedLaunch("opencode", "child", ["acp"], undefined, true);
  expect(opencodeLaunchEnv).toHaveBeenLastCalledWith(undefined, undefined, 2, undefined, true);
});
