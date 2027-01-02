import { expect, it, vi } from "vitest";
import { APP_SKILLS } from "../app-skills/app-skills";
import { BYKIT_CHILD_HINT, BYKIT_HINT, formatBykitHint } from "../bykit/bykit-hint";
import {
  createManagedToolCatalog,
  describeManagedTools,
  hubCoreTools,
  searchHubTools,
} from "../conversation/tool-management";
import { agentToolAllowed } from "../delegation/tools";
import { externalMcpCatalog, mcpCatalog } from "./http/grant-scope";
import { MCP_GROUPS, type McpGrant } from "./mcp-tokens";
import { HARNESSES } from "../../src/shared/model/harnessIdentity";
import {
  bycodaToolGuidance,
  mcpClientGuidance,
  VISUAL_GUIDANCE,
} from "../../src/shared/model/bycoda-tool-guidance";
import { harnessRuntimeHints } from "../../src/integrations/harness/core/runtimeGuidance";

const bridges = vi.hoisted(() => ({
  conversation: vi.fn(),
  social: vi.fn(),
  logs: vi.fn(),
}));
vi.mock("../../src/integrations/harness/core/conversationToolsBridge", () => ({
  conversationToolsBridge: bridges.conversation,
}));
vi.mock("../../src/integrations/harness/core/socialBridge", () => ({
  socialBridge: bridges.social,
}));
vi.mock("../../src/integrations/harness/core/runtimeLogsBridge", () => ({
  runtimeLogsBridge: bridges.logs,
}));

const bridge = { command: "node", args: ["bycoda-host.mjs"] };
const cases = ["minimal", "full", "child", "advisor"] as const;
// The owner text names bycoda's domains once and carves out managed dev servers, devices, and browsers against raw shell commands.
// Every role also carries the search contract: English queries, three query shapes, search before giving up.
// Owner and child also carry the inputs of the three everyday coding tools: about 115 characters
// once per session instead of a search reply of several thousand and an extra model round.
// The page check names every input an own check needs: its 50 extra characters save a search round.
// Naming the field and mouse inputs costs 40 more: without them agents wrote Playwright scripts.
// The order of the input, the request report and a shortcut cost 60 more: agents lost steps to a
// wrong order and wrote own scripts to see the requests.
// Ruling out the describe call too costs 50 more: Opus spent a round of 7,300 characters on it.
const hintCeilings = { minimal: 1610, full: 1990, child: 1310, advisor: 450 };
it("bounds direct plan discovery and retains the full JSON contract on describe", () => {
  const tools = createManagedToolCatalog("conversation", mcpCatalog("conversation")).filter(
    (t) => t.id === "conversation:mcp.execute",
  );
  const search = searchHubTools(tools, { query: "mcp.execute" });
  const describe = describeManagedTools(tools, { ids: ["conversation:mcp.execute"] });
  expect(describe.nextCursor).toBeNull();
  const schema = JSON.parse(describe.content).tools[0].inputSchema;
  expect(schema.properties.sources.items.properties.requestId.pattern).toBeDefined();
  expect(schema.properties.program.properties.maxCalls.maximum).toBe(64);
  expect(search.tools[0]).toMatchObject({
    describe: "conversation:mcp.execute",
    signature: expect.stringContaining("program?"),
  });
  const signature = describeManagedTools(tools, {
    ids: ["conversation:mcp.execute"],
    format: "typescript",
  });
  expect(signature.nextCursor).toBeNull();
  expect(signature.content).toContain("requestId");
  expect(signature.content).toContain("transform");
  const sizes = [search, describe, signature].map((data) => {
    const envelope = { untrusted: true, source: "bycoda-hub", data };
    return Buffer.byteLength(
      JSON.stringify({
        structuredContent: envelope,
        content: [{ type: "text", text: JSON.stringify(envelope) }],
      }),
    );
  });
  if (process.env.BYCODA_MEASURE_GUIDANCE) console.log("Discovery bytes", sizes);
  expect(sizes[0]).toBeLessThan(5500);
  expect(sizes[0] + sizes[1]).toBeLessThan(34000);
  expect(sizes[2]).toBeLessThan(sizes[1] / 2);
});

it("names callable inputs of the everyday coding tools for roles that may start them", () => {
  const groups = { conversation: true };
  for (const text of [bycodaToolGuidance(groups), bycodaToolGuidance(groups, "child")]) {
    // "without search" alone let Opus describe the same tools before the first call and the close.
    expect(text).toContain("{id,input} at once, no search or describe first; these inputs are");
    expect(text).toContain("conversation:devServers.start {command,expectedPort?}");
    expect(text).toMatch(/conversation:headless\.page \{url,[^}]*screenshot\?,steps\?:\[same\]\}/);
    // Without `console` four of six measured runs stopped to search for the schema.
    expect(text).toMatch(/headless\.page \{[^}]*console\?/);
    // Without the format a model guessed `viewport`, then an object for `size`.
    expect(text).toMatch(/headless\.page \{[^}]*size\?:"390x844"/);
    expect(text).toContain("conversation:browser.preview {requestId,url}");
  }
  expect(bycodaToolGuidance(groups, "advisor")).not.toContain("devServers.start");
  // The names in the text are the real schema: every required field, and no unknown one.
  const schemas = new Map(
    mcpCatalog("conversation").map((tool) => [tool.action, tool.inputSchema]),
  );
  const text = bycodaToolGuidance(groups);
  for (const name of ["devServers.start", "headless.page", "headless.close", "browser.preview"]) {
    const listed = new RegExp(`conversation:${name.replace(".", "\\.")} \\{([^}]+)\\}`).exec(
      text,
    )![1];
    const fields = listed.split(",").map((field) => field.split(/[?:]/)[0]);
    const schema = schemas.get(name) as { properties: object; required?: string[] };
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(fields));
    expect(fields).toEqual(expect.arrayContaining(schema.required ?? []));
  }
});

it("tells every role how to search and only capable roles how to get credentials", () => {
  const groups = { conversation: true };
  const texts = {
    owner: bycodaToolGuidance(groups),
    child: bycodaToolGuidance(groups, "child"),
    advisor: bycodaToolGuidance(groups, "advisor"),
    external: bycodaToolGuidance({ externalHub: true, social: true }),
  };
  for (const text of Object.values(texts)) {
    // A query in the user's language misses the English index, and a model that skips the
    // search reports a capability as missing or hands the work back to the user.
    expect(text).toContain("conversation_tools_search");
    expect(text).toContain("Query in English for any user language");
    expect(text).toMatch(/Empty query: categories.*family.*actions.*exact ID: schema/);
    expect(text).toContain("Search before calling anything unavailable");
    expect(text).not.toMatch(/[^\x20-\x7e\n]/);
  }
  for (const text of [texts.owner, texts.child]) {
    expect(text).toMatch(/conversation:secrets\.request private card if offered, never chat/);
  }
  // The advisor is read-only and an external client may hold no conversation scope.
  for (const text of [texts.advisor, texts.external]) expect(text).not.toContain("secrets.request");
  // Children read about bywire in the tool's own description.
  for (const text of [texts.owner, texts.external])
    expect(text).toContain("Other MCP servers: bywire");
  for (const text of [texts.child, texts.advisor]) expect(text).not.toContain("bywire");
  // Without this an agent never looked beyond the skills its own CLI lists.
  expect(texts.owner).toContain("conversation:skills.search {query}, then skills.read {name}");
  // A grant for MCP servers alone is offered no other tool.
  const serversOnly = bycodaToolGuidance({ externalHub: true });
  expect(serversOnly).toContain("bywire({})");
  expect(serversOnly).not.toContain("conversation_tools_search");
});

// Each tool carries the mark that keeps it loaded in Claude Code.
const coreCeiling = 2_050;
const capabilities = async () => ({
  desktop: true,
  browser: true,
  headless: true,
  externalMcpNames: ["docs", "issues", "database", "design", "metrics", "wiki"],
});

it("measures the start payload by role and transport", async () => {
  const skills = Object.values(APP_SKILLS)
    .map((files) => files["SKILL.md"]?.match(/^description: (.+)$/m)?.[1] ?? "")
    .join("\n");
  const rows = [];
  for (const [index, harness] of HARNESSES.entries()) {
    for (const scenario of cases) {
      const full = scenario === "full";
      const delegated = scenario === "child" || scenario === "advisor";
      const model = { harness, model: "model-from-fixture" };
      const settings = {
        ...(scenario !== "minimal" && { crossSubagents: JSON.stringify([model]) }),
        ...(full && { crossAdvisor: JSON.stringify(model), imageModels: '["gemini","comfyui"]' }),
        ...(delegated && {
          delegationParent: JSON.stringify({
            parentSessionId: "parent",
            runId: "run",
            kind: scenario === "advisor" ? "advisor" : "subagent",
            model: model.model,
            startedAt: 1,
          }),
        }),
      };
      bridges.conversation.mockResolvedValue(bridge);
      bridges.social.mockResolvedValue(full ? bridge : null);
      bridges.logs.mockResolvedValue(full ? bridge : null);
      const hint = await harnessRuntimeHints(
        `budget-${index}-${scenario}`,
        settings,
        { harness },
        true,
        full || scenario === "child" ? capabilities : undefined,
      );
      const tools = hubCoreTools();
      const instructions = [
        mcpClientGuidance({ conversation: true }, true).instructions,
        ...(full
          ? [
              mcpClientGuidance({ social: true }, true).instructions,
              mcpClientGuidance({ runtimeLogs: true }, true).instructions,
            ]
          : []),
      ]
        .filter(Boolean)
        .join("\n");
      const bykitLayer =
        scenario === "advisor"
          ? ""
          : formatBykitHint({ role: scenario === "child" ? "child" : "owner", harness });
      const layers = [hint, instructions, JSON.stringify(tools), skills, bykitLayer];
      const repeated = instructions.split("\n").filter((line) => line && hint.includes(line));
      expect(hint.length).toBeGreaterThan(0);
      // Bound the owner-only visual instructions independently of the existing routing budget.
      expect(VISUAL_GUIDANCE.length).toBeLessThanOrEqual(255);
      expect(hint.split(VISUAL_GUIDANCE)).toHaveLength(delegated ? 1 : 2);
      expect(hint.replace(` ${VISUAL_GUIDANCE}`, "").length).toBeLessThanOrEqual(
        hintCeilings[scenario],
      );
      expect(instructions).toBe("");
      expect(layers[2].length).toBeLessThanOrEqual(coreCeiling);
      expect(tools).toHaveLength(3);
      // Claude Code hides an MCP tool without this behind a ToolSearch round.
      for (const tool of tools) expect(tool._meta).toEqual({ "anthropic/alwaysLoad": true });
      expect(skills.length).toBeLessThanOrEqual(175);
      // The binary caps its own commands; the Host's one-sentence rule adds about 110 characters.
      expect(BYKIT_HINT.length).toBeLessThanOrEqual(340);
      expect(BYKIT_CHILD_HINT.length).toBeLessThanOrEqual(300);
      for (const platform of ["win32", "darwin", "linux"] as const) {
        // The edit rule names `bykit replace`: without it Opus edited with sed -i and node scripts.
        for (const rg of [true, false]) {
          expect(
            formatBykitHint({ platform, role: "owner", nativeTools: { rg }, harness }).length,
          ).toBeLessThanOrEqual(400);
          expect(
            formatBykitHint({ platform, role: "child", nativeTools: { rg }, harness }).length,
          ).toBeLessThanOrEqual(360);
        }
      }
      rows.push(
        [
          index + 1,
          scenario,
          ...layers.map((layer) => layer.length),
          layers.reduce((sum, layer) => sum + Math.ceil(layer.length / 4), 0),
          repeated.length,
        ].join(" "),
      );
    }
  }
  if (process.env.BYCODA_MEASURE_GUIDANCE) {
    const oldSize = (
      groups: readonly (typeof MCP_GROUPS)[number][],
      role: "owner" | "subagent" | "leaf",
    ) =>
      JSON.stringify(
        groups.flatMap((group) =>
          mcpCatalog(group)
            .filter((tool) => agentToolAllowed(tool.action, role))
            .map(({ action: _action, ...tool }) => tool),
        ),
      ).length;
    const grant = {
      scopes: {
        conversation: ["read", "write"],
        social: ["read", "write"],
        "runtime-logs": ["read"],
        hub: ["read"],
      },
    } as McpGrant;
    console.log(
      "Core size",
      JSON.stringify({
        tools: hubCoreTools().map((tool) => [tool.name, JSON.stringify(tool).length]),
        total: JSON.stringify(hubCoreTools()).length,
        before: {
          owner: oldSize(["conversation"], "owner"),
          fullOwner: oldSize(MCP_GROUPS, "owner"),
          child: oldSize(["conversation"], "subagent"),
          advisor: oldSize(["conversation"], "leaf"),
          externalFull: JSON.stringify(
            MCP_GROUPS.flatMap((group) =>
              externalMcpCatalog(group, grant).map(({ action: _action, ...tool }) => tool),
            ),
          ).length,
        },
      }),
    );
    console.log(rows.join("\n"));
  }
});
