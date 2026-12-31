// @vitest-environment happy-dom
import { LOADING_DELAY_MS } from "../../../shared/hooks/useDelayedVisible";
import { act, createElement, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { SkillsPage } from "./SkillsPage";
import { RevealedSetting } from "../../../shared/ui/settings";
import { createSkillGroup, listSkillGroups } from "../index";
import { SettingsView } from "../../settings/ui/SettingsView";
import type { DiscoveredSkill } from "../../../platform/tauri/fs";
import { loadDisabledSkillPaths, saveDisabledSkillPaths } from "../model/skills";
import { clearMachineSkillsCache } from "../model/machineSkills";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
vi.mock("../../../shared/model/appConfirm", async () => {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  return {
    confirmInApp: (request: { title: string; message: string; confirmLabel: string }) =>
      ask(request.message, { title: request.title, okLabel: request.confirmLabel }),
  };
});
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isFullscreen: async () => false,
  }),
}));

const skills: DiscoveredSkill[] = [
  {
    name: "Project guide",
    description: "Project instructions",
    path: "D:/repo/.agents/skills/guide/SKILL.md",
    scope: "project",
    source: "agents",
  },
  {
    name: "Personal guide",
    description: "Personal instructions",
    path: "C:/Users/test/.agents/skills/guide/SKILL.md",
    scope: "user",
    source: "agents",
  },
  {
    name: "Other guide",
    description: "Harness instructions",
    path: "C:/Users/test/.claude/skills/guide/SKILL.md",
    scope: "user",
    source: "claude",
  },
];
const markdown =
  "---\nname: guide\n---\n\n# Full instructions\n\nRead **everything**.\n\nLast paragraph.\n";
let container: HTMLDivElement;
let root: Root;

function button(label: string, scope: ParentNode = document): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) =>
      item.getAttribute("aria-label") === label ||
      item.textContent === label ||
      item.querySelector("[data-skill-name]")?.textContent === label,
  );
  expect(found, `Button: ${label}`).toBeDefined();
  return found!;
}

/** The list rescans when the window regains focus; there is no manual refresh control. */
async function refocusWindow() {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
}

async function click(label: string) {
  const target = button(label);
  await act(async () => {
    target.focus();
    target.click();
  });
  return target;
}

/** Opens a list from the navigation by the name its row starts with. */
async function openList(name: string) {
  const row = Array.from(
    container.querySelectorAll<HTMLButtonElement>("nav [data-collection-row] button"),
  ).find((item) => item.textContent?.startsWith(name));
  expect(row, `List: ${name}`).toBeDefined();
  await act(async () => row!.click());
}

const shownSkills = () =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-skill-name]")).map(
    (item) => item.textContent,
  );

async function chooseFromMenu(trigger: string, item: string) {
  await click(trigger);
  const row = Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).find(
    (entry) => entry.textContent?.trim() === item,
  );
  expect(row, `Menu item: ${item}`).toBeDefined();
  await act(async () => row!.click());
}

// Skills open on the rendered Markdown; choosing Preview again is a no-op that keeps focus handling uniform.
async function openPreview(label: string) {
  const target = await click(label);
  const focused = document.activeElement as HTMLElement;
  await click("Preview");
  act(() => focused?.focus());
  return target;
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const inClient = (node: ReturnType<typeof createElement>) =>
  createElement(QueryClientProvider, { client: queryClient }, node);

async function render() {
  await act(async () => root.render(inClient(createElement(SkillsPage, { cwd: "D:/repo" }))));
}

it("keeps Advanced controls outside the single skill scroller", async () => {
  await render();
  const scroller = container.querySelector("[data-skill-list]")!;
  expect(container.querySelectorAll("[data-skill-list]")).toHaveLength(1);
  expect(scroller.querySelector("[data-continuous-list]")).toBeNull();
  expect(scroller.textContent).not.toContain("Skill folders");
  await chooseFromMenu("More", "Skill folders");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("D:/repo/.agents/skills");
  expect(dialog.textContent).not.toContain("Disabled skills stay on disk.");
  await act(async () =>
    dialog.querySelector<HTMLButtonElement>('button[aria-label="Help"]')!.click(),
  );
  expect(document.body.textContent).toContain("Disabled skills stay on disk.");
  expect(scroller.contains(dialog)).toBe(false);
  expect(button("Personal guide")).toBeDefined();
});

it("reveals skill folders from Settings search and keeps manual dismissal", async () => {
  const reveal = async (id: string | null, revealRequest = 0) => {
    await act(async () =>
      root.render(
        inClient(
          createElement(
            RevealedSetting.Provider,
            { value: id },
            createElement(SkillsPage, { cwd: "D:/repo", revealRequest }),
          ),
        ),
      ),
    );
  };
  await reveal(null);
  expect(document.querySelector('[data-setting-id="skill-folders"]')).toBeNull();
  await reveal("skill-folders");
  expect(
    document.querySelector('[role="dialog"] [data-setting-id="skill-folders"]'),
  ).not.toBeNull();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await reveal("skill-folders");
  expect(document.querySelector('[data-setting-id="skill-folders"]')).toBeNull();
  await reveal("skill-folders", 1);
  expect(
    document.querySelector('[role="dialog"] [data-setting-id="skill-folders"]'),
  ).not.toBeNull();
});

it("collapses skill groups without creating another scroll owner", async () => {
  await render();
  const personal = container.querySelector<HTMLButtonElement>(
    "[data-section-label] button[aria-controls]",
  )!;
  const group = document.getElementById(personal.getAttribute("aria-controls")!)!;
  expect(group.hidden).toBe(false);
  await act(async () => personal.click());
  expect(group.hidden).toBe(true);
  await act(async () => personal.click());
  expect(group.hidden).toBe(false);
});

it("unmounts collapsed group rows and remounts them on expand", async () => {
  await render();
  const personal = container.querySelector<HTMLButtonElement>(
    "[data-section-label] button[aria-controls]",
  )!;
  const group = document.getElementById(personal.getAttribute("aria-controls")!)!;
  const rows = group.querySelectorAll("[data-action-primary]").length;
  expect(rows).toBeGreaterThan(0);
  await act(async () => personal.click());
  expect(group.querySelectorAll("[data-action-primary]")).toHaveLength(0);
  await act(async () => personal.click());
  expect(group.querySelectorAll("[data-action-primary]")).toHaveLength(rows);
});

it("retains the shared list scroll position across navigation", async () => {
  await render();
  const list = container.querySelector<HTMLElement>("[data-skill-list]")!;
  await act(async () => {
    list.scrollTop = 420;
    list.dispatchEvent(new Event("scroll"));
  });
  await act(async () => root.render(null));
  await render();
  expect(container.querySelector<HTMLElement>("[data-skill-list]")!.scrollTop).toBe(420);
});

it("opens New skill as a dialog without copying the search text into the name", async () => {
  await render();
  const filter = container.querySelector<HTMLInputElement>('[aria-label="Filter skills"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "aawd");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await chooseFromMenu("New", "New skill");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector<HTMLInputElement>('input[placeholder="skill-name"]')?.value).toBe(
    "",
  );
  await click("Cancel");
  expect(document.querySelector("form")).toBeNull();
  expect(filter.value).toBe("aawd");
});

it("keeps policy explanations collapsed without changing owner restrictions", async () => {
  saveDisabledSkillPaths([skills[0].path]);
  await render();
  expect(document.querySelector('[data-setting-id="skill-folders"]')).toBeNull();
  expect(button("Project guide").closest("[data-off]")).not.toBeNull();
  await click("Project guide");
  expect(
    container
      .querySelector('[role="switch"][aria-label="Enable Project guide in bycoda"]')
      ?.getAttribute("aria-checked"),
  ).toBe("false");
  await chooseFromMenu("More", "Skill folders");
  expect(
    document.querySelector('[role="dialog"] [data-setting-id="skill-folders"]'),
  ).not.toBeNull();
  expect(vi.mocked(invoke).mock.calls.some(([method]) => method === "skill_policy_set")).toBe(
    false,
  );
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  resetRetainedState();
  clearMachineSkillsCache();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.mocked(invoke).mockReset();
  vi.mocked(ask).mockReset();
  vi.mocked(ask).mockResolvedValue(false);
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "skill_policy_get")
      return { disabledNames: [], disabledPaths: loadDisabledSkillPaths() };
    if (command === "list_skills") return skills;
    if (command === "read_text_file") return markdown;
    // No connected machines by default. The inventory is a module cache that keeps its list when
    // a read fails, so answering here drops machines an earlier test connected.
    if (command === "remote_machines") return [];
    throw new Error(`Unexpected command: ${command}`);
  });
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

describe("Settings skill preview", () => {
  it("persists owner restrictions before updating the toggle, and keeps it off when save fails", async () => {
    const named = { ...skills[0], name: "project-guide" };
    const policy = { disabledNames: [named.name], disabledPaths: [] as string[] };
    const savingPolicy = deferred<typeof policy>();
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "skill_policy_set") return savingPolicy.promise;
      if (command === "list_skills") return [named];
      return original(command, args);
    });
    await render();
    await click("project-guide");
    const toggle = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Enable project-guide in bycoda"]')!;
    await act(async () => toggle().click());
    expect(toggle().closest('[aria-busy="true"]')).not.toBeNull();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => savingPolicy.resolve(policy));
    expect(toggle().closest('[aria-busy="true"]')).toBeNull();
    expect(invoke).toHaveBeenCalledWith("skill_policy_set", {
      cwd: "",
      name: named.name,
      enabled: false,
    });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    vi.mocked(invoke).mockRejectedValueOnce(new Error("disk unavailable"));
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("disk unavailable");
  });
  function edit(text: string) {
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
  }

  it("opens on the preview and preserves drafts across selection and preview", async () => {
    await render();
    await click("Project guide");
    expect(container.querySelector('[aria-label="Skill instructions"]')).toBeNull();
    expect(button("Preview").getAttribute("aria-checked")).toBe("true");
    await click("Edit");
    edit("# Draft instructions");
    await click("Other guide");
    // A modified row announces its draft mark and reopens on the preview of that draft.
    await click("Project guide, Draft");
    expect(container.querySelector('[aria-label="Skill preview"] h1')?.textContent).toBe(
      "Draft instructions",
    );
    await click("Edit");
    expect(container.querySelector(".cm-content")?.textContent).toContain("Draft instructions");
    await click("Preview");
    expect(container.querySelector('[aria-label="Skill preview"] h1')?.textContent).toBe(
      "Draft instructions",
    );
    expect(button("Save").disabled).toBe(false);
    expect(invoke.mock.calls.some(([command]) => command === "write_text_file")).toBe(false);
  });

  it("saves the exact document once and confirms success", async () => {
    let disk = markdown;
    const pending = deferred<void>();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "list_skills") return skills;
      if (command === "read_text_file") return disk;
      if (command === "write_text_file") {
        await pending.promise;
        disk = (args as { content: string }).content;
        return;
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    await render();
    await click("Project guide");
    await click("Edit");
    edit("---\nname: guide\n---\n\n# Updated instructions\n");
    await click("Save");
    await click("Saving…");
    expect(invoke.mock.calls.filter(([command]) => command === "write_text_file")).toHaveLength(1);
    await act(async () => pending.resolve());
    expect(disk).toBe("---\nname: guide\n---\n\n# Updated instructions\n");
    expect(container.textContent).not.toContain("Skill saved.");
    expect(button("Saved").getAttribute("aria-disabled")).toBe("true");
    // Success shows on the Save control itself, not as a toast or a footer status.
    expect(container.querySelector("footer")).toBeNull();
    edit("# Another draft");
    expect(button("Save").disabled).toBe(false);
  });

  it.each(["disk changed", "write failed"])("keeps the draft when %s", async (failure) => {
    await render();
    await click("Project guide");
    await click("Edit");
    edit("# Keep this draft");
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "read_text_file")
        return failure === "disk changed" ? "# External change" : markdown;
      if (command === "write_text_file") throw new Error("Access denied");
      if (command === "list_skills") return skills;
      throw new Error(`Unexpected command: ${command}`);
    });
    await click("Save");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      failure === "disk changed" ? "changed on disk" : "Could not save the skill.",
    );
    if (failure !== "disk changed") {
      await click("Details: Could not save the skill.");
      expect(document.body.textContent).toContain("Access denied");
    }
    expect(container.querySelector(".cm-content")?.textContent).toContain("Keep this draft");
    expect(button("Save").disabled).toBe(false);
    if (failure === "disk changed")
      expect(invoke.mock.calls.some(([command]) => command === "write_text_file")).toBe(false);
  });
  it("does not delete a skill when confirmation is cancelled", async () => {
    await render();
    await click("Actions for Project guide");
    await click("Delete");
    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining("entire folder"),
      expect.objectContaining({
        title: "Delete Project guide from this computer?",
        okLabel: "Delete",
      }),
    );
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "skill_delete")).toBe(
      false,
    );
    expect(button("Project guide")).toBeDefined();
  });

  it("deletes after confirmation, closes its preview, clears hidden preferences and refreshes", async () => {
    let deleted = false;
    vi.mocked(ask).mockResolvedValue(true);
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "list_skills") return deleted ? skills.slice(1) : skills;
      if (command === "read_text_file") return markdown;
      if (command === "skill_delete") {
        deleted = true;
        return;
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    saveDisabledSkillPaths([skills[0].path, skills[1].path]);
    await render();
    await openPreview("Project guide");
    await click("Actions for Project guide");
    await click("Delete");
    expect(invoke).toHaveBeenCalledWith("skill_delete", {
      path: skills[0].path,
      cwd: "D:/repo",
    });
    expect(container.querySelector('[aria-label="Skill preview"]')).toBeNull();
    expect(document.querySelector('[role^="menuitem"]')).toBeNull();
    expect(loadDisabledSkillPaths()).toEqual([skills[1].path]);
  });

  it("retains a skill and reports deletion failure, preventing duplicate requests while busy", async () => {
    const pending = deferred<void>();
    vi.mocked(ask).mockResolvedValue(true);
    await render();
    vi.mocked(invoke).mockImplementationOnce(() => pending.promise);
    await click("Actions for Project guide");
    await click("Delete");
    await click("Actions for Project guide");
    expect(button("Delete").disabled).toBe(true);
    await click("Actions for Personal guide");
    await click("Delete");
    expect(
      vi.mocked(invoke).mock.calls.filter(([command]) => command === "skill_delete"),
    ).toHaveLength(1);
    await act(async () => pending.reject(new Error("Access denied")));
    expect(container.textContent).toContain("Could not delete Project guide.");
    expect(button("Project guide")).toBeDefined();
    await click("Actions for Project guide");
    expect(button("Delete").disabled).toBe(false);
  });
  it.each(["document", "error"])(
    "never shows the previous %s under a newly selected skill while its read is pending",
    async (previousState) => {
      const pending = deferred<string>();
      const frames: string[] = [];
      await act(async () =>
        root.render(
          createElement(
            Profiler,
            {
              id: "skill-preview",
              // Observe committed DOM before passive effects clear stale state.
              onRender: () => {
                const panel = container.querySelector('[aria-label="Skill preview"]');
                if (panel?.querySelector("h2")?.textContent === "Other guide") {
                  frames.push(panel.textContent ?? "");
                }
              },
            },
            inClient(createElement(SkillsPage, { cwd: "D:/repo" })),
          ),
        ),
      );
      if (previousState === "document") {
        vi.mocked(invoke).mockResolvedValueOnce("# Previous document");
      } else {
        vi.mocked(invoke).mockRejectedValueOnce(new Error("Previous read failed"));
      }
      await openPreview("Project guide");
      const previousText =
        previousState === "document" ? "Previous document" : "Could not read SKILL.md.";
      expect(container.querySelector('[aria-label="Skill preview"]')?.textContent).toContain(
        previousText,
      );
      if (previousState === "error") {
        await click("Details: Could not read SKILL.md.");
        expect(document.body.textContent).toContain("Previous read failed");
      }
      vi.mocked(invoke).mockImplementationOnce(() => pending.promise);
      await openPreview("Other guide");
      expect(document.body.textContent).not.toContain("Previous read failed");
      expect(frames.length).toBeGreaterThan(0);
      for (const frame of frames) {
        expect(frame).not.toContain(previousText);
      }
      await act(async () => pending.resolve("# Selected document"));
      expect(container.querySelector('[aria-label="Skill preview"] h1')?.textContent).toBe(
        "Selected document",
      );
    },
  );

  it.each(["Project guide"])("restores focus to %s after refreshing the list", async (label) => {
    await render();
    await click(label);
    const reload = deferred<DiscoveredSkill[]>();
    // Answer by command: a refocus also reads the connected computers.
    const base = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) =>
      command === "list_skills" ? reload.promise : base(command, args),
    );
    await refocusWindow();
    // The list stays mounted while it refreshes, so the opener can be kept or replaced.
    await act(async () => reload.resolve(skills));
    const replacement = button(label);
    await click("Close skill preview");
    expect(document.activeElement === replacement).toBe(true);
  });

  it("returns focus to the filter if the preview opener disappears after refresh", async () => {
    await render();
    await openPreview("Project guide");
    // Answer the refresh by command: the order of the surrounding Host reads is not the contract.
    const base = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) =>
      command === "list_skills" ? [skills[2]] : base(command, args),
    );
    await refocusWindow();
    await click("Close skill preview");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Filter skills");
  });

  it.each([
    { control: "Skill name", preview: true },
    ...["Project", "All projects", "Cancel", "Create"].flatMap((control) =>
      [true, false].map((preview) => ({ control, preview })),
    ),
  ])(
    "lets Escape cancel New skill from $control before closing Settings (preview: $preview)",
    async ({ control, preview }) => {
      const closeSettings = vi.fn();
      await act(async () =>
        root.render(
          inClient(
            createElement(SettingsView, {
              section: "skills",
              cwd: "D:/repo",
              sessions: [],
              onClose: closeSettings,
              onOpenSession: vi.fn(),
              onArchiveSession: vi.fn(),
              onDeleteSession: vi.fn(),
              onOpenWhatsNew: vi.fn(),
            }),
          ),
        ),
      );
      if (preview) await openPreview("Project guide");
      const previewPanel = container.querySelector('[aria-label="Skill preview"]');
      await chooseFromMenu("New", "New skill");
      expect((document.activeElement as HTMLInputElement | null)?.placeholder).toBe("skill-name");
      if (control !== "Skill name") {
        const input = document.querySelector<HTMLInputElement>('input[placeholder="skill-name"]')!;
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            input,
            "escape-test",
          );
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const target = Array.from(
          document.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
            "form button, form input[type=radio]",
          ),
        ).find(
          (item) =>
            item.textContent?.startsWith(control) ||
            item.closest("label")?.textContent?.startsWith(control),
        );
        expect(target, `Form control: ${control}`).toBeDefined();
        expect(target!.disabled).toBe(false);
        act(() => target!.focus());
        expect(document.activeElement).toBe(target);
      }
      const escape = () =>
        act(() =>
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
      escape();
      expect(document.querySelector("form")).toBeNull();
      expect(container.querySelector('[aria-label="Skill preview"]')).toBe(previewPanel);
      await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      expect(document.activeElement === button("New")).toBe(true);
      expect(closeSettings).not.toHaveBeenCalled();
      if (preview) {
        escape();
        expect(container.querySelector('[aria-label="Skill preview"]')).toBeNull();
        expect(document.activeElement === button("Project guide")).toBe(true);
        expect(closeSettings).not.toHaveBeenCalled();
      }
      escape();
      expect(closeSettings).toHaveBeenCalledOnce();
    },
  );

  it("separates YAML metadata from Markdown headings, renders tables, and preserves the original source", async () => {
    const source =
      "---\nname: guide\ndescription: |\n  Review the change.\n  Keep all metadata.\nallowed-tools:\n  - Read\n---\n\n# Instructions\n\n| Check | Result |\n| --- | --- |\n| Tests | Passed |\n";
    await render();
    vi.mocked(invoke).mockResolvedValueOnce(source);
    await openPreview("Project guide");
    const panel = container.querySelector('[aria-label="Skill preview"]')!;
    const metadata = panel.querySelector("details");
    expect(metadata).not.toBeNull();
    expect(metadata?.querySelector("summary")?.textContent).toBe("Skill metadata");
    expect(metadata?.textContent).toContain("allowed-tools:\n  - Read");
    expect(
      Array.from(panel.querySelectorAll("h1, h2, h3"), (heading) => heading.textContent),
    ).toEqual(["Project guide", "Instructions"]);
    expect(Array.from(panel.querySelectorAll("th"), (cell) => cell.textContent)).toEqual([
      "Check",
      "Result",
    ]);
    expect(Array.from(panel.querySelectorAll("td"), (cell) => cell.textContent)).toEqual([
      "Tests",
      "Passed",
    ]);
    await click("Edit");
    expect(
      EditorView.findFromDOM(panel.querySelector<HTMLElement>(".cm-editor")!)?.state.doc.toString(),
    ).toBe(source);
    await click("Preview");
  });

  it("opens an inline panel by name and switches skills without closing it", async () => {
    await render();
    const opener = await openPreview("Project guide");
    const panel = container.querySelector('[aria-label="Skill preview"]');
    expect(panel).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    await openPreview("Other guide");
    expect(container.querySelector('[aria-label="Skill preview"]')).toBe(panel);
    expect(button("Project guide").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button("Other guide"));
  });

  it.each(["preview", "page background"])(
    "Escape closes the preview before Settings from %s",
    async (focus) => {
      const closeSettings = vi.fn();
      await act(async () =>
        root.render(
          inClient(
            createElement(SettingsView, {
              section: "skills",
              cwd: "D:/repo",
              sessions: [],
              onClose: closeSettings,
              onOpenSession: vi.fn(),
              onArchiveSession: vi.fn(),
              onDeleteSession: vi.fn(),
              onOpenWhatsNew: vi.fn(),
            }),
          ),
        ),
      );
      await openPreview("Project guide");
      if (focus === "page background") {
        act(() => (document.activeElement as HTMLElement).blur());
        expect(document.activeElement).toBe(document.body);
      }
      act(() =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(document.querySelector('[aria-label="Skill preview"]')).toBeNull();
      expect(closeSettings).not.toHaveBeenCalled();
      expect(container.querySelector('[aria-label="Settings"]')).not.toBeNull();
      act(() =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(closeSettings).toHaveBeenCalledOnce();
    },
  );

  it("allows Tab to leave the preview and keeps the document keyboard-scrollable", async () => {
    await render();
    await openPreview("Project guide");
    const close = button("Close skill preview");
    const preview = document.querySelector<HTMLElement>('[aria-label="Markdown preview"]');
    expect(preview?.tabIndex).toBe(0);
    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => close.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(false);
    await openPreview("Other guide");
    expect(document.activeElement).toBe(button("Other guide"));
    await click("Edit");
    // The editor is a contenteditable surface, so it is focusable and scrolls with the keyboard.
    expect(
      document.querySelector<HTMLElement>(".cm-content")?.getAttribute("contenteditable"),
    ).toBe("true");
    await click("Preview");
  });

  it.each(["Close skill preview", "Escape"])(
    "closes with %s, restores opener focus and preserves the filter",
    async (action) => {
      await render();
      const filter = container.querySelector<HTMLInputElement>('[aria-label="Filter skills"]')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          filter,
          "project",
        );
        filter.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const opener = await openPreview("Project guide");
      expect(document.activeElement).toBe(button("Close skill preview"));
      if (action === "Close skill preview") await click("Close skill preview");
      else
        act(() =>
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
      expect(document.querySelector('[aria-label="Skill preview"]')).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(filter.value).toBe("project");
      expect(container.querySelector('[aria-label="Other guide"]')).toBeNull();
    },
  );

  it.each([new Error("File not found"), "Permission denied"])(
    "shows a readable error and can open another skill after %s",
    async (error) => {
      await render();
      vi.mocked(invoke).mockRejectedValueOnce(error);
      await openPreview("Project guide");
      const alert = document.querySelector('[aria-label="Skill preview"] [role="alert"]');
      expect(alert?.textContent).toContain("Could not read SKILL.md");
      // The raw cause is behind Details, not in the headline (#582).
      expect(alert?.textContent).not.toContain(error instanceof Error ? error.message : error);
      expect(document.querySelector('[role="status"]')).toBeNull();
      await click("Close skill preview");
      await openPreview("Other guide");
      expect(document.querySelector('[aria-label="Skill preview"] [role="alert"]')).toBeNull();
      expect(document.querySelector('[aria-label="Skill preview"] h1')?.textContent).toBe(
        "Full instructions",
      );
    },
  );

  it.each(["resolves", "rejects"])(
    "keeps the current skill when a previous read %s after switching",
    async (outcome) => {
      const previous = deferred<string>();
      const current = deferred<string>();
      await render();
      vi.mocked(invoke).mockImplementationOnce(() => previous.promise);
      await openPreview("Project guide");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, LOADING_DELAY_MS + 50));
      });
      expect(document.querySelector('[role="status"]')?.getAttribute("aria-label")).toContain(
        "Loading skill",
      );
      vi.mocked(invoke).mockImplementationOnce(() => current.promise);
      await openPreview("Other guide");
      await act(async () => current.resolve("# Current instructions"));
      expect(document.querySelector('[aria-label="Skill preview"] h1')?.textContent).toBe(
        "Current instructions",
      );
      await act(async () => {
        if (outcome === "resolves") previous.resolve("# Old instructions");
        else previous.reject(new Error("Old read failed"));
      });
      expect(document.querySelector('[aria-label="Skill preview"] h1')?.textContent).toBe(
        "Current instructions",
      );
      expect(document.querySelector('[aria-label="Skill preview"]')?.textContent).not.toContain(
        "Old instructions",
      );
      expect(document.querySelector('[aria-label="Skill preview"] [role="alert"]')).toBeNull();
    },
  );

  it("opens project and harness skills by name", async () => {
    await render();
    for (const skill of [skills[0], skills[2]]) {
      await click(skill.name);
      expect(invoke).toHaveBeenCalledWith("read_text_file", {
        path: skill.path,
      });
      await click("Close skill preview");
    }
  });

  it("opens a disabled personal skill by name and shows the full Markdown and source without changing its preference", async () => {
    saveDisabledSkillPaths([skills[1].path]);
    await render();
    await openPreview("Personal guide");

    const dialog = document.querySelector('[aria-label="Skill preview"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector("h1")?.textContent).toBe("Full instructions");
    expect(dialog.textContent).toContain("Read everything.");
    expect(dialog.textContent).toContain("Last paragraph.");
    expect(invoke).toHaveBeenCalledWith("read_text_file", {
      path: skills[1].path,
    });
    await click("Edit");
    expect(
      EditorView.findFromDOM(
        dialog.querySelector<HTMLElement>(".cm-editor")!,
      )?.state.doc.toString(),
    ).toBe(markdown);
    expect(button("Edit").getAttribute("aria-checked")).toBe("true");
    expect(loadDisabledSkillPaths()).toEqual([skills[1].path]);
    expect(
      container
        .querySelector('[aria-label="Enable Personal guide in bycoda"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");
    await click("Actions for Personal guide");
    expect(button("Copy path")).toBeDefined();
    expect(button("Reveal in file manager")).toBeDefined();
  });
});

describe("Skills on connected machines", () => {
  const macSkills: DiscoveredSkill[] = [
    {
      name: "mac-notes",
      description: "Notes from the Mac",
      path: "/Users/me/.agents/skills/notes/SKILL.md",
      scope: "user",
      source: "agents",
    },
    {
      name: "kit:plan",
      description: "A plugin skill",
      path: "/Users/me/.claude/plugins/kit/skills/plan/SKILL.md",
      scope: "user",
      source: "claude",
    },
  ];
  const machine = (id: string, name: string) => ({
    id: `machine-${id}`,
    name,
    endpoint: `http://${id}.example`,
    environmentId: `env-${id}`,
  });
  const b64 = (text: string) => btoa(text);
  let hostCalls: {
    machineId: string;
    command: string;
    args: Record<string, unknown>;
  }[];

  /** The desktop's own commands plus a `workspace.run` per machine. */
  function connect(
    machines: ReturnType<typeof machine>[],
    host: (
      environmentId: string,
      command: string,
      args: Record<string, unknown>,
    ) => unknown | Promise<unknown>,
  ) {
    hostCalls = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "skill_policy_get")
        return { disabledNames: [], disabledPaths: loadDisabledSkillPaths() };
      const input = (args ?? {}) as Record<string, unknown>;
      if (command === "remote_machines") return machines;
      if (command === "list_skills") return [skills[1]];
      if (command === "skill_import") return "C:/Users/test/.agents/skills/mac-notes/SKILL.md";
      if (command === "remote_request") {
        const found = machines.find((entry) => entry.id === input.machineId)!;
        const params = input.params as {
          command: string;
          args: Record<string, unknown>;
        };
        hostCalls.push({
          machineId: found.id,
          command: params.command,
          args: params.args,
        });
        return host(found.environmentId, params.command, params.args);
      }
      throw new Error(`Unexpected command: ${command}`);
    });
  }

  async function renderLocalProject() {
    await act(async () => root.render(inClient(createElement(SkillsPage, { cwd: "D:/repo" }))));
    await act(async () => {});
    await act(async () => {});
  }

  it("deletes a personal remote skill on its machine and protects plugin rows", async () => {
    let deleted = false;
    connect([machine("mac", "Mac mini")], (_environment, command) => {
      if (command === "list_skills") return deleted ? macSkills.slice(1) : macSkills;
      if (command === "skill_delete") {
        deleted = true;
        return;
      }
      throw new Error(`Unexpected host command: ${command}`);
    });
    vi.mocked(ask).mockResolvedValue(true);
    await renderLocalProject();
    await click("Actions for kit:plan");
    expect(
      Array.from(document.querySelectorAll('[role^="menuitem"]')).some(
        (item) => item.textContent?.trim() === "Delete",
      ),
    ).toBe(false);
    await click("Actions for mac-notes");
    await click("Delete");
    expect(hostCalls).toContainEqual({
      machineId: "machine-mac",
      command: "skill_delete",
      args: { path: macSkills[0].path, cwd: "" },
    });
    expect(document.querySelector('[role^="menuitem"]')).toBeNull();
    expect(container.textContent).toContain("kit:plan");
  });

  async function machinesTab(name: string) {
    await click(name);
    await act(async () => {});
    await click("Computers");
    return container.querySelector<HTMLElement>('[aria-label="Computers"]')!;
  }

  it("merges machines into one list with presence marks while the open project is local", async () => {
    connect([machine("mac", "Mac mini")], () => macSkills);
    await renderLocalProject();

    expect(hostCalls).toContainEqual(
      expect.objectContaining({ command: "list_skills", args: { cwd: "", withStatus: true } }),
    );
    const text = container.textContent ?? "";
    expect(text).toContain("mac-notes");
    expect(text).toContain("kit:plan");
    expect(text).toContain("Personal guide");
    // All three are personal skills: one group, one list.
    expect(container.querySelectorAll("[data-skill-list]")).toHaveLength(1);

    // One column per machine, headed by its name; each cell shows ✓ or a copy action.
    expect(container.textContent).toContain("This PC");
    expect(container.textContent).toContain("Mac mini");
    const row = (name: string) => button(name).closest<HTMLElement>("[aria-busy]")!;
    expect(
      row("Personal guide").querySelector('[role="img"][aria-label="On This computer"]'),
    ).not.toBeNull();
    expect(button("Copy Personal guide to Mac mini").querySelector("svg")).not.toBeNull();
    expect(row("mac-notes").querySelector('[role="img"][aria-label="On Mac mini"]')).not.toBeNull();
    expect(button("Copy mac-notes to This computer")).toBeDefined();
    // A plugin skill belongs to its plugin: its missing cell offers nothing.
    expect(container.querySelector('[aria-label="Copy kit:plan to This computer"]')).toBeNull();
    expect(
      row("kit:plan").querySelector('[role="img"][aria-label="Missing on This computer"]'),
    ).not.toBeNull();
    const panel = await machinesTab("Personal guide");
    const inspector = panel.closest('[role="complementary"]')!;
    expect(inspector.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(panel.querySelector('[role="switch"][aria-checked="true"]')).not.toBeNull();
    expect(panel.textContent).not.toContain("Enabled");
    expect(panel.textContent).toContain("Not installed");
    expect(panel.querySelector('[aria-label="Copy Personal guide to Mac mini"]')).toBeNull();
  });

  it("lists the open remote project's skills and offers each other machine a copy", async () => {
    const { rememberRemoteProject } = await import("../../connections/model/remoteProjects");
    const project = rememberRemoteProject("env-mac", {
      id: "p1",
      cwd: "/Users/me/shop",
      name: "shop",
    });
    connect([machine("mac", "Mac mini"), machine("pc", "Office PC")], (env, _command, args) =>
      env === "env-mac"
        ? [
            ...macSkills,
            {
              name: "shop-deploy",
              description: "Deploys the shop",
              path: "/Users/me/shop/.agents/skills/deploy/SKILL.md",
              scope: "project",
              source: "agents",
            },
          ]
        : (expect(args.cwd).toBe(""), []),
    );
    await act(async () => root.render(inClient(createElement(SkillsPage, { cwd: project.key }))));
    await act(async () => {});
    await act(async () => {});

    expect(hostCalls.find((call) => call.machineId === "machine-mac")?.args).toEqual({
      cwd: "/Users/me/shop",
      withStatus: true,
    });
    expect(container.textContent).toContain("shop-deploy");
    // Missing on two machines: each machine's column offers its own copy.
    expect(button("Copy shop-deploy to This computer")).toBeDefined();
    expect(button("Copy shop-deploy to Office PC")).toBeDefined();
    expect(container.querySelector('[aria-label="Copy shop-deploy to Mac mini"]')).toBeNull();
    const panel = await machinesTab("shop-deploy");
    expect(panel.textContent).toContain("Office PC");
  });

  it("opens a machine's skill by asking that machine for its SKILL.md", async () => {
    connect([machine("mac", "Mac mini")], (_env, command) =>
      command === "list_skills"
        ? macSkills
        : {
            name: "notes",
            files: [{ path: "SKILL.md", data: b64("# Mac notes\n\nRemote body.") }],
          },
    );
    await renderLocalProject();
    await click("mac-notes");
    await act(async () => {});

    expect(hostCalls.at(-1)).toMatchObject({
      command: "skill_export",
      args: { path: "/Users/me/.agents/skills/notes/SKILL.md", cwd: "" },
    });
    const panel = container.querySelector('[aria-label="Skill preview"]')!;
    expect(panel.textContent).toContain("Mac mini");
    expect(panel.textContent).toContain("Remote body.");
  });

  it("transfers a machine's skill to this computer from its row", async () => {
    connect([machine("mac", "Mac mini")], (_env, command) =>
      command === "list_skills"
        ? macSkills
        : { name: "notes", files: [{ path: "SKILL.md", data: b64("# Mac notes") }] },
    );
    await renderLocalProject();
    await click("Copy mac-notes to This computer");
    await act(async () => {});

    expect(hostCalls.some((call) => call.command === "skill_export")).toBe(true);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("skill_import", {
      cwd: "",
      name: "notes",
      files: [{ path: "SKILL.md", data: b64("# Mac notes") }],
      overwrite: false,
    });
  });

  it("asks before replacing an existing skill, wording the whole dialog in the interface language", async () => {
    connect([machine("mac", "Mac mini")], (_env, command) =>
      command === "list_skills"
        ? macSkills
        : { name: "notes", files: [{ path: "SKILL.md", data: b64("# Mac notes") }] },
    );
    const connected = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "skill_import" && !(args as { overwrite: boolean }).overwrite)
        throw new Error("SKILL_EXISTS:notes");
      return connected(command, args);
    });
    await renderLocalProject();
    await click("Copy mac-notes to This computer");
    await act(async () => {});

    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining("notes"),
      expect.objectContaining({ title: "Replace skill?", okLabel: "Replace" }),
    );
  });

  it("explains an outdated host in its own alert only", async () => {
    connect([machine("mac", "Mac mini"), machine("old", "Old box")], (env, command) => {
      if (env === "env-old") throw "Host rejected request: Invalid workspace path";
      // A current host answers its skill policy too; only the outdated one fails.
      if (command === "skill_policy_get") return { disabledNames: [], disabledPaths: [] };
      return command === "list_skills" ? macSkills : [];
    });
    await renderLocalProject();

    const alerts = Array.from(
      container.querySelectorAll('[role="alert"]'),
      (item) => item.textContent,
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("needs updating");
    expect(alerts[0]).not.toContain("Mac mini");
    expect(container.textContent).toContain("mac-notes");
  });

  it("says when a machine cannot be reached", async () => {
    connect([machine("mac", "Mac mini")], () => {
      throw "Machine is unreachable";
    });
    await renderLocalProject();
    expect(container.textContent).toContain("Couldn't reach Mac mini.");
    expect(container.textContent).toContain("Personal guide");
  });
});

it("hides the cloud action when every connected machine already has the skill", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const input = (args ?? {}) as Record<string, unknown>;
    if (command === "skill_policy_get") return { disabledNames: [], disabledPaths: [] };
    if (command === "remote_machines")
      return [
        {
          id: "machine-mac",
          name: "Mac mini",
          endpoint: "http://mac.example",
          environmentId: "env-mac",
        },
      ];
    if (command === "list_skills") return [skills[1]];
    if (command === "remote_request") {
      const params = input.params as { command: string };
      if (params.command === "skill_policy_get") return { disabledNames: [], disabledPaths: [] };
      return [{ ...skills[1], path: "/Users/me/.agents/skills/guide/SKILL.md" }];
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await act(async () => {});
  await act(async () => {});
  expect(button("Personal guide")).toBeDefined();
  expect(container.querySelector('[role="img"][aria-label="On This computer"]')).not.toBeNull();
  expect(container.querySelector('[role="img"][aria-label="On Mac mini"]')).not.toBeNull();
  expect(container.querySelector('[aria-label^="Copy Personal guide"]')).toBeNull();
});

it("disables and re-enables a skill from its row switch without opening it", async () => {
  let disabledNames: string[] = [];
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "skill_policy_set") {
      const input = args as { name: string; enabled: boolean };
      disabledNames = input.enabled
        ? disabledNames.filter((name) => name !== input.name)
        : [...disabledNames, input.name];
      return { disabledNames, disabledPaths: [] };
    }
    if (command === "list_skills") return [{ ...skills[1], name: "personal-guide" }];
    return original(command, args);
  });
  await render();
  const toggle = () =>
    container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Enable personal-guide"]',
    )!;
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle().click());
  expect(invoke).toHaveBeenCalledWith("skill_policy_set", {
    cwd: "",
    name: "personal-guide",
    enabled: false,
  });
  expect(button("personal-guide").closest("[data-off]")).not.toBeNull();
  expect(container.querySelector('[aria-label="Skill preview"]')).toBeNull();
  await act(async () => toggle().click());
  expect(button("personal-guide").closest("[data-off]")).toBeNull();
  // On/off lives on the row; the actions menu keeps only the file actions.
  await click("Actions for personal-guide");
  expect(
    Array.from(document.querySelectorAll('[role^="menuitem"]')).map((item) =>
      item.textContent?.trim(),
    ),
  ).toEqual(["Copy path", "Reveal in file manager", "Delete"]);
});

it("filters the list with status chips and the navigation, no search needed", async () => {
  saveDisabledSkillPaths([skills[0].path]);
  createSkillGroup({ name: "Writing", skillNames: ["Personal guide"] });
  await render();
  expect(shownSkills()).toEqual(["Project guide", "Personal guide", "Other guide"]);
  await click("Off, 1");
  expect(shownSkills()).toEqual(["Project guide"]);
  await click("Enabled, 2");
  expect(shownSkills()).toEqual(["Personal guide", "Other guide"]);
  // Another list opens complete: the status filter stays behind.
  await openList("Ungrouped");
  expect(shownSkills()).toEqual(["Project guide", "Other guide"]);
  await openList("Writing");
  expect(shownSkills()).toEqual(["Personal guide"]);
});

it("focuses the search with Mod+K from the list, leaving an open preview", async () => {
  await render();
  await openPreview("Project guide");
  await act(async () => {
    button("Close skill preview").dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
  expect(container.querySelector('[aria-label="Skill preview"]')).toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Filter skills");
});

it("switches a skill on the computer whose list is open, not on this one", async () => {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "skill_policy_get") return { disabledNames: [], disabledPaths: [] };
    if (command === "remote_machines")
      return [
        {
          id: "machine-mac",
          name: "Mac mini",
          endpoint: "http://mac.example",
          environmentId: "env-mac",
        },
      ];
    if (command === "list_skills") return [skills[1]];
    if (command === "remote_request") {
      const params = (args as { params: (typeof calls)[number] }).params;
      calls.push(params);
      if (params.command === "skill_policy_set") throw new Error("Policy is read-only");
      if (params.command === "skill_policy_get") return { disabledNames: [], disabledPaths: [] };
      return [{ ...skills[1], path: "/Users/me/.agents/skills/guide/SKILL.md" }];
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  createSkillGroup({ name: "Writing", skillNames: ["Personal guide"] });
  await render();
  await act(async () => {});
  await act(async () => {});
  await openList("Mac mini");
  // One computer's list compares nothing, so it has no computer columns.
  expect(container.querySelector('[role="img"][aria-label="On Mac mini"]')).toBeNull();
  await click("Enable Personal guide");
  expect(calls).toContainEqual(expect.objectContaining({ command: "skill_policy_set" }));
  expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "skill_policy_set")).toBe(false);
  // The unsaved switch stays reported after leaving for a list that hides that computer's news.
  await openList("Writing");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not save the skill preference.",
  );
});

it("assigns a skill to groups from the row in one click and starts a group from it", async () => {
  const group = createSkillGroup({ name: "Writing", skillNames: [] });
  createSkillGroup({ name: "Review", skillNames: [] });
  await render();
  const row = button("Project guide").closest<HTMLElement>("[data-action-host]")!;
  await act(async () => button("Add to group", row).click());
  await act(async () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
      .find((item) => item.textContent?.trim() === "Writing")!
      .click(),
  );
  expect(listSkillGroups().find((item) => item.id === group.id)?.skillNames).toEqual([
    "Project guide",
  ]);
  // The checklist stays open so a second group is one more click.
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(button("Group: Writing", row).textContent).toBe("Writing");
  await act(async () => button("Group: Writing", row).click());
  await act(async () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
      .find((item) => item.textContent?.trim() === "New group…")!
      .click(),
  );
  const name = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(name, "Design");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Save");
  // The new group holds the row's skill and the list stays in view.
  expect(listSkillGroups().find((item) => item.name === "Design")?.skillNames).toEqual([
    "Project guide",
  ]);
  expect(button("Group: Writing, Design", row)).toBeDefined();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

function checkbox(label: string): HTMLInputElement {
  const found = Array.from(
    document.querySelectorAll<HTMLInputElement>("input[type=checkbox]"),
  ).find((input) => input.closest("label")?.textContent?.startsWith(label));
  expect(found, `Checkbox: ${label}`).toBeDefined();
  return found!;
}

it("edits group membership in bulk from the group's list, keeping missing members", async () => {
  const group = createSkillGroup({ name: "Writing", skillNames: ["Project guide", "Gone"] });
  await render();
  await openList("Writing");
  expect(shownSkills()).toEqual(["Project guide"]);
  expect(container.textContent).toContain("Type /group-writing in a message to use this group.");
  expect(container.textContent).toContain("No longer installed: Gone");
  await click("Choose skills");
  expect(checkbox("Project guide").checked).toBe(true);
  await act(async () => checkbox("Select all").click());
  const all = listSkillGroups().find((item) => item.id === group.id)!.skillNames;
  expect(all.slice(0, 2)).toEqual(["Project guide", "Gone"]);
  expect(all.length).toBeGreaterThan(2);
  await act(async () => checkbox("Select all").click());
  expect(listSkillGroups().find((item) => item.id === group.id)?.skillNames).toEqual(["Gone"]);
  await act(async () => checkbox("Project guide").click());
  expect(listSkillGroups().find((item) => item.id === group.id)?.skillNames).toEqual([
    "Gone",
    "Project guide",
  ]);
  // Under a membership filter, a toggled row stays put until the filter changes.
  await click("In group");
  await act(async () => checkbox("Project guide").click());
  expect(checkbox("Project guide").checked).toBe(false);
  await click("Done");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click("Remove missing");
  expect(listSkillGroups().find((item) => item.id === group.id)?.skillNames).toEqual([]);
  expect(container.textContent).toContain("No skills in this group yet.");
});

it("takes one skill out of the open group from its row menu", async () => {
  createSkillGroup({ name: "Writing", skillNames: ["Project guide", "Personal guide"] });
  await render();
  await openList("Writing");
  await chooseFromMenu("Actions for Project guide", "Remove from group");
  expect(listSkillGroups()[0].skillNames).toEqual(["Personal guide"]);
  expect(shownSkills()).toEqual(["Personal guide"]);
});

it("opens a new group in the membership editor", async () => {
  await render();
  await click("New group");
  const name = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(name, "Design");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Save");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Choose skills for Design",
  );
  await act(async () => checkbox("Project guide").click());
  expect(listSkillGroups()[0].skillNames).toEqual(["Project guide"]);
});

it("clears a source filter together with the search from the filtered empty state", async () => {
  await render();
  await chooseFromMenu("All sources", "Claude Code");
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Filter skills"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      "Personal",
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.textContent).toContain("No matching skills");
  await click("Clear filters");
  expect(button("Personal guide")).toBeDefined();
  expect(button("All sources")).toBeDefined();
});
