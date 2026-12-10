import { describe, expect, it } from "vitest";
import { AGENT_TOOL_SCHEMAS, agentToolAllowed, describeAgentTool } from "./tools";

describe("files: false schema", () => {
  it("is an optional boolean on delegate and consult, nowhere else", () => {
    for (const action of ["agents.delegate", "agents.consult"] as const) {
      const schema = AGENT_TOOL_SCHEMAS[action];
      expect(schema.properties.files).toMatchObject({ type: "boolean" });
      expect(schema.required).not.toContain("files");
      expect(schema.additionalProperties).toBe(false);
    }
    expect(AGENT_TOOL_SCHEMAS["agents.reply"].properties).not.toHaveProperty("files");
  });

  it("directs the parent to use normal project access by default", () => {
    // The rule travels with the parameter it governs, not with the tool description.
    const files = AGENT_TOOL_SCHEMAS["agents.delegate"].properties.files;
    expect.assert(files && typeof files === "object" && "description" in files);
    const { description } = files;
    expect(description).toContain("Omit or set true for normal project access");
    expect(description).toContain("Tools are optional");
    expect(description).toContain("false only when the owner explicitly asks");
    expect(describeAgentTool("agents.delegate")).not.toContain("files");
  });
});

it("offers a subagent its own runs but no advisor, and a leaf only its group", () => {
  for (const action of ["agents.delegate", "agents.consult", "agents.wait", "agents.list"])
    expect(agentToolAllowed(action, "owner"), action).toBe(true);
  expect(agentToolAllowed("agents.delegate", "subagent")).toBe(true);
  expect(agentToolAllowed("agents.wait", "subagent")).toBe(true);
  expect(agentToolAllowed("agents.consult", "subagent")).toBe(false);
  for (const action of ["agents.delegate", "agents.consult", "agents.wait", "agents.options"])
    expect(agentToolAllowed(action, "leaf"), action).toBe(false);
  expect(agentToolAllowed("agents.send", "leaf")).toBe(true);
  expect(agentToolAllowed("files.read", "leaf")).toBe(true);
});

it("exposes notifyOnCompletion and effort on agents.reply and batch runIds on agents.cancel", () => {
  const reply = AGENT_TOOL_SCHEMAS["agents.reply"];
  expect(reply.properties.notifyOnCompletion).toMatchObject({ type: "boolean" });
  expect(reply.properties.effort).toMatchObject({ type: "string", enum: expect.any(Array) });
  expect(reply.required).toEqual(["requestId", "message"]);
  const cancel = AGENT_TOOL_SCHEMAS["agents.cancel"];
  expect(cancel.properties.runId).toMatchObject({ type: "string" });
  expect(cancel.properties.runIds).toMatchObject({
    type: "array",
    minItems: 1,
    maxItems: 20,
    uniqueItems: true,
  });
  expect(cancel.required).toEqual([]);
});
