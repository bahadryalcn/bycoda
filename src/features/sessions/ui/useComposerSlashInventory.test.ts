// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useComposerSlashInventory } from "./useComposerSlashInventory";

const catalog = vi.hoisted(() => ({ skills: [] as unknown[] }));
vi.mock("./useComposerSkills", () => ({ useComposerSkills: () => catalog }));
vi.mock("./useCliCommands", () => ({
  useCliCommands: () => ({ slashCommands: [], dollarSkills: [] }),
}));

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
});
