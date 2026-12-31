// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { AutoGroupDialog } from "./AutoGroupDialog";
import { autoGroupSkills, createSkillGroup, listSkillGroups } from "../index";
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";

vi.mock("../../settings/public/modelsSettingsLink", () => ({ openModelsSettings: vi.fn() }));

vi.mock("../index", async (original) => ({
  ...(await original<typeof import("../index")>()),
  autoGroupSkills: vi.fn(),
  resolveSkillGroupingModel: async () => ({ harness: "codex", model: "gpt-5" }),
}));
vi.mock("../../sessions", () => ({ loadModelPicker: async () => ({ ModelPicker: () => null }) }));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.mocked(autoGroupSkills).mockReset();
  vi.mocked(openModelsSettings).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  )!;
  expect(button, label).toBeDefined();
  await act(async () => button.click());
}
const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? "";
const named = (label: string) =>
  document.querySelector<HTMLElement>(`[role="dialog"] [aria-label="${label}"]`)!;
/** "one" is in the owner's group; "two" to "four" are not. */
async function render() {
  const existing = createSkillGroup({ name: "Existing", skillNames: ["one"] });
  vi.mocked(autoGroupSkills).mockResolvedValue([
    { groupId: existing.id, name: "Existing", skillNames: ["two"], source: "ai" },
    { name: "Proposed", skillNames: ["three", "four"], source: "ai" },
  ]);
  await act(async () =>
    root.render(
      createElement(AutoGroupDialog, {
        cwd: "/fixture",
        skills: ["one", "two", "three", "four"].map((name) => ({ name, description: name })),
      }),
    ),
  );
}
/** Plans every group again instead of only placing the ungrouped skills. */
async function openAll() {
  await click("Group with AI");
  vi.mocked(autoGroupSkills).mockResolvedValue([
    { name: "Proposed", skillNames: ["one", "two"], source: "ai" },
  ]);
  const all = [...document.querySelectorAll<HTMLElement>('[role="dialog"] [role="radio"]')].find(
    (item) => item.textContent?.startsWith("All skills"),
  )!;
  await act(async () => all.click());
}
it("opens the model settings from the dialog and stops the request", async () => {
  await render();
  await click("Group with AI");
  await act(async () => named("Manage models").click());
  expect(openModelsSettings).toHaveBeenCalledExactlyOnceWith("roles");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it("places only ungrouped skills and offers the owner's groups first", async () => {
  await render();
  await click("Group with AI");
  const options = vi.mocked(autoGroupSkills).mock.calls[0][0];
  expect(options.skills.map((skill) => skill.name)).toEqual(["two", "three", "four"]);
  expect(options.existing?.map((group) => group.name)).toEqual(["Existing"]);
});
it.each(["Cancel", "Save groups"])("previews before explicit %s", async (action) => {
  await render();
  const existingId = listSkillGroups()[0].id;
  await click("Group with AI");
  expect(dialogText()).toContain("Adds to your group");
  expect(listSkillGroups()).toMatchObject([{ name: "Existing", skillNames: ["one"] }]);
  await click(action);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(listSkillGroups()).toMatchObject(
    action === "Cancel"
      ? [{ id: existingId, skillNames: ["one"] }]
      : [
          { id: existingId, skillNames: ["one", "two"] },
          { name: "Proposed", skillNames: ["three", "four"] },
        ],
  );
});
it("saves only the groups and skills the owner kept", async () => {
  await render();
  await click("Group with AI");
  await act(async () => named("Include Existing").click());
  await act(async () => named("Leave out three").click());
  expect(dialogText()).toContain("Stay ungrouped: two, three");
  await act(async () => named("Add back three").click());
  await act(async () => named("Leave out four").click());
  await click("Save groups");
  expect(listSkillGroups()).toMatchObject([
    { name: "Existing", skillNames: ["one"] },
    { name: "Proposed", skillNames: ["three"] },
  ]);
});
it("does not replace existing groups until the danger confirmation is approved", async () => {
  await render();
  await openAll();
  await click("Replace my groups");
  expect(document.body.textContent).toContain("Replace skill groups?");
  expect(listSkillGroups().map((group) => group.name)).toEqual(["Existing"]);
  await click("Replace groups");
  expect(listSkillGroups().map((group) => group.name)).toEqual(["Proposed"]);
});
it("keeps existing groups when the replace confirmation is cancelled", async () => {
  await render();
  await openAll();
  await click("Replace my groups");
  const cancels = [...document.querySelectorAll("button")].filter(
    (item) => item.textContent === "Cancel",
  );
  await act(async () => cancels[cancels.length - 1].click());
  expect(listSkillGroups().map((group) => group.name)).toEqual(["Existing"]);
  expect(named("Include Proposed")).not.toBeNull();
});
it("aborts generation and ignores its late proposal", async () => {
  await render();
  let resolve!: (value: []) => void;
  vi.mocked(autoGroupSkills).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await click("Group with AI");
  const signal = vi.mocked(autoGroupSkills).mock.calls[0][0].signal!;
  await click("Cancel");
  expect(signal.aborted).toBe(true);
  await act(async () => resolve([]));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(listSkillGroups().map((group) => group.name)).toEqual(["Existing"]);
});
it("keeps existing groups after a generation failure and allows retry", async () => {
  await render();
  vi.mocked(autoGroupSkills).mockRejectedValueOnce(new Error("Provider unavailable"));
  await click("Group with AI");
  expect(dialogText()).toContain("Could not group the skills.");
  expect(dialogText()).toContain("Provider unavailable");
  expect(dialogText()).not.toContain("Error: Provider unavailable");
  expect(listSkillGroups().map((group) => group.name)).toEqual(["Existing"]);
  await click("Try again");
  expect(named("Include Proposed")).not.toBeNull();
  expect(document.body.textContent).not.toContain("Provider unavailable");
});
