import { beforeEach, expect, it, vi } from "vitest";

const bridges = vi.hoisted(() => ({ social: vi.fn(), logs: vi.fn(), conversation: vi.fn() }));
vi.mock("./socialBridge", () => ({
  socialBridge: bridges.social,
}));
vi.mock("./runtimeLogsBridge", () => ({
  runtimeLogsBridge: bridges.logs,
}));
vi.mock("./conversationToolsBridge", () => ({
  conversationToolsBridge: bridges.conversation,
}));
import {
  forgetRuntimeHint,
  harnessRuntimeHints,
  markRuntimeHintDelivered,
  pendingRuntimeHint,
  resetCompactedRuntimeHint,
  turnCarriesRuntimeHint,
  withRuntimeHint,
} from "./runtimeGuidance";
import { bycodaToolGuidance } from "../../../shared/model/bycoda-tool-guidance";

beforeEach(() => {
  for (const bridge of Object.values(bridges)) bridge.mockReset().mockResolvedValue(null);
});

it("advertises only available bridges and states the CLI fallback once", async () => {
  expect(await harnessRuntimeHints("session")).toBe("");
  const host = { command: "C:\\Program Files\\nodejs\\node.exe", args: ["G:\\owner's\\host.mjs"] };
  bridges.logs.mockResolvedValue(host);
  forgetRuntimeHint("session");
  const logsOnly = await harnessRuntimeHints("session");
  expect(logsOnly).toContain("Groups: runtime-logs.");
  expect(logsOnly).not.toContain("skills");
  expect(logsOnly).not.toContain("bycoda-skill-router");
  bridges.conversation.mockResolvedValue(host);
  const hint = await harnessRuntimeHints("session");
  expect(hint).toMatch(
    /^Edits, git, tests\/builds need no bycoda tools\. conversation_tools_call \{id,input\} without search: conversation:devServers\.start \{command,expectedPort\?\} for dev servers\/watchers, not background shell \(killed on timeout\);/,
  );
  expect(hint).toContain("conversation_tools_search, then call.");
  expect(hint).not.toContain("bycoda-skill-router");
  expect(hint).not.toContain("ask whether the owner wants");
  expect(hint).toContain("Groups: conversation, runtime-logs.");
  expect(
    hint.split("& 'C:\\Program Files\\nodejs\\node.exe' 'G:\\owner''s\\host.mjs'"),
  ).toHaveLength(2);
  for (const bridge of Object.values(bridges)) expect(bridge).toHaveBeenLastCalledWith("session");
});

it("delivers the hint once per provider thread until it changes, compacts or rewinds", () => {
  const claude = { harness: "claude" as const };
  const codex = { harness: "codex" as const };
  expect(pendingRuntimeHint("s1", claude, "hint")).toBe("hint");
  markRuntimeHintDelivered("s1", claude, "hint");
  expect(pendingRuntimeHint("s1", claude, "hint")).toBe("");
  expect(pendingRuntimeHint("s1#2", claude, "hint")).toBe("hint");
  expect(pendingRuntimeHint("s1", claude, "updated hint")).toBe("updated hint");
  expect(pendingRuntimeHint("s1", { ...claude, providerAccountId: "work" }, "hint")).toBe("hint");
  // Handoff claude -> codex -> claude starts a new claude thread.
  markRuntimeHintDelivered("s1", codex, "hint");
  expect(pendingRuntimeHint("s1", codex, "hint")).toBe("");
  expect(pendingRuntimeHint("s1", claude, "hint")).toBe("hint");
  forgetRuntimeHint("s1");
  expect(pendingRuntimeHint("s1", codex, "hint")).toBe("hint");
  expect(pendingRuntimeHint("s1", codex, "")).toBe("");
});

it("refreshes delivered workflows when offered transports change without claiming domain readiness", async () => {
  const host = { command: "node", args: ["host.mjs"] };
  const thread = { harness: "codex" as const };
  bridges.conversation.mockResolvedValue(host);
  const first = await harnessRuntimeHints("workflow-freshness");
  expect(first).toContain("conversation_tools_search");
  expect(first).toContain("Groups: conversation.");
  markRuntimeHintDelivered("workflow-freshness", thread, first);
  expect(pendingRuntimeHint("workflow-freshness", thread, first)).toBe("");
  bridges.social.mockResolvedValue(host);
  const next = await harnessRuntimeHints("workflow-freshness");
  expect(next).toContain("Groups: conversation, social.");
  expect(pendingRuntimeHint("workflow-freshness", thread, next)).toBe(next);
  expect(next).toContain("conversation_tools_search");
  expect(next).toContain("conversation:devices.open");
  expect(next).toContain("conversation:browser.preview");
  expect(next).toContain("conversation:headless.page");
  expect(next).not.toMatch(/Computer Use|desktop\./i);
  expect(next).toMatch(/conversation:visuals\.preview.*conversation:visuals\.render/);
  expect(next).toContain("data-project-ui");
  expect(next).toContain("architecture");
  expect(next).not.toContain("policy.get");
  forgetRuntimeHint("workflow-freshness");
});

it("keeps leading native commands first across harnesses and wraps prompt hints in XML boundaries", () => {
  expect(withRuntimeHint("claude", "/compact", "hint")).toBe("/compact");
  expect(withRuntimeHint("omp", "  /skill:x do it", "hint")).toBe("  /skill:x do it");
  expect(withRuntimeHint("hermes", "/compact", "hint")).toBe("/compact");
  expect(withRuntimeHint("antigravity", "/plan", "hint")).toBe("/plan");
  expect(withRuntimeHint("claude", "fix /tmp path", "hint")).toBe(
    "<bycoda_instructions>\nhint\n</bycoda_instructions>\n\n<user_request>\nfix /tmp path\n</user_request>",
  );
  expect(withRuntimeHint("claude", "hello", "")).toBe("hello");
  expect(turnCarriesRuntimeHint("claude", "/compact", "/compact", "hint")).toBe(false);
  expect(turnCarriesRuntimeHint("codex", "/goal status", "/goal status", "hint")).toBe(false);
  expect(turnCarriesRuntimeHint("codex", "inspect", "inspect", "hint")).toBe(true);
});

it("quotes POSIX CLI paths for the shell", async () => {
  const { mcpCliCommand } = await import("./mcpTransport");
  expect(mcpCliCommand({ command: "/usr/bin/node", args: ["/path/owner's host.mjs"] })).toBe(
    "'/usr/bin/node' '/path/owner'\\''s host.mjs'",
  );
});

it("quotes a Windows CLI path for Git Bash when the provider runs a POSIX shell", async () => {
  const { mcpCliCommand } = await import("./mcpTransport");
  const bridge = { command: "C:\\Program Files\\node.exe", args: ["C:\\b\\host.js"] };
  expect(mcpCliCommand(bridge)).toBe("& 'C:\\Program Files\\node.exe' 'C:\\b\\host.js'");
  expect(mcpCliCommand(bridge, true)).toBe("'C:\\Program Files\\node.exe' 'C:\\b\\host.js'");
});

const delegationSettings = {
  crossAdvisor: JSON.stringify({ harness: "codex", model: "codex:gpt-6.1-sol" }),
};

it("adds delegation guidance only when the conversation bridge is available", async () => {
  forgetRuntimeHint("delegation-no-bridge");
  expect(await harnessRuntimeHints("delegation-no-bridge", delegationSettings)).toBe("");

  forgetRuntimeHint("delegation-with-bridge");
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  const hint = await harnessRuntimeHints("delegation-with-bridge", delegationSettings);
  expect(hint).toContain("conversation:agents.consult");
});

it("keeps delegation guidance out of ordinary sessions", async () => {
  forgetRuntimeHint("delegation-off");
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  const hint = await harnessRuntimeHints("delegation-off", {});
  expect(hint).not.toContain("Cross-provider delegation");
  expect(hint).not.toContain("agents.options");
});

it("refreshes after a bridge becomes available", async () => {
  forgetRuntimeHint("delegation-cache");
  // No bridge: an empty answer is cached for this session.
  expect(await harnessRuntimeHints("delegation-cache")).toBe("");
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  // The owner turns delegation on: the cached empty answer must not win.
  const hint = await harnessRuntimeHints("delegation-cache", delegationSettings);
  expect(hint).toContain("conversation:agents.consult");
});

it("avoids repeated bridge lookups after a miss and retries after thirty seconds", async () => {
  vi.useFakeTimers();
  try {
    forgetRuntimeHint("negative-cache");
    expect(await harnessRuntimeHints("negative-cache")).toBe("");
    expect(await harnessRuntimeHints("negative-cache")).toBe("");
    expect(bridges.conversation).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 30_001);
    await harnessRuntimeHints("negative-cache");
    expect(bridges.conversation).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("re-delivers the hint when the delegation settings change", () => {
  const thread = { harness: "claude" as const };
  const before = "bycoda tools for this session:\nAdvisor:.";
  const after = "bycoda tools for this session:\nSubagent models: Codex gpt-a.";
  markRuntimeHintDelivered("delegation-redeliver", thread, before);
  expect(pendingRuntimeHint("delegation-redeliver", thread, before)).toBe("");
  expect(pendingRuntimeHint("delegation-redeliver", thread, after)).toBe(after);
  forgetRuntimeHint("delegation-redeliver");
});

it("gives a delegated child its scoped message channel and delegation limits", async () => {
  const host = { command: "node", args: ["host.mjs"] };
  bridges.conversation.mockResolvedValue(host);
  bridges.social.mockResolvedValue(host);
  bridges.logs.mockResolvedValue(host);
  const crossModels = {
    crossSubagents: JSON.stringify([{ harness: "codex", model: "codex:gpt-6.1-sol" }]),
  };
  forgetRuntimeHint("child-hint");
  const child = await harnessRuntimeHints("child-hint", { delegationParent: "{}", ...crossModels });
  forgetRuntimeHint("parent-hint");
  const parent = await harnessRuntimeHints("parent-hint", { ...crossModels });
  expect(parent).toContain("conversation_tools_search");
  expect(parent).toContain("Groups: conversation, social, runtime-logs.");
  expect(parent).toContain("agents.options");
  for (const parentOnly of [
    "skills",
    "images.status",
    "social",
    "runtime-logs",
    "bycoda-runtime-logs",
    "visuals.",
    "desktop.",
    "Cross-provider delegation",
    "Ordinary coding",
  ])
    expect(child).not.toContain(parentOnly);
  expect(child).toContain("conversation:devices.open");
  expect(child).toContain("conversation:browser.preview");
  expect(child).toContain("conversation:headless.page");
  expect(child).toContain("conversation:agents.send");
  // A subagent holding the owner's selection may split its own task one level down.
  expect(child).toContain("agents.options");
  forgetRuntimeHint("grandchild-hint");
  const grandchild = await harnessRuntimeHints("grandchild-hint", {
    delegationParent: "{}",
    crossSubagents: "[]",
  });
  expect(grandchild).toContain("conversation:agents.send");
  expect(grandchild).not.toContain("agents.options");
  // Only the conversation bridge is looked up for a child.
  expect(bridges.social).not.toHaveBeenCalledWith("child-hint");
  expect(bridges.logs).not.toHaveBeenCalledWith("child-hint");
});

it("keeps the delegated child hint within its size budget", async () => {
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  forgetRuntimeHint("child-budget");
  const child = await harnessRuntimeHints("child-budget", { delegationParent: "{}" });
  expect(child.length).toBeGreaterThan(0);
  expect(child.length).toBeLessThanOrEqual(1050);
  expect(child).not.toContain("agents.options");
  forgetRuntimeHint("child-budget-nested");
  const nested = await harnessRuntimeHints("child-budget-nested", {
    delegationParent: "{}",
    crossSubagents: "auto",
  });
  expect(nested).toContain("agents.options");
  expect(nested.length).toBeLessThanOrEqual(1150);
  // An advisor writes only to its parent and never delegates.
  forgetRuntimeHint("child-budget-advisor");
  const advisor = await harnessRuntimeHints("child-budget-advisor", {
    delegationParent: JSON.stringify({
      parentSessionId: "p",
      runId: "r",
      kind: "advisor",
      model: "codex:astra",
      startedAt: 1,
    }),
    crossSubagents: "auto",
  });
  expect(advisor).toContain("agents.send (runId parent)");
  expect(advisor).not.toContain("sibling");
  expect(advisor).not.toContain("agents.options");
  expect(advisor.length).toBeLessThanOrEqual(386);
  expect(child).toContain("siblings");
  expect(child).not.toContain("conversation_mcp_servers_list");
  forgetRuntimeHint("child-nobridge");
  bridges.conversation.mockResolvedValue(null);
  expect(await harnessRuntimeHints("child-nobridge", { delegationParent: "{}" })).toBe("");
});

it("keeps platform tools and connections behind discovery", async () => {
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  const capabilities = vi.fn(async () => ({
    desktop: true,
    headless: true,
    externalMcpNames: ["Docs", "issues"],
  }));
  const hint = await harnessRuntimeHints(
    "capabilities",
    undefined,
    { harness: "codex" },
    true,
    capabilities,
  );
  expect(hint).toBe(bycodaToolGuidance({ conversation: true }));
  expect(hint).not.toContain("desktop");
  expect(hint).not.toContain("If MCP is absent");
  expect(hint).not.toContain("conversation_browser_status");
  const child = await harnessRuntimeHints(
    "child-capabilities",
    { delegationParent: "{}" },
    undefined,
    true,
    capabilities,
  );
  expect(capabilities).not.toHaveBeenCalled();
  expect(child).not.toContain("Docs");
  expect(child).not.toContain("conversation_desktop_status");
});

it("reissues a prefixed hint after confirmed compaction", () => {
  const thread = { harness: "acp" as const };
  markRuntimeHintDelivered("compacted", thread, "hint");
  resetCompactedRuntimeHint("compacted", {
    type: "status",
    key: "compaction",
    running: false,
    text: "",
  });
  expect(pendingRuntimeHint("compacted", thread, "hint")).toBe("");
  resetCompactedRuntimeHint("compacted", { type: "context.compacted" });
  expect(pendingRuntimeHint("compacted", thread, "hint")).toBe("hint");
});

it("uses the same discovery pointer for long connection names", async () => {
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  const hint = await harnessRuntimeHints("long-names", undefined, undefined, true, async () => ({
    externalMcpNames: ["a".repeat(100), "b"],
  }));
  expect(hint).toContain("conversation_tools_search");
  expect(hint).not.toContain("a".repeat(100));
});

it("omits selected capabilities when the session cannot call them", async () => {
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  const hint = await harnessRuntimeHints(
    "restricted",
    { ...delegationSettings, crossSubagents: "auto" },
    undefined,
    true,
    async () => ({ images: false, subagents: false, advisor: false }),
  );
  expect(hint).toContain("conversation_tools_search");
  expect(hint).not.toMatch(/conversation_images|conversation_agents/);
});

it("gives Claude exact ToolSearch MCP names for owner, child and advisor roles", async () => {
  bridges.conversation.mockResolvedValue({ command: "node", args: ["host.mjs"] });
  forgetRuntimeHint("claude-owner");
  const owner = await harnessRuntimeHints("claude-owner", undefined, { harness: "claude" });
  expect(owner).toContain("mcp__bycoda-conversation__conversation_tools_search");
  expect(owner).toContain("mcp__bycoda-conversation__conversation_tools_call");
  expect(owner).toContain("mcp__bycoda-conversation__bywire");
  expect(owner).toContain("ToolSearch");

  forgetRuntimeHint("claude-child");
  const child = await harnessRuntimeHints(
    "claude-child",
    { delegationParent: "{}" },
    { harness: "claude" },
  );
  expect(child).toContain("mcp__bycoda-conversation__conversation_tools_search");
  expect(child).toContain("bywire");
  expect(child).toContain("ToolSearch");

  forgetRuntimeHint("claude-advisor");
  const advisor = await harnessRuntimeHints(
    "claude-advisor",
    {
      delegationParent: JSON.stringify({
        parentSessionId: "p",
        runId: "r",
        kind: "advisor",
        model: "claude:sonnet",
        startedAt: 1,
      }),
    },
    { harness: "claude" },
  );
  expect(advisor).toContain("mcp__bycoda-conversation__conversation_tools_search");
  expect(advisor).toContain("ToolSearch");
});
