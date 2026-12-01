// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DRAFT_COMMAND } from "../model/draftCommand";
import { SESSION_FOLDER_COMMAND } from "../model/sessionFolderCommand";
import { useComposerSlashInventory } from "./useComposerSlashInventory";

const catalog = vi.hoisted(() => ({ skills: [] as unknown[] }));
vi.mock("./useComposerSkills", () => ({ useComposerSkills: () => catalog }));
vi.mock("./useCliCommands", () => ({
  useCliCommands: () => ({ slashCommands: [], dollarSkills: [] }),
}));
const loadSource = vi.hoisted(() => vi.fn());
vi.mock("../model/crewDelegation", () => ({ loadCrewMentionSource: loadSource }));

const skill = (name: string) => ({
  kind: "file",
  name,
  invocation: name,
  description: name,
  scope: "project",
  source: "project",
  path: `/repo/.claude/skills/${name}/SKILL.md`,
});

afterEach(() => vi.unstubAllGlobals());

it("offers the work commands in a Host conversation, ahead of skills with the same name", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  catalog.skills = [skill("task"), skill("epic"), skill("release")];
  let names: string[] = [];
  function Probe() {
    const inventory = useComposerSlashInventory({
      harness: "codex",
      executionCwd: "/repo",
      pickerOpen: true,
      remote: true,
      remotePlan: true,
      hideOrchestrator: true,
      canStartNewSession: false,
      canSaveDraft: false,
      canResumeProviderSession: false,
      slashTrigger: undefined,
      slashQuery: "",
    });
    names = inventory.rankedSkills.map((entry) => `${entry.kind}:${entry.name}`);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  for (const name of ["plan", "subagents", "task", "epic", "crew", "automation"])
    expect(names).toContain(`builtin:${name}`);
  expect(names).toContain("file:release");
  expect(names).not.toContain("file:task");
  expect(names).not.toContain("file:epic");
  await act(async () => root.unmount());
  expect(loadSource).not.toHaveBeenCalled();
});

it.each([true, false])("offers the saved crews as /crew:name (remote: %s)", async (remote) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  catalog.skills = [];
  loadSource.mockResolvedValue({
    agents: [],
    definitions: [{ id: "host:1", name: "Release Team", agents: [{ id: "m" }] }],
    memberAsk: true,
  });
  let ranked: { name: string; invocation: string }[] = [];
  function Probe({ query }: { query: string }) {
    ranked = useComposerSlashInventory({
      harness: "codex",
      executionCwd: "/worktrees/fix",
      projectCwd: "/repo",
      pickerOpen: true,
      remote,
      remotePlan: true,
      hideOrchestrator: true,
      canStartNewSession: false,
      canSaveDraft: false,
      canResumeProviderSession: false,
      slashTrigger: undefined,
      slashQuery: query,
    }).rankedSkills;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe, { query: "crew" })));
  expect(ranked.slice(0, 2).map((entry) => entry.invocation)).toEqual([
    "crew",
    "crew:release-team",
  ]);
  await act(async () => root.render(createElement(Probe, { query: "crew:rel" })));
  expect(ranked[0]?.invocation).toBe("crew:release-team");
  expect(loadSource).toHaveBeenCalledWith("/repo");
  await act(async () => root.unmount());
});

it.each([true, false])(
  "offers /btw once, only while the chat takes side questions (%s)",
  async (sideQuestions) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    catalog.skills = [skill("btw")];
    let names: string[] = [];
    function Probe() {
      const inventory = useComposerSlashInventory({
        harness: "codex",
        executionCwd: "/repo",
        pickerOpen: true,
        remote: true,
        remotePlan: true,
        sideQuestions,
        hideOrchestrator: true,
        canStartNewSession: false,
        canSaveDraft: false,
        canResumeProviderSession: false,
        slashTrigger: undefined,
        slashQuery: "",
      });
      names = inventory.rankedSkills.map((entry) => `${entry.kind}:${entry.name}`);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(names.filter((name) => name.endsWith(":btw"))).toEqual([
      sideQuestions ? "builtin:btw" : "file:btw",
    ]);
    await act(async () => root.unmount());
  },
);

/** Every listed name in a Host conversation, as `kind:name`. */
async function listed(
  skills: unknown[],
  patch: Partial<Parameters<typeof useComposerSlashInventory>[0]>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  catalog.skills = skills;
  let names: string[] = [];
  function Probe() {
    names = useComposerSlashInventory({
      harness: "codex",
      executionCwd: "/repo",
      pickerOpen: true,
      remote: true,
      remotePlan: true,
      hideOrchestrator: false,
      canStartNewSession: false,
      canSaveDraft: false,
      canResumeProviderSession: false,
      slashTrigger: undefined,
      slashQuery: "",
      ...patch,
    }).rankedSkills.map((entry) => `${entry.kind}:${entry.name}`);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => root.unmount());
  return names;
}

it.each([true, false])(
  "lists /mcp in a Host conversation only on this computer (%s)",
  async (mcpHere) => {
    const mcp = (names: string[]) => names.filter((name) => name.endsWith(":mcp"));
    expect(mcp(await listed([], { mcpHere }))).toEqual(mcpHere ? ["builtin:mcp"] : []);
    expect(mcp(await listed([skill("mcp")], { mcpHere }))).toEqual([
      mcpHere ? "builtin:mcp" : "file:mcp",
    ]);
  },
);

it("lists /orchestrator once, and no skill named like an available mode", async () => {
  const skills = ["operator", "mono", "bycoda", "orchestrator"].map(skill);
  const modes = async (patch: Parameters<typeof listed>[1]) =>
    (await listed(skills, patch)).filter((name) =>
      ["operator", "mono", "bycoda", "orchestrator"].includes(name.split(":")[1]),
    );
  expect(await modes({ remoteOperator: true, remoteOrchestrator: true })).toEqual([
    "builtin:orchestrator",
  ]);
  const files = ["file:bycoda", "file:mono", "file:operator", "file:orchestrator"];
  expect((await modes({})).sort()).toEqual(files);
  expect((await modes({ remoteOrchestrator: true, hideOrchestrator: true })).sort()).toEqual(files);
});

it.each([true, false])(
  "lists the folder and draft commands once in a Host conversation (canSaveDraft: %s)",
  async (canSaveDraft) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    catalog.skills = [skill(SESSION_FOLDER_COMMAND.name), skill(DRAFT_COMMAND.name)];
    let names: string[] = [];
    function Probe() {
      const inventory = useComposerSlashInventory({
        harness: "codex",
        executionCwd: "/repo",
        pickerOpen: true,
        remote: true,
        remotePlan: true,
        hideOrchestrator: true,
        canStartNewSession: false,
        canSaveDraft,
        canResumeProviderSession: false,
        slashTrigger: undefined,
        slashQuery: "",
      });
      names = inventory.rankedSkills.map((entry) => `${entry.kind}:${entry.name}`);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    const listed = (name: string) => names.filter((entry) => entry.endsWith(`:${name}`));
    expect(listed(SESSION_FOLDER_COMMAND.name)).toEqual([`builtin:${SESSION_FOLDER_COMMAND.name}`]);
    expect(listed(DRAFT_COMMAND.name)).toEqual([
      `${canSaveDraft ? "builtin" : "file"}:${DRAFT_COMMAND.name}`,
    ]);
    await act(async () => root.unmount());
  },
);
