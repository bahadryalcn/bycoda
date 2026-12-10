import { Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  mcpCatalog,
  managedMcpCatalog,
  externalMcpCatalog,
  managedDiscoveryResult,
  toolAuthorizationScope,
} from "../mcp/http/grant-scope";
import { MCP_GROUPS, type McpGrant } from "../mcp/mcp-tokens";
import { runSocialMcp } from "../social/social-tools";
import {
  describeManagedTools,
  HUB_CALL,
  hubCallArguments,
  hubCoreTools,
  pageHubConnections,
  searchHubTools,
  searchManagedTools,
} from "./tool-management";
import { DESKTOP_CONTROL_CONVERSATION_TOOLS } from "./conversation-desktop-control-tools";
import { validateConversationTool } from "./conversation-tools";

const grant: McpGrant = {
  id: "inventory-test",
  name: "read-only fixture",
  projectId: "p",
  createdAt: 1,
  expiresAt: 2,
  scopes: { conversation: ["read", "write"], social: ["read", "write"], "runtime-logs": ["read"] },
};

describe("managed discovery across real tool catalogs", () => {
  it("uses each built-in action's own retry contract", () => {
    const core = hubCoreTools();
    const searchLimit = (
      core.find((tool) => tool.name === "conversation_tools_search")?.inputSchema.properties as
        | Record<string, Record<string, unknown>>
        | undefined
    )?.limit;
    const describeMaxChars = (
      core.find((tool) => tool.name === "conversation_tools_describe")?.inputSchema.properties as
        | Record<string, Record<string, unknown>>
        | undefined
    )?.maxChars;
    expect(searchLimit).toMatchObject({ type: "integer", minimum: 1 });
    expect(searchLimit).not.toHaveProperty("maximum");
    expect(describeMaxChars).toMatchObject({ type: "integer", minimum: 256 });
    expect(describeMaxChars).not.toHaveProperty("maximum");
    const callTool = core.find((tool) => tool.name === HUB_CALL);
    const outerRequestId = (
      callTool?.inputSchema.properties as Record<string, { description?: string }>
    )?.requestId;
    expect(outerRequestId?.description).toMatch(/external:\*/);
    expect(outerRequestId?.description).toMatch(/inside input/i);
    expect(() =>
      hubCallArguments({
        id: "conversation:terminals.write",
        requestId: "same",
        input: { terminalId: "fixture", data: "fixture" },
      }),
    ).toThrow(/Move requestId inside input.*retry contract in input/);
    expect(() =>
      hubCallArguments({
        id: "conversation:agents.delegate",
        requestId: "same",
        input: { title: "Check", prompt: "Inspect" },
      }),
    ).toThrow(/Move requestId inside input/);
    const message = hubCallArguments({
      id: "conversation:agents.send",
      input: { requestId: "same", runId: "parent", message: "Question" },
    });
    expect(() => validateConversationTool("agents.send", message.input)).not.toThrow();
  });

  it("keeps visual previews out of passive read approval", () => {
    const preview = managedMcpCatalog().find((tool) => tool.id === "conversation:visuals.preview");
    expect(preview?.authorization.legacyScope).toBe("read");
    expect(preview?.effects).toContain("execution");
  });
  it.each([
    ["open page and read console", "conversation:headless.page"],
    ["create task", "conversation:tasks.create"],
    ["ask parent", "conversation:agents.send"],
    ["reply", "conversation:agents.reply"],
    ["continue subagent", "conversation:agents.reply"],
    ["stop subagent", "conversation:agents.cancel"],
    ["subagent status", "conversation:agents.wait"],
    ["start metro", "conversation:devServers.start"],
    ["watcher", "conversation:devServers.start"],
    ["android emulator", "conversation:devices.open"],
    ["start emulator", "conversation:devices.open"],
    ["ios simulator", "conversation:devices.open"],
    ["mobile screenshot", "conversation:devices.capture"],
    ["browser preview", "conversation:browser.preview"],
    ["open webpage", "conversation:browser.preview"],
    ["conversation:tasks.create", "conversation:tasks.create"],
  ])("ranks the real catalog for %s", (query, id) => {
    const results = searchManagedTools(managedMcpCatalog(), { query, limit: 5 });
    expect(results.tools.map((tool) => tool.id)).toContain(id);
    if (!query.includes("console") && query !== "open webpage")
      expect(results.tools[0]?.id).toBe(id);
    const hubResults = searchHubTools(managedMcpCatalog(), { query, limit: 5 });
    expect(hubResults.tools.map((tool) => tool.id)).toContain(id);
    if (!query.includes("console") && query !== "open webpage")
      expect(hubResults.tools[0]?.id).toBe(id);
  });

  it("returns every agents.* tool with full inputSchema on page 1 of searchHubTools", () => {
    const catalog = managedMcpCatalog();
    const byFamily = searchHubTools(catalog, { family: "agents" });
    expect(byFamily.nextCursor).toBeNull();
    expect(byFamily.tools.map((tool) => tool.action).sort()).toEqual([
      "agents.cancel",
      "agents.consult",
      "agents.delegate",
      "agents.list",
      "agents.options",
      "agents.reply",
      "agents.send",
      "agents.wait",
    ]);
    for (const tool of byFamily.tools) {
      expect(tool, tool.id).toHaveProperty("inputSchema");
    }
    const byQuery = searchHubTools(catalog, { query: "agents" });
    expect(byQuery.tools.map((tool) => tool.action)).toContain("agents.reply");
    expect(byQuery.tools.map((tool) => tool.action)).toContain("agents.wait");
    expect(byQuery.tools.map((tool) => tool.action)).toContain("agents.send");
  });

  it("prioritizes an exact unindexed connection name beyond the first page", () => {
    const entries = Array.from({ length: 12 }, (_, i) => ({
      id: `external:fixture-${i}`,
      name: `fixture-${i}`,
      indexed: false,
    }));
    const page = pageHubConnections(entries, undefined, "fixture-11");
    expect(page.unindexedConnections[0].id).toBe("external:fixture-11");
  });
  it("covers every declared operation and all 55 conversation families without inventing readiness", () => {
    const catalog = managedMcpCatalog();
    const rawCount = MCP_GROUPS.reduce((sum, group) => sum + mcpCatalog(group).length, 0);
    expect(catalog).toHaveLength(rawCount);
    expect(rawCount).toBeGreaterThanOrEqual(206);
    expect(catalog.filter((entry) => !entry.supported).map((entry) => entry.id)).toEqual([]);
    const conversation = catalog.filter((entry) => entry.group === "conversation");
    const families = new Set(conversation.map((entry) => entry.family));
    expect(families.size).toBe(55);
    for (const family of ["notebook", "workspace", "remote", "social", "images"])
      expect(families.has(family)).toBe(true);
    expect(families.has("desktop")).toBe(true);
    expect(
      conversation
        .filter((entry) => entry.family === "desktop")
        .map((entry) => entry.action)
        .sort(),
    ).toEqual(Object.keys(DESKTOP_CONTROL_CONVERSATION_TOOLS).sort());
    expect(catalog.every((entry) => entry.capability.state === "unknown")).toBe(true);
    const ids = new Set(catalog.map((entry) => entry.id));
    expect(
      catalog
        .flatMap((entry) => [...entry.readback, ...entry.cancellation])
        .every((id) => ids.has(id)),
    ).toBe(true);
    for (const entry of catalog) {
      if (entry.group === "external") throw new Error(`Unexpected external tool: ${entry.id}`);
      expect(entry.authorizationScope, entry.id).toBe(
        toolAuthorizationScope(entry.group, entry.action),
      );
    }
  });

  it("keeps external discovery and workflow references inside the existing grant allowlist", () => {
    const catalog = managedMcpCatalog(grant);
    const allowed = new Set(
      MCP_GROUPS.flatMap((group) =>
        externalMcpCatalog(group, grant).map((entry) => `${group}:${entry.action}`),
      ),
    );
    expect(new Set(catalog.map((entry) => entry.id))).toEqual(allowed);
    expect(
      catalog
        .flatMap((entry) => [...entry.readback, ...entry.cancellation])
        .every((id) => allowed.has(id)),
    ).toBe(true);
    for (const id of [
      "conversation:browser.preview",
      "conversation:files.read",
      "social:messages.send",
      "social:campaigns.schedule",
    ]) {
      expect(catalog.some((entry) => entry.id === id)).toBe(false);
      const result = JSON.parse(describeManagedTools(catalog, { ids: [id] }).content);
      expect(result.tools).toEqual([
        { id, supported: false, capability: { state: "unsupported", evidence: null } },
      ]);
    }
    const readonly: McpGrant = {
      ...grant,
      scopes: { conversation: ["read"], social: ["read"], "runtime-logs": ["read"] },
    };
    expect(managedMcpCatalog(readonly).every((entry) => entry.authorizationScope === "read")).toBe(
      true,
    );
  });

  it("pages the actual inventory once per ID and exposes bounded search and full describe through routing", () => {
    const catalog = managedMcpCatalog();
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = searchManagedTools(catalog, { cursor, limit: 20 });
      expect(page.tools.length).toBeLessThanOrEqual(20);
      ids.push(...page.tools.map((entry) => entry.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ids).toHaveLength(catalog.length);
    expect(new Set(ids).size).toBe(catalog.length);
    const result = managedDiscoveryResult(
      "tools.search",
      { family: "browser" },
      catalog,
    ) as ReturnType<typeof searchManagedTools>;
    expect(result.tools.every((entry) => entry.family === "browser")).toBe(true);
    expect(() => managedDiscoveryResult("tools.execute", {}, catalog)).toThrow("Unknown");
  });

  it("uses the same social metadata and schemas in stdio and HTTP discovery", async () => {
    let output = "";
    await runSocialMcp(
      Readable.from([JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n"]),
      new Writable({
        write(chunk, _encoding, done) {
          output += chunk.toString();
          done();
        },
      }),
    );
    expect(JSON.parse(output).result.tools).toEqual(mcpCatalog("social"));
    const catalog = managedMcpCatalog();
    const send = catalog.find((entry) => entry.id === "social:messages.send")!;
    expect(send.retry).toMatchObject({ mode: "same-request", identityFields: ["requestId"] });
    expect(send.authorization.requirement).toBe("owner-or-active-rule");
    expect(send.effects).toEqual(["external-write"]);
  });

  it("ranks browser and device queries with core entry points first and expands family aliases", () => {
    const catalog = managedMcpCatalog();
    const browserPage = searchHubTools(catalog, { query: "browser" });
    expect(browserPage.tools[0]?.id).toBe("conversation:browser.preview");
    expect(browserPage.tools.map((tool) => tool.action)).toEqual([
      "browser.preview",
      "browser.open",
      "browser.status",
      "browser.frame",
      "browser.read",
      "browser.input",
      "browser.release",
      "browser.claim",
    ]);

    const devicePage = searchHubTools(catalog, { query: "device" });
    expect(devicePage.tools[0]?.id).toBe("conversation:devices.open");
    expect(devicePage.tools.map((tool) => tool.action).slice(0, 5)).toEqual([
      "devices.open",
      "devices.list",
      "devices.status",
      "devices.capture",
      "devices.action",
    ]);

    const expectedTop1: ReadonlyArray<readonly [string, readonly string[]]> = [
      [
        "git pr",
        [
          "conversation:pullRequests.read",
          "conversation:pullRequests.list",
          "conversation:pullRequests.create",
          "conversation:pullRequests.review",
          "conversation:pullRequests.watch",
        ],
      ],
      [
        "read secret",
        [
          "conversation:secrets.list",
          "conversation:secrets.request",
          "conversation:secrets.materialize",
        ],
      ],
      [
        "cron",
        [
          "conversation:automations.list",
          "conversation:automations.get",
          "conversation:automations.create",
          "conversation:automations.update",
        ],
      ],
      ["edit task", ["conversation:tasks.update"]],
      ["find file", ["conversation:files.search", "conversation:files.searchContent"]],
    ];
    for (const [query, expectedPrefix] of expectedTop1) {
      const page = searchHubTools(catalog, { query });
      expect(
        page.tools.slice(0, expectedPrefix.length).map((tool) => tool.id),
        `query="${query}"`,
      ).toEqual(expectedPrefix);
    }

    const expectedHits: ReadonlyArray<readonly [string, string]> = [
      ["jira ticket", "conversation:inbox.list"],
      ["poll result", "conversation:inbox.result"],
      ["ssh", "conversation:servers.list"],
      ["markdown note", "conversation:notes.list"],
      ["computer use", "conversation:desktop.status"],
      ["pty", "conversation:terminals.list"],
      ["multi-agent", "conversation:crews.list"],
      ["roadmap", "conversation:epics.list"],
      ["git status", "conversation:git.status"],
      ["go live", "conversation:liveStream.goLive"],
      ["chart", "conversation:visuals.render"],
      ["generate image", "conversation:images.generate"],
    ];
    for (const [query, expectedId] of expectedHits) {
      const page = searchHubTools(catalog, { query });
      expect(
        page.tools.map((tool) => tool.id),
        `query="${query}"`,
      ).toContain(expectedId);
    }

    const byId = new Map(catalog.map((entry) => [entry.id, entry]));
    expect(byId.get("conversation:devices.open")?.cancellation).toEqual([
      "conversation:devices.control.release",
    ]);
    expect(byId.get("conversation:devices.control.claim")?.cancellation).toEqual([
      "conversation:devices.control.release",
    ]);
    for (const action of [
      "sessions.start",
      "sessions.message",
      "sessions.cancel",
      "sessions.configure",
      "sessions.contextual.create",
      "sessions.draft",
      "workspaces.prepare",
      "workspaces.resume",
      "workspaces.finish",
      "workspaces.close",
      "workspaces.featureClaims.acquire",
      "workspaces.featureClaims.release",
      "sprints.create",
      "sprints.update",
      "sprints.start",
      "sprints.complete",
      "sprints.archive",
      "sprints.plan",
      "git.stage",
      "git.unstage",
      "git.commit",
      "git.stash",
      "git.pull",
      "git.push",
      "git.merge",
      "projects.organization.patch",
      "preferences.patch",
      "providers.quota.refresh",
      "commands.dispatch",
      "ownerQuestions.answer",
    ]) {
      expect(byId.get(`conversation:${action}`)?.retry.mode, action).toBe("same-request");
    }
  });

  it("browses large families in one page, preserves large inline schemas, and renders full TS contracts", () => {
    const catalog = managedMcpCatalog();
    for (const family of ["browser", "devices", "pullRequests", "tasks", "inbox", "crews"]) {
      const page = searchHubTools(catalog, { group: "conversation", family });
      expect(page.nextCursor, `family=${family}`).toBeNull();
      expect(page.tools.length, `family=${family}`).toBe(page.total);
    }

    for (const id of ["conversation:devices.action", "social:campaigns.create"]) {
      const single = searchHubTools(catalog, { query: id, limit: 1 });
      expect(single.tools[0]?.id).toBe(id);
      expect(single.tools[0], id).toHaveProperty("inputSchema");
      expect(single.tools[0], id).not.toHaveProperty("describe");
    }

    for (const id of [
      "conversation:devices.action",
      "conversation:desktop.act",
      "conversation:ui.workspace.open",
    ]) {
      const described = describeManagedTools(catalog, { ids: [id], format: "typescript" });
      expect(described.content, id).not.toContain("/* +");
      expect(described.content, id).toContain("declare function ");
      expect(described.content, id).toContain(": Promise<unknown>;");
    }
  });
});
