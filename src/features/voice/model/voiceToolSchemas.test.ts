import { expect, it } from "vitest";
import { voiceTools } from "./voiceToolSchemas";
import { VOICE_TOOL_MAX_LIMIT } from "./voiceToolCatalog";

const tool = (name: string) => voiceTools.find((item) => item.name === name)!;

it("describes give_jobs as direct start with opt-in review, not review-only", () => {
  const text = tool("give_jobs").description;
  expect(text).not.toContain("only shows the exact editable content");
  expect(text).toContain("start directly unless");
  expect(text).toContain("started");
});

it("reserves give_jobs for explicitly tracked work and names the session route", () => {
  const text = tool("give_jobs").description;
  expect(text).toContain("explicitly wants tracked");
  expect(text).toContain("workspace.sessions.create with submit true");
});

it("keeps the app_tools_list limit and project hint aligned with the client", () => {
  const list = tool("app_tools_list");
  expect((list.parameters.properties as any).limit.maximum).toBe(VOICE_TOOL_MAX_LIMIT);
  expect(list.description).toContain("requiresProject");
  expect(list.description).toContain("mcp");
  expect(list.description).toContain("inbox");
  expect(list.description).toContain("servers");
  expect(list.description).toContain("remote");
  expect((list.parameters.properties as any).projectPath.minLength).toBe(1);
  expect((list.parameters.properties as any).sessionId.minLength).toBe(1);
  const call = tool("app_tool_call");
  expect((call.parameters.properties as any).projectPath.minLength).toBe(1);
  expect((call.parameters.properties as any).sessionId.minLength).toBe(1);
  expect(tool("give_jobs").description).not.toContain("as a number");
});

it("advertises bounded repair without suggesting replay of uncertain writes", () => {
  expect(tool("app_tool_call").description).toContain("tools.repair with the offered code once");
  expect(tool("app_tool_call").description).toContain("Never replay uncertain effects");
});
