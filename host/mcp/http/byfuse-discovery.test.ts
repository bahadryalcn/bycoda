import { expect, it } from "vitest";
import { managedExternalTool, searchHubTools } from "../../conversation/tool-management";
import { compactByfuseDiscovery } from "./byfuse-discovery";
import { byfuseReference } from "../../../src/shared/model/bycoda-tool-guidance";

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const discover = (tools: ReturnType<typeof managedExternalTool>[], limit = 25) =>
  compactByfuseDiscovery(
    searchHubTools(
      tools,
      { group: "external", limit },
      { includeManagedListTypes: false, byfuseAllowed: true },
    ),
    tools,
  ) as { tools: Record<string, unknown>[]; [key: string]: unknown };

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
  expect(byfuseReference(String(by("list_issues").tool))).toEqual({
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
