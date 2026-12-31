import { expect, it } from "vitest";
import { voiceTools } from "./voiceToolSchemas";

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

it("leaves Host operations off the window catalog and declares memory scope", () => {
  expect(tool("app_tool_call")).toBeUndefined();
  expect(tool("app_tools_list")).toBeUndefined();
  expect(tool("memory_save").parameters).toMatchObject({
    required: ["kind", "text", "scope"],
    properties: { scope: { enum: ["voice", "sessions", "all"] } },
  });
});
