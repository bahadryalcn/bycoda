// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectRail } from "./ProjectRail";
import { savePinnedProjects } from "../../features/projects/model/recents";
import { OPEN_PROJECT_CHANGES_EVENT } from "../../features/projects/model/groupGit";
import { OPEN_CODE_WORKSPACE_EVENT } from "../../features/projects/model/codeWorkspace";
import { OPEN_REMOTE_PROJECT_EVENT } from "../../features/connections/model/connections";
import { CLONE_REPOSITORY_EVENT } from "../../features/projects/model/cloneRepository";
import { applyRemoteGroupRecords } from "../../features/sync/model/syncGroups";
import { applyRemoteProjectRecords } from "../../features/sync/model/syncProjects";
import { dismissProjectIds } from "../../features/sync/model/syncAutoAdded";
import { setRemoteOpenTargets } from "../../features/sync/model/syncRemoteProjects";
import {
  loadProjectGroups,
  saveProjectGroups,
  saveProjectGroupAssignments,
} from "../../features/projects/model/projectGroups";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async () => undefined),
}));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: () => null,
  useProjectsDiffStats: () => [],
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("./SidebarAccountFooter", () => ({
  SidebarAccountFooter: ({ compact }: { compact?: boolean }) =>
    compact ? null : createElement("div", { "data-github-prompt": true }),
}));
vi.mock("../../features/projects/model/projectData", () => ({
  projectSessionCount: vi.fn(async () => 0),
}));

let host: HTMLDivElement;
let root: Root;
const select = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  select.mockClear();
  saveProjectGroups([
    {
      id: "wallet",
      name: "Wallet",
      collapsed: false,
      workspaceFile: "G:/wallet/wallet.code-workspace",
    },
  ]);
  saveProjectGroupAssignments({ "g:/wallet/api": "wallet", "g:/wallet/mobile": "wallet" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = async (cwd = "G:/wallet/api", paths = ["G:/wallet/api", "G:/wallet/mobile"]) =>
  act(async () =>
    root.render(
      createElement(ProjectRail, {
        cwd,
        recents: paths.map((path) => ({ path, openedAt: 1 })),
        onSelectProject: select,
        onOpenProject: vi.fn(),
        onRemoveProject: vi.fn(),
      }),
    ),
  );
const workspaceButton = () =>
  host.querySelector<HTMLButtonElement>('button[aria-label="Open Wallet"]')!;

it("keeps an unavailable remote project within its synced workspace group", async () => {
  saveProjectGroups([]);
  const projectId = "loc:windows:g:/wallet/mobile";
  const rootId = "loc:windows:g:/wallet";
  const records = [
    { table: "group", id: "team", rev: 1, value: { id: "team", name: "Firisbe" } },
    { table: "group", id: "wallet", rev: 2, value: { id: "wallet", name: "Wallet" } },
    {
      table: "workspaceLayout",
      id: "wallet",
      rev: 3,
      value: { rootProjectId: rootId, includesRoot: false },
    },
    {
      table: "projectPath",
      id: projectId,
      rev: 4,
      value: { projectId, path: "G:/wallet/mobile", hostEnvironmentId: "windows", archived: false },
    },
    { table: "assignment", id: projectId, rev: 5, value: { projectId, groupId: "wallet" } },
    { table: "assignment", id: rootId, rev: 6, value: { projectId: rootId, groupId: "team" } },
  ] as const;
  applyRemoteProjectRecords("fixture", records);
  applyRemoteGroupRecords("fixture", records);
  const open = vi.fn();
  await act(async () =>
    root.render(
      createElement(ProjectRail, {
        cwd: "~",
        recents: [],
        onSelectProject: select,
        onOpenProject: vi.fn(),
        onOpenSyncedProject: open,
      }),
    ),
  );
  const row = host.querySelector<HTMLButtonElement>(
    '[data-project-group="team"] [data-project-group="wallet"] button[data-remote-project-id]',
  )!;
  expect(row?.getAttribute("data-remote-project-id")).toBe(projectId);
  await act(async () => row.click());
  expect(open).toHaveBeenCalledWith(projectId, "mobile");
});

it("opens a synced workspace on its own computer when its root is not on this rail", async () => {
  saveProjectGroups([]);
  const rootId = "loc:windows:g:/wallet";
  const records = [
    { table: "group", id: "wallet", rev: 1, value: { id: "wallet", name: "Wallet" } },
    {
      table: "workspaceLayout",
      id: "wallet",
      rev: 2,
      value: { rootProjectId: rootId, includesRoot: false },
    },
    {
      table: "projectPath",
      id: rootId,
      rev: 3,
      value: {
        projectId: rootId,
        path: "G:/wallet",
        hostEnvironmentId: "windows",
        archived: false,
      },
    },
  ] as const;
  applyRemoteProjectRecords("fixture", records);
  applyRemoteGroupRecords("fixture", records);
  dismissProjectIds([rootId]);
  const open = vi.fn();
  const mount = () =>
    act(async () =>
      root.render(
        createElement(ProjectRail, {
          cwd: "~",
          recents: [],
          onSelectProject: select,
          onOpenProject: vi.fn(),
          onOpenSyncedProject: open,
        }),
      ),
    );
  try {
    // Its computer is not connected here: the name only opens and closes the group.
    await mount();
    expect(workspaceButton()).toBeNull();
    await act(async () =>
      setRemoteOpenTargets([
        { environmentId: "windows", name: "Windows PC", request: async () => undefined },
      ]),
    );
    await act(async () => workspaceButton().click());
    expect(open).toHaveBeenCalledWith(rootId, "Wallet");
    expect(select).not.toHaveBeenCalled();
    expect(loadProjectGroups()[0].collapsed).toBe(false);
  } finally {
    await act(async () => setRemoteOpenTargets([]));
  }
});

it.each(["panel", "navigator"] as const)(
  "opens the No project list from the %s",
  async (presentation) => {
    const onOpenNoProject = vi.fn();
    await act(async () =>
      root.render(
        createElement(ProjectRail, {
          presentation,
          cwd: "~",
          recents: [],
          onSelectProject: select,
          onOpenProject: vi.fn(),
          onOpenNoProject,
        }),
      ),
    );
    const row = host.querySelector<HTMLButtonElement>('button[aria-label="Standalone chats"]')!;
    expect(row.getAttribute("aria-current")).toBe("page");
    await act(async () => row.click());
    expect(onOpenNoProject).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
  },
);

it("keeps application chrome on the panel and removes it from the project navigator", async () => {
  await render();
  expect(host.querySelector('[aria-label="Workspace tools"]')).not.toBeNull();
  expect(host.querySelector("[data-github-prompt]")).not.toBeNull();
  expect(host.querySelector('[aria-label="Resize project sidebar"]')).not.toBeNull();

  await act(async () =>
    root.render(
      createElement(ProjectRail, {
        presentation: "navigator",
        cwd: "G:/wallet/api",
        recents: ["G:/wallet/api", "G:/wallet/mobile"].map((path) => ({ path, openedAt: 1 })),
        onSelectProject: select,
        onOpenProject: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('[aria-label="Workspace tools"]')).toBeNull();
  expect(host.querySelector("[data-github-prompt]")).toBeNull();
  expect(host.querySelector('[aria-label="Resize project sidebar"]')).toBeNull();
  expect(host.querySelector('[data-side-pane="rail"] > [data-tauri-drag-region]')).toBeNull();
  expect(host.querySelector('button[aria-label="New project group"]')).not.toBeNull();
  expect(host.querySelector('button[aria-label="Open project"]')).not.toBeNull();

  const group = host.querySelector<HTMLButtonElement>('button[aria-label="Wallet, 2 projects"]')!;
  await act(async () => group.click());
  expect(loadProjectGroups()[0].collapsed).toBe(true);
  await act(async () => group.click());
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-project-path="G:/wallet/mobile"] button')!.click(),
  );
  expect(select).toHaveBeenLastCalledWith("G:/wallet/mobile");
});

it("opens Servers from the rail tools without a project", async () => {
  const onOpenServers = vi.fn();
  await act(async () =>
    root.render(
      createElement(ProjectRail, {
        cwd: "",
        recents: [],
        onSelectProject: select,
        onOpenProject: vi.fn(),
        onOpenServers,
        serversActive: true,
      }),
    ),
  );
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="Servers"]')];
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0]!.click());
  expect(onOpenServers).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
});

it("selects the workspace root through normal project navigation without opening a modal", async () => {
  await render();
  // The root path rides in the shared tooltip, not a native title.
  expect(workspaceButton().title).toBe("");
  // The linked-workspace marker is an icon with an accessible name, not visible caption text.
  expect(host.querySelector('[role="img"][aria-label="Workspace"]')).not.toBeNull();
  await act(async () => workspaceButton().click());
  expect(select).toHaveBeenCalledWith("G:/wallet");
  expect(loadProjectGroups()[0].collapsed).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await render("G:/wallet");
  expect(workspaceButton().getAttribute("aria-current")).toBe("page");
});

it("keeps expansion and child-project selection separate from workspace navigation", async () => {
  await render();
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Wallet, 2 projects"]')!;
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(select).not.toHaveBeenCalled();
  await act(async () => workspaceButton().click());
  expect(select).toHaveBeenLastCalledWith("G:/wallet");
  expect(loadProjectGroups()[0].collapsed).toBe(true);
  await act(async () => toggle.click());
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-project-path="G:/wallet/mobile"] button')!.click(),
  );
  expect(select).toHaveBeenLastCalledWith("G:/wallet/mobile");
});

it("represents the root once even when it is recent or pinned", async () => {
  savePinnedProjects(["G:/wallet", "G:/wallet/mobile"]);
  await render("g:/WALLET/", ["G:/wallet", "G:/wallet/api", "G:/wallet/mobile"]);
  expect(workspaceButton().getAttribute("aria-current")).toBe("page");
  expect(host.querySelector('[data-project-path="G:/wallet"]')).toBeNull();
  expect(host.querySelector('[data-project-path="G:/wallet/api"]')).not.toBeNull();
  expect(host.querySelector('[data-project-path="G:/wallet/mobile"]')).not.toBeNull();
});

it("keeps declared root and nested projects visible after moving the workspace into a parent", async () => {
  saveProjectGroups([
    { id: "team", name: "Team", collapsed: false },
    {
      id: "wallet",
      name: "Wallet",
      collapsed: false,
      workspaceFile: "G:/wallet/wallet.code-workspace",
      workspaceFolders: ["G:/wallet", "G:/wallet/core-pack"],
    },
  ]);
  saveProjectGroupAssignments({ "g:/wallet": "team", "g:/wallet/core-pack": "wallet" });
  savePinnedProjects(["G:/wallet"]);
  await render("G:/wallet", ["G:/wallet", "G:/wallet/core-pack"]);
  const parent = host.querySelector('[data-project-group="team"]')!;
  const group = parent.querySelector('[data-project-group="wallet"]')!;
  expect(group.querySelectorAll("[data-project-path]")).toHaveLength(2);
  expect(host.querySelectorAll('[data-project-path="G:/wallet"]')).toHaveLength(1);
  const row = group.querySelector<HTMLButtonElement>('[data-project-path="G:/wallet"] button')!;
  await act(async () => row.click());
  expect(select).toHaveBeenCalledWith("G:/wallet");
  savePinnedProjects([]);
  await render("G:/other", ["G:/wallet/core-pack"]);
  expect(group.querySelector('[data-project-path="G:/wallet"]')).not.toBeNull();
  expect(group.querySelectorAll("[data-project-path]")).toHaveLength(2);
  await act(async () =>
    root.render(
      createElement(ProjectRail, {
        cwd: "G:/wallet",
        recents: [{ path: "G:/wallet/core-pack", openedAt: 1 }],
        onSelectProject: select,
        onOpenProject: vi.fn(),
        projectFilter: "core-pack",
      }),
    ),
  );
  expect(group.querySelector('[data-project-path="G:/wallet"]')).toBeNull();
  expect(group.querySelector('[data-project-path="G:/wallet/core-pack"]')).not.toBeNull();
});

it("opens the normal Changes tab for the workspace root from its Git shortcut", async () => {
  await render();
  const opened = vi.fn();
  window.addEventListener(OPEN_PROJECT_CHANGES_EVENT, opened);
  try {
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label^="Wallet git overview"]')!.click(),
    );
    expect(opened.mock.calls[0][0].detail).toBe("G:/wallet");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    window.removeEventListener(OPEN_PROJECT_CHANGES_EVENT, opened);
  }
});

it("toggles ordinary groups from their name, header space and arrow", async () => {
  saveProjectGroups([{ id: "team", name: "Team", collapsed: false }]);
  saveProjectGroupAssignments({ "g:/wallet/api": "team" });
  await render();
  const name = [...host.querySelectorAll("span")].find((span) => span.textContent === "Team")!;
  expect(name.closest("button")).toBeNull();
  await act(async () => name.click());
  expect(select).not.toHaveBeenCalled();
  expect(loadProjectGroups()[0].collapsed).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const group = host.querySelector<HTMLElement>('[data-project-group="team"]')!;
  await act(async () => (group.firstElementChild as HTMLElement).click());
  expect(loadProjectGroups()[0].collapsed).toBe(false);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Team, 1 project"]')!.click(),
  );
  expect(loadProjectGroups()[0].collapsed).toBe(true);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Team group options"]')!.click(),
  );
  expect(loadProjectGroups()[0].collapsed).toBe(true);
});

const liveAgent = {
  id: "live-1",
  cwd: "G:/wallet/api",
  title: "Refactor wallet",
  harness: "codex" as const,
  activity: "Working",
  startedAt: 1_000,
  needsApproval: false,
  done: false,
};

it("lets the layout owner leave the live-agent summary out of the project navigator", async () => {
  const props = {
    presentation: "navigator" as const,
    cwd: "G:/wallet/api",
    recents: ["G:/wallet/api", "G:/wallet/mobile"].map((path) => ({ path, openedAt: 1 })),
    onSelectProject: select,
    onOpenProject: vi.fn(),
    liveAgents: [liveAgent],
    activeSessionId: "other",
  };
  await act(async () => root.render(createElement(ProjectRail, props)));
  expect(host.querySelector("[data-live-agents-preview]")).not.toBeNull();
  await act(async () =>
    root.render(createElement(ProjectRail, { ...props, showLiveAgents: false })),
  );
  expect(host.querySelector("[data-live-agents-preview]")).toBeNull();
  expect(host.querySelector('[data-live-agent-card="live-1"]')).toBeNull();
});

it("narrows the listed projects by name or group without touching the saved list", async () => {
  const paths = ["G:/wallet/api", "G:/wallet/mobile", "G:/other/web"];
  const props = {
    presentation: "navigator" as const,
    cwd: "G:/wallet/api",
    recents: paths.map((path) => ({ path, openedAt: 1 })),
    onSelectProject: select,
    onOpenProject: vi.fn(),
  };
  const listed = () =>
    [...host.querySelectorAll("[data-project-path]")].map((row) =>
      row.getAttribute("data-project-path"),
    );
  await act(async () => root.render(createElement(ProjectRail, props)));
  expect(listed()).toEqual(expect.arrayContaining(paths));
  await act(async () =>
    root.render(createElement(ProjectRail, { ...props, projectFilter: "web" })),
  );
  expect(listed()).toEqual(["G:/other/web"]);
  await act(async () =>
    root.render(createElement(ProjectRail, { ...props, projectFilter: "wallet" })),
  );
  expect(listed()).toEqual(expect.arrayContaining(["G:/wallet/api", "G:/wallet/mobile"]));
  expect(listed()).not.toContain("G:/other/web");
  await act(async () =>
    root.render(createElement(ProjectRail, { ...props, projectFilter: "zzz" })),
  );
  expect(listed()).toEqual([]);
  expect(host.textContent).toContain("No projects found");
});

it("shows a working nested project on its collapsed group headers and drops it once open", async () => {
  saveProjectGroups([
    { id: "team", name: "Team", collapsed: true },
    {
      id: "wallet",
      name: "Wallet",
      collapsed: true,
      workspaceFile: "G:/wallet/wallet.code-workspace",
      workspaceFolders: ["G:/wallet", "G:/wallet/api"],
    },
  ]);
  saveProjectGroupAssignments({ "g:/wallet": "team", "g:/wallet/api": "wallet" });
  const props = {
    cwd: "G:/other",
    recents: [{ path: "G:/wallet/api", openedAt: 1 }],
    onSelectProject: select,
    onOpenProject: vi.fn(),
  };
  const header = (id: string) =>
    host.querySelector(`[data-project-group="${id}"] > [data-group-row]`)!;
  await act(async () =>
    root.render(createElement(ProjectRail, { ...props, busyPaths: ["G:/wallet/api"] })),
  );
  expect(header("team").getAttribute("data-project-working")).toBe("true");
  expect(header("team").querySelector('[role="img"][aria-label="Working"]')).not.toBeNull();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Team, 1 project, working"]')!.click(),
  );
  expect(header("team").hasAttribute("data-project-working")).toBe(false);
  expect(header("wallet").getAttribute("data-project-working")).toBe("true");
  await act(async () => root.render(createElement(ProjectRail, { ...props, busyPaths: [] })));
  expect(header("wallet").hasAttribute("data-project-working")).toBe(false);
});

it("keeps workspace Changes reachable from the row menu when shortcuts cannot fit", async () => {
  await render();
  const opened = vi.fn();
  window.addEventListener(OPEN_PROJECT_CHANGES_EVENT, opened);
  try {
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Wallet group options"]')!.click(),
    );
    const changes = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Source Control",
    )!;
    expect(changes).toBeDefined();
    await act(async () => changes.click());
    expect(opened.mock.calls[0][0].detail).toBe("G:/wallet");
  } finally {
    window.removeEventListener(OPEN_PROJECT_CHANGES_EVENT, opened);
  }
});

it("keeps rail add actions visible at rest and adapts project-add controls across empty, populated, collapsed and filtered states", async () => {
  saveProjectGroups([]);
  saveProjectGroupAssignments({});
  const onOpenProject = vi.fn();
  const mount = (props: Partial<Parameters<typeof ProjectRail>[0]> = {}) =>
    act(async () =>
      root.render(
        createElement(ProjectRail, {
          cwd: "~",
          recents: [],
          onSelectProject: select,
          onOpenProject,
          ...props,
        }),
      ),
    );

  // 0 projects, expanded: header '+' is always visible (no hover-only data-action-reveal) and starter renders.
  await mount();
  expect(
    host.querySelector('[data-side-pane="rail"]')?.hasAttribute("data-external-drop-owner"),
  ).toBe(true);
  const headerAdd = host.querySelector<HTMLButtonElement>('button[aria-label="Open project"]')!;
  expect(headerAdd.hasAttribute("data-action-reveal")).toBe(false);
  const starter = host.querySelector("[data-project-empty-starter]")!;
  expect(starter).not.toBeNull();
  expect(starter.textContent).toContain("No projects yet");
  expect(host.querySelector("[data-project-inline-add]")).toBeNull();
  expect(host.querySelector("[data-project-collapsed-add]")).toBeNull();

  // Primary split button opens the folder picker in one click.
  const openFolder = starter.querySelector<HTMLButtonElement>('[data-split-part="primary"]')!;
  await act(async () => openFolder.click());
  expect(onOpenProject).toHaveBeenCalledTimes(1);

  // Split menu dispatches workspace, remote-machine and Git clone events.
  const onWorkspace = vi.fn();
  const onRemote = vi.fn();
  const onClone = vi.fn();
  window.addEventListener(OPEN_CODE_WORKSPACE_EVENT, onWorkspace);
  window.addEventListener(OPEN_REMOTE_PROJECT_EVENT, onRemote);
  window.addEventListener(CLONE_REPOSITORY_EVENT, onClone);
  try {
    const more = starter.querySelector<HTMLButtonElement>(
      'button[aria-label="More ways to open a project"]',
    )!;
    await act(async () => more.click());
    const workspaceItem = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("Open VS Code workspace"))!;
    await act(async () => workspaceItem.click());
    expect(onWorkspace).toHaveBeenCalledTimes(1);

    await act(async () => more.click());
    const remoteItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.includes("Open folder on a computer"),
    )!;
    await act(async () => remoteItem.click());
    expect(onRemote).toHaveBeenCalledTimes(1);

    await act(async () => more.click());
    const cloneItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.includes("Clone Git repository"),
    )!;
    await act(async () => cloneItem.click());
    expect(onClone).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener(OPEN_CODE_WORKSPACE_EVENT, onWorkspace);
    window.removeEventListener(OPEN_REMOTE_PROJECT_EVENT, onRemote);
    window.removeEventListener(CLONE_REPOSITORY_EVENT, onClone);
  }

  // Collapse Projects: collapsed split CTA stays reachable even when every section is collapsed.
  const projectsToggle = [
    ...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
  ].find((button) => button.textContent === "Projects")!;
  await act(async () => projectsToggle.click());
  const collapsedAdd = host.querySelector("[data-project-collapsed-add]")!;
  expect(collapsedAdd).not.toBeNull();
  await act(async () =>
    collapsedAdd.querySelector<HTMLButtonElement>('[data-split-part="primary"]')!.click(),
  );
  expect(onOpenProject).toHaveBeenCalledTimes(2);

  // Expand again and populate with a project + group: starter disappears, no bottom add chrome,
  // and both group '+' and project '+' stay visible inside the unified Projects header.
  await act(async () => projectsToggle.click());
  saveProjectGroups([{ id: "team", name: "Team", collapsed: false }]);
  await mount({
    cwd: "G:/alpha",
    recents: [{ path: "G:/alpha", openedAt: 1 }],
  });
  expect(host.querySelector("[data-project-empty-starter]")).toBeNull();
  expect(host.querySelector("[data-project-collapsed-add]")).toBeNull();
  expect(host.querySelector("[data-project-inline-add]")).toBeNull();
  expect(host.querySelector('[data-project-group="team"]')).not.toBeNull();
  const groupAdd = host.querySelector<HTMLButtonElement>('button[aria-label="New project group"]')!;
  expect(groupAdd.hasAttribute("data-action-reveal")).toBe(false);

  // Active search filter hides add chrome and preserves the "No projects found" inline empty state.
  await mount({
    cwd: "G:/alpha",
    recents: [{ path: "G:/alpha", openedAt: 1 }],
    projectFilter: "zzz",
  });
  expect(host.querySelector("[data-project-empty-starter]")).toBeNull();
  expect(host.querySelector("[data-project-inline-add]")).toBeNull();
  expect(host.querySelector("[data-project-collapsed-add]")).toBeNull();
  expect(host.textContent).toContain("No projects found");
});

it("keeps collapsed workspace monogram icons full color while muting only the row label", async () => {
  saveProjectGroups([
    {
      id: "wallet",
      name: "Wallet",
      collapsed: true,
      customColor: "#2563eb",
      workspaceFile: "G:/wallet/wallet.code-workspace",
    },
  ]);
  await render("~", ["G:/wallet/api", "G:/wallet/mobile"]);
  const groupRow = host.querySelector<HTMLElement>(
    '[data-project-group="wallet"] [data-group-row]',
  )!;
  expect(groupRow.getAttribute("data-tone")).toBe("muted");
  const icon = groupRow.querySelector<SVGElement>("[data-project-monogram]")!;
  expect(icon).not.toBeNull();
  expect(icon.getAttribute("data-tone")).toBeNull();
  expect(icon.querySelector("path")?.getAttribute("fill-opacity")).toBe("1");
});
