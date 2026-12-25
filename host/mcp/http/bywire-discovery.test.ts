import { expect, it } from "vitest";
import { managedExternalTool, searchHubTools } from "../../conversation/tool-management";
import {
  bywirePointer,
  coldConnections,
  compactBywireDiscovery,
  namesConnection,
  unknownToolMessage,
  withheldConnections,
} from "./bywire-discovery";
import { bywireReference } from "../../../src/shared/model/bycoda-tool-guidance";

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const discover = (tools: ReturnType<typeof managedExternalTool>[], limit = 25) =>
  compactBywireDiscovery(
    searchHubTools(tools, { group: "external", limit }, { includeManagedListTypes: false }),
    tools,
  ) as { tools: Record<string, unknown>[]; [key: string]: unknown };

it("says why tools are missing and recognizes a server a search names", () => {
  const wiki = { name: "bycoda-deepwiki-8de182baf255", withheldTools: 3 };
  expect(withheldConnections([wiki], "DeepWiki structure")).toMatchObject({
    withheldConnections: [{ name: wiki.name, reason: expect.stringContaining("read-only") }],
  });
  expect(withheldConnections([wiki], "github issues")).toEqual({});
  expect(unknownToolMessage([wiki], wiki.name)).toContain("does not declare 3 of its tools");
  expect(unknownToolMessage([wiki], "other")).toContain("bywire({})");
  const names = ["bycoda-huggingface-1c63d66c15fb", "bycoda-aws-01e0fd0b3df7"];
  const listed = names.map((name) => ({ name }));
  // A short name, and the name the same server has in another project.
  for (const server of ["huggingface", "bycoda-huggingface-a431e811a096"])
    expect(unknownToolMessage(listed, server)).toContain(`Did you mean "${names[0]}"?`);
  // The server is right, so only the tool is unknown.
  expect(unknownToolMessage(listed, names[0])).not.toContain("Did you mean");
  expect(unknownToolMessage(listed, "stripe")).not.toContain("Did you mean");
  expect(namesConnection("Hugging Face models", "bycoda-huggingface-e43bc469ddde")).toBe(true);
  expect(namesConnection("laws and regions", "bycoda-aws-05bc5a397fa3")).toBe(false);
});

it("reaches every server that has no tool list yet and names the rest by count", () => {
  const servers = Array.from({ length: 105 }, (_, index) => ({
    id: `external:server-${index}`,
    name: `server-${index}`,
    indexed: false,
  }));
  const failed = { id: "external:down", name: "down", indexed: false, error: "Unreachable" };
  const all = coldConnections([...servers, failed]);
  expect(all.unindexedConnections).toEqual(servers.slice(0, 100));
  expect(all.moreUnindexed).toBe(5);
  expect(all.connectionErrors).toEqual([
    { id: "external:down", name: "down", error: "Unreachable" },
  ]);
  // A search puts the server it names first, however long the list is.
  const found = coldConnections(servers, "server-104");
  expect(found.unindexedConnections[0].name).toBe("server-104");
  expect(found.unindexedConnections).toHaveLength(10);
  expect(coldConnections([{ ...servers[0], indexed: true }])).toEqual({
    unindexedConnections: [],
    connectionErrors: [],
  });
});

it("continues a general search with the bywire arguments that fit it", () => {
  const issues = managedExternalTool(
    "tracker",
    { name: "list_issues", description: "List issues.", inputSchema: object({}) },
    "read",
    false,
  );
  const servers = [
    { id: "external:tracker", name: "tracker", indexed: true },
    { id: "external:stripe", name: "stripe", indexed: false },
    { id: "external:down", name: "down", indexed: false, error: "Unreachable" },
  ];
  expect(bywirePointer([issues], servers, "issues")).toEqual({
    bywire: { call: ["tracker/list_issues"] },
  });
  expect(bywirePointer([issues], servers, "Stripe balance")).toEqual({
    bywire: { describe: ["stripe"] },
  });
  expect(bywirePointer([issues], servers, "down")).toEqual({});
  expect(bywirePointer([issues], servers, undefined)).toEqual({
    bywire: { describe: ["tracker", "stripe"] },
  });
  expect(bywirePointer([], [], undefined)).toEqual({});
});

it("gives the model a callable reference, both types and the query hint only when needed", () => {
  const issues = managedExternalTool(
    "tracker",
    {
      name: "list_issues",
      description: "List issues.",
      inputSchema: object({ state: { type: "string", enum: ["open", "closed"] } }),
    },
    "read",
    false,
  );
  const typed = managedExternalTool(
    "tracker",
    {
      name: "count",
      inputSchema: object({}),
      outputSchema: object({ total: { type: "integer" } }, ["total"]),
    },
    "read",
    false,
  );
  const close = managedExternalTool(
    "tracker",
    { name: "close_issue", inputSchema: object({ id: { type: "string" } }, ["id"]) },
    "write",
    false,
  );
  const found = discover([issues, typed, close]);
  const by = (name: string) => found.tools.find((tool) => tool.tool === `tracker/${name}`)!;
  expect(bywireReference(String(by("list_issues").tool))).toEqual({
    server: "tracker",
    tool: "list_issues",
  });
  expect(by("list_issues")).toMatchObject({ summary: "List issues." });
  expect(by("list_issues").input).toContain('state?: "open" | "closed"');
  expect(by("list_issues")).not.toHaveProperty("write");
  expect(by("count").output).toBe("{ total: number }");
  expect(by("count")).not.toHaveProperty("input");
  // A write needs a request ID, so the model must be able to tell it apart.
  expect(by("close_issue")).toMatchObject({ write: true });
  expect(found.hint).toContain("limit:1");
  expect(discover([typed, close])).not.toHaveProperty("hint");

  // Fields seen in an earlier reply replace the sampling call.
  const seen = discover([
    { ...issues, observedOutput: { type: "array", items: object({ id: { type: "number" } }) } },
  ]);
  expect(seen.tools[0]).toMatchObject({ seenOutput: "{ id?: number }[]" });
  expect(seen.hint).toContain("without sampling");
  expect(seen.hint).not.toContain("limit:1");
});

it("marks shortened types and keeps a large catalog page small", () => {
  const wide = object(
    Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [
        `parameter_${i}`,
        { type: "string", description: "A long explanation of this parameter. ".repeat(3) },
      ]),
    ),
  );
  const tools = Array.from({ length: 25 }, (_, i) =>
    managedExternalTool("ops", { name: `tool_${i}`, inputSchema: wide }, "read", false),
  );
  const found = discover(tools);
  expect(found.tools).toHaveLength(25);
  expect(found.tools.every((tool) => tool.shortened === true)).toBe(true);
  expect(JSON.stringify(found).length).toBeLessThan(14_000);
});
