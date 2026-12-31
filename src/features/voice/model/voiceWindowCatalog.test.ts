import { describe, expect, it } from "vitest";
import { VOICE_ASSISTANT_CONTROL_TOOLS } from "./voiceAssistantControls";
import {
  HOST_TOOLS,
  voiceWindowCall,
  voiceWindowProjectPaths,
  voiceWindowTools,
} from "./voiceWindowCatalog";
import { voiceTools } from "./voiceToolSchemas";
import { voiceWorkspaceTools } from "./voiceWorkspaceActions";
import { createVoiceInspect } from "./voiceWorkspaceInspect";
import { voiceCompanionViewTool, voiceReplyModeTool } from "./voiceCompanionViewTool";

/** What an open window with a live call has. */
const workspace = [
  ...voiceWorkspaceTools,
  ...createVoiceInspect({ views: ["today"], sections: ["voice"] } as never).tools,
  voiceCompanionViewTool,
  voiceReplyModeTool,
];
const offered = voiceWindowTools(workspace);
const tool = (name: string) => offered.find((item) => item.name === name)!;

describe("what the assistant can do in the voice window", () => {
  it("keeps every ability the voice had by itself: in the window or on the Host", () => {
    const names = new Set(offered.map(({ name }) => name));
    const before = [...voiceTools, ...VOICE_ASSISTANT_CONTROL_TOOLS, ...workspace];
    const lost = before
      .map(({ name }) => name)
      .filter((name) => !names.has(name) && !(name in HOST_TOOLS));
    expect(lost).toEqual([]);
    // The abilities that only this window has.
    for (const name of ["screen_guide", "present_choices", "composer_context", "give_jobs"])
      expect(names, name).toContain(name);
    // One ability never has two owners.
    expect([...names].filter((name) => name in HOST_TOOLS)).toEqual([]);
    expect(names.size).toBe(offered.length);
  });

  it("fits what the Host accepts from a window", () => {
    for (const { name, description, inputSchema } of offered) {
      expect(description.length, name).toBeLessThanOrEqual(4_000);
      expect(inputSchema.length, name).toBeLessThanOrEqual(16_000);
      expect(JSON.parse(inputSchema), name).toMatchObject({ type: "object" });
      // The window gives each call its id; a model must not have to invent one.
      expect(JSON.parse(inputSchema).properties ?? {}, name).not.toHaveProperty("requestId");
    }
  });

  it("marks only reads as reads", () => {
    for (const name of ["composer_context", "workspace.search.query", "assistant_status"])
      expect(tool(name).readOnly, name).toBe(true);
    for (const name of [
      "memory_forget",
      "assistant_stop_all",
      "give_jobs",
      "workspace.sessions.close",
    ])
      expect(tool(name).readOnly, name).toBe(false);
  });

  it("gives every call of a workspace action a new id", () => {
    const call = () => voiceWindowCall("workspace.sessions.open", { id: "a" });
    expect(call()).toMatchObject({
      name: "app_tool_call",
      args: { family: "workspace", action: "workspace.sessions.open", input: { id: "a" } },
    });
    expect(call().args.requestId).not.toBe(call().args.requestId);
    expect(voiceWindowCall("memory_save", { text: "x" })).toEqual({
      name: "memory_save",
      args: { text: "x" },
    });
  });
});

describe("the projects a window call tells about", () => {
  const known = {
    projects: [
      { path: "/work/alpha", name: "Alpha" },
      { path: "/work/beta", name: "Beta" },
    ],
    sessions: [{ id: "session-b", cwd: "/work/beta" }],
    ids: new Map([["pa", { path: "/work/alpha" }]]),
    bound: "/work/alpha",
  };
  const paths = (name: string, input: unknown, output: unknown) =>
    voiceWindowProjectPaths({ name, input, output }, known);

  it("finds them by session, id, file and name, in the input and the answer", () => {
    expect(paths("workspace.sessions.open", { id: "session-b" }, {})).toEqual(["/work/beta"]);
    expect(paths("assistant_status", {}, { jobs: [{ projectId: "pa" }] })).toEqual(["/work/alpha"]);
    expect(paths("workspace.search.query", {}, { hits: ["/work/beta/src/main.ts"] })).toEqual([
      "/work/beta",
    ]);
    expect(paths("workspace.projects.list", {}, [{ name: "Alpha" }, { name: "Beta" }])).toEqual([
      "/work/alpha",
      "/work/beta",
    ]);
    expect(paths("workspace.views.open", { view: "today" }, { opened: "/work/alphabet" })).toEqual(
      [],
    );
  });
  it("counts a draft that names no project to the one in view", () => {
    expect(paths("composer_context", {}, { draft: "hello" })).toEqual(["/work/alpha"]);
    expect(paths("memory_save", { text: "hello" }, { saved: true })).toEqual([]);
  });
});
