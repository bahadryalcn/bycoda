import { beforeEach, expect, it } from "vitest";
import { roomToolSelfCheck } from "./assistant-tool-self-check";
import { voiceToolCatalog } from "../../voice/voice-tools";
import { voiceToolsForScope } from "../../voice/voice-tool-scope";
import { recordVoiceToolOutcome, resetVoiceToolFailures } from "../../voice/voice-tool-last-error";

const state = { profile: { criticalExclusions: [] as never[] }, ports: {} };

beforeEach(() => resetVoiceToolFailures());

function all(
  projectId: string | undefined,
  extra: Partial<Parameters<typeof roomToolSelfCheck>[2]> = {},
) {
  const tools = new Map<string, any>();
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = roomToolSelfCheck(cursor ? { cursor } : {}, projectId, { ...state, ...extra });
    expect(page.tools.length).toBeLessThanOrEqual(25);
    for (const tool of page.tools) tools.set(tool.id, tool);
    cursor = page.nextCursor ?? undefined;
    pages++;
  } while (cursor);
  return { tools, pages };
}

it("returns every catalog tool in pages of 25 with per-tool availability", () => {
  const { tools, pages } = all(undefined);
  for (const tool of tools.values())
    expect(Object.keys(tool)).toEqual(
      expect.arrayContaining([
        "id",
        "allowed",
        "requiresProject",
        "approvalRequired",
        "portPresent",
      ]),
    );
  expect([...tools.keys()]).toEqual(
    voiceToolCatalog().map((tool) => `${tool.family}:${tool.action}`),
  );
  expect(pages).toBeLessThanOrEqual(40);
});

it("reports project requirement, ports, approval and the last failure code in the same project only", () => {
  recordVoiceToolOutcome("conversation", "tasks.get", null, "NO_PROJECT_FAILURE");
  recordVoiceToolOutcome("conversation", "tasks.get", "p1", "VOICE_TOOL_INVALID_PARAMS");
  const global = all(undefined).tools;
  expect(global.get("conversation:tasks.get")).toMatchObject({
    requiresProject: true,
    allowed: false,
    lastError: "NO_PROJECT_FAILURE",
  });
  expect(global.get("conversation:tools.selfCheck")).toMatchObject({ allowed: true });
  expect(global.get("conversation:epics.create").portPresent).toBe(false);
  expect(global.get("conversation:epics.replan").portPresent).toBe(false);
  expect(global.get("conversation:notes.create").portPresent).toBe(false);
  expect(global.get("conversation:tools.search")).not.toHaveProperty("lastError");
  expect(all("p1").tools.get("conversation:tasks.get")).toMatchObject({
    lastError: "VOICE_TOOL_INVALID_PARAMS",
  });
  expect(all("p2").tools.get("conversation:tasks.get")).not.toHaveProperty("lastError");
  expect(() => roomToolSelfCheck({ cursor: "-1" }, undefined, state)).toThrow("cursor");
});

it("reports ports present when the Host provides them", () => {
  const { tools } = all(undefined, {
    ports: { createEpic: () => {}, replanEpic: () => {}, quickNotes: () => {} },
  });
  for (const id of ["epics.create", "epics.replan", "notes.create"])
    expect(tools.get(`conversation:${id}`).portPresent).toBe(true);
});

it("pages the voice scope list of a thread without a project and marks project tools", () => {
  const voiceScope = { threadId: "thread" };
  const { tools } = all(undefined, { voiceScope });
  const listed = voiceToolsForScope(voiceScope);
  expect([...tools.keys()]).toEqual(listed.map((tool) => `${tool.family}:${tool.action}`));
  expect(tools.size).toBeLessThan(voiceToolCatalog().length);
  expect(tools.get("conversation:tools.selfCheck")).toMatchObject({
    allowed: true,
    requiresProject: false,
  });
  expect(tools.get("conversation:tasks.get")).toMatchObject({
    allowed: false,
    requiresProject: true,
  });
});
