// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";
import { rememberRemoteProject } from "../../features/connections/model/remoteProjects";
import { refreshRemoteProjectSessions } from "../../features/connections/model/connections";
import { resetRemoteHealth } from "../../features/connections/model/remoteHealth";
import type { HostSessionSummary } from "../../features/connections/model/protocol";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(),
}));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: () => null,
  useProjectsDiffStats: () => [],
}));
vi.mock("../../features/source-control/hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: undefined, refresh: async () => false }),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;
let hostSessions: HostSessionSummary[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetRemoteHealth();
  refreshRemoteProjectSessions();
  hostSessions = [];
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "remote_machines")
        return [
          {
            id: "host",
            name: "Host",
            endpoint: "ssh://me@host",
            environmentId: "env-host",
            ssh: { target: "me@host", port: null, remotePort: 3774 },
          },
        ];
      // A cold SSH machine is discovered once before its first list read; the Host answers that at once.
      if (
        command === "remote_request" &&
        (args as { method?: string })?.method === "environment.describe"
      )
        return { capabilities: [] };
      if (command === "remote_request" && (args as { method?: string })?.method === "sessions.list")
        return hostSessions;
      return undefined;
    });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  props = {
    cwd: "/workspace/project",
    open: true,
    sessions: [],
    busySessionIds: new Set(),
    approvalSessionIds: new Set(),
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn(),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
    onSelectProject: vi.fn(),
    onOpenProject: vi.fn(),
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(createElement(Sidebar, props)));
  await act(async () => {});
}

it("keeps Servers directly reachable in the compact rail before opening a project", async () => {
  props.cwd = "";
  props.projectRailOpen = false;
  props.compactProjectRail = true;
  props.onOpenServers = vi.fn();
  props.serversActive = true;
  await render();
  const button = container.querySelector<HTMLButtonElement>(
    '[data-compact-project-rail] button[aria-label="Servers"]',
  )!;
  expect(button).not.toBeNull();
  await act(async () => button.click());
  expect(props.onOpenServers).toHaveBeenCalledOnce();
  expect(props.onSelectProject).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"][aria-label="Tools"]')).toBeNull();
});

it.each([
  ["Last sessions", { lastSessionsOpen: true }],
  ["a tool page", { inboxActive: true }],
] as const)(
  "opens the workspace from %s in the compact rail without going back",
  async (_, state) => {
    props.projectRailOpen = false;
    props.compactProjectRail = true;
    props.onOpenLastSessions = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onGoBack = vi.fn();
    props.onShowWorkspace = vi.fn();
    Object.assign(props, state);
    await render();
    const button = container.querySelector<HTMLButtonElement>(
      '[data-compact-project-rail] button[aria-label="Workspace"]',
    )!;
    expect(button).not.toBeNull();
    await act(async () => button.click());
    expect(props.onShowWorkspace).toHaveBeenCalledOnce();
    expect(props.onGoBack).not.toHaveBeenCalled();
  },
);

it("keeps Explorer and Changes reachable from the workspace beside a compact rail", async () => {
  props.projectRailOpen = false;
  props.compactProjectRail = true;
  await render();
  const pane = container.querySelector('[data-side-pane="workspace"]')!;
  for (const label of ["Explorer", "Changes"]) {
    const button = pane.querySelector<HTMLButtonElement>(`[role="tab"][aria-label="${label}"]`)!;
    expect(button).not.toBeNull();
    act(() => button.click());
  }
  expect(props.onTabChange).toHaveBeenCalledWith("files");
  expect(props.onTabChange).toHaveBeenCalledWith("changes");
});

function badge() {
  return container.querySelector("[data-workspace-working-count]");
}

// The badge is only the visible number; the shared live region next to it carries the localized total.
function liveCount() {
  return badge()?.nextElementSibling ?? null;
}

it("caps the displayed working count without losing the real accessible total or live mark", async () => {
  props.sessions = Array.from({ length: 128 }, (_, index) => ({
    id: `working-${index}`,
    cwd: props.cwd,
    harness: "codex" as const,
    model: "",
    runtimeMode: "supervised" as const,
    title: `Working ${index}`,
    createdAt: 1,
    updatedAt: 1,
  }));
  props.busySessionIds = new Set(props.sessions.map((session) => session.id));
  await render();
  expect(badge()?.textContent).toBe("99+");
  expect(badge()?.hasAttribute("aria-live")).toBe(false);
  expect(badge()?.getAttribute("aria-hidden")).toBe("true");
  expect(liveCount()?.getAttribute("role")).toBe("status");
  expect(liveCount()?.textContent).toBe("128 working sessions");
  expect(badge()?.querySelector('[data-size="xs"][aria-hidden="true"]')).not.toBeNull();
});

it("collapses and reopens Working in the workspace when the project rail is closed", async () => {
  props.projectRailOpen = false;
  props.onSelectAgent = vi.fn();
  props.liveAgents = [
    {
      id: "background",
      cwd: "/other/project",
      title: "Background work",
      harness: "codex",
      activity: "Working",
      needsApproval: false,
      done: false,
    },
  ];
  await render();
  const preview = container.querySelector('[data-live-agents-preview="full"]')!;
  const header = preview.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  const card = () =>
    preview.querySelector<HTMLButtonElement>('[data-live-agent-card="background"]');
  expect(header.getAttribute("aria-expanded")).toBe("false");
  expect(card()).toBeNull();
  expect(header.textContent).toContain("1");
  expect(props.onSelectAgent).not.toHaveBeenCalled();
  act(() => header.click());
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(card()!.closest("[hidden]")).toBeNull();
  act(() => card()!.click());
  expect(props.onSelectAgent).toHaveBeenCalledExactlyOnceWith("background");
});

it("counts each working conversation once in this workspace and clears on completion", async () => {
  const session = (id: string, cwd = props.cwd) => ({
    id,
    cwd,
    harness: "codex" as const,
    model: "",
    runtimeMode: "supervised" as const,
    title: id,
    createdAt: 1,
    updatedAt: 1,
  });
  props.sessions = [
    session("first"),
    session("second"),
    session("waiting"),
    session("commands"),
    session("delegated"),
    session("other", "/other"),
  ];
  props.openSessions = [session("first"), session("new")];
  props.busySessionIds = new Set([
    "first",
    "second",
    "waiting",
    "commands",
    "delegated",
    "other",
    "new",
  ]);
  props.approvalSessionIds = new Set(["waiting"]);
  // A turn that runs commands works, as its row says; one that waits for its subagents does not.
  props.sessionWaits = new Map([
    ["commands", { kind: "commands", count: 1 }],
    ["delegated", { kind: "delegated", count: 1 }],
  ]);
  await render();
  expect(liveCount()?.textContent).toMatch(/^4 working session/);
  expect(badge()?.closest('[role="tab"]')?.textContent).toContain("Sessions");
  expect(container.querySelectorAll("[data-workspace-working-count]")).toHaveLength(1);
  expect(badge()?.getAttribute("data-variant")).toBe("count");
  expect(badge()?.textContent).toBe("4");
  expect(badge()?.querySelector('[data-size="xs"][aria-hidden="true"]')).not.toBeNull();

  props.busySessionIds = new Set(["first"]);
  await render();
  expect(liveCount()?.textContent).toMatch(/^1 working session/);
  props.busySessionIds = new Set();
  await render();
  expect(badge()).toBeNull();
});

it.each([true, false])(
  "keeps the count visible when the workspace header is collapsed (compact: %s)",
  async (compact) => {
    props.projectRailOpen = false;
    props.compactProjectRail = compact;
    props.sessions = [
      {
        id: "first",
        cwd: props.cwd,
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        title: "First",
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    props.busySessionIds = new Set(["first"]);
    await render();
    // The compact rail always shows its Workspace action, which carries the count; otherwise the
    // Sessions tab does.
    const host = badge()?.closest(compact ? "[data-compact-project-rail] button" : '[role="tab"]');
    expect(compact ? host?.getAttribute("aria-label") : host?.textContent).toContain(
      compact ? "Workspace" : "Sessions",
    );
    // The rail's badge sits in the Button's hidden badge slot; its total describes the action.
    const live = compact
      ? document.getElementById(host?.getAttribute("aria-describedby") ?? "")
      : liveCount();
    expect(live?.textContent).toMatch(/^1 working session/);
  },
);

it("prioritizes input and failures ahead of working remote sessions", async () => {
  const project = rememberRemoteProject("env-host", {
    id: "p1",
    cwd: "/srv/project",
    name: "project",
  });
  props.cwd = project.key;
  const now = Date.now();
  hostSessions = [
    { id: "history", status: "idle", updatedAt: now - 1_000 },
    { id: "working", status: "running", updatedAt: now - 2_000 },
    { id: "failed", status: "idle", updatedAt: now - 3_000, issue: "failed" },
    {
      id: "input",
      status: "running",
      updatedAt: now - 4_000,
      needsInput: true,
      inputKind: "question",
    },
  ].map((session) => ({
    projectId: "p1",
    revision: 1,
    harness: "codex",
    title: session.id,
    ...session,
  })) as HostSessionSummary[];
  await render();
  expect(
    [...container.querySelectorAll<HTMLElement>("[data-session-card]")].map(
      (element) => element.dataset.sessionCard,
    ),
  ).toEqual(["input", "failed", "working", "history"]);
  expect(container.querySelector('[data-session-card="input"]')?.textContent).toContain("Question");
});

it("counts host work without opening its sessions and updates when it finishes", async () => {
  const project = rememberRemoteProject("env-host", {
    id: "p1",
    cwd: "/srv/project",
    name: "project",
  });
  props.cwd = project.key;
  hostSessions = [
    {
      id: "one",
      projectId: "p1",
      revision: 1,
      status: "running",
      updatedAt: 1,
      title: "One",
      harness: "codex",
    },
    {
      id: "two",
      projectId: "p1",
      revision: 1,
      status: "running",
      updatedAt: 1,
      title: "Two",
      harness: "codex",
    },
    {
      id: "input",
      projectId: "p1",
      revision: 1,
      status: "running",
      needsInput: true,
      updatedAt: 1,
      title: "Input",
      harness: "codex",
    },
  ];
  await render();
  expect(liveCount()?.textContent).toMatch(/^2 working session/);
  expect(container.querySelector('[data-session-card="input"]')?.textContent).toContain(
    "Need approval",
  );
  hostSessions = hostSessions.map((session) => ({
    ...session,
    status: "idle",
  }));
  await act(async () => refreshRemoteProjectSessions());
  await act(async () => {});
  expect(badge()).toBeNull();
});

it("keeps the turn clock in Sessions and in expanded Activity", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(200_000);
  try {
    props.projectRailOpen = false;
    props.sessions = [
      {
        id: "timed",
        cwd: props.cwd,
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        title: "Timed work",
        createdAt: 1,
        updatedAt: 199_000,
      },
    ];
    props.busySessionIds = new Set(["timed"]);
    props.liveAgents = [
      {
        id: "timed",
        cwd: props.cwd,
        title: "Timed work",
        harness: "codex",
        activity: "Working",
        needsApproval: false,
        done: false,
        startedAt: 10_000,
      },
    ];
    await render();
    const rail = () =>
      container.querySelector('[data-live-agent-card="timed"] [data-live-agent-elapsed]');
    const card = () =>
      container.querySelector('[data-session-card="timed"] [data-session-working-status]');
    const header = container.querySelector<HTMLButtonElement>(
      "[data-live-agents-preview] button[aria-expanded]",
    )!;
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(card()?.textContent).toContain("3m");
    act(() => header.click());
    expect(rail()?.textContent).toBe("3m");
    act(() => vi.advanceTimersByTime(1000));
    expect(rail()?.textContent).toBe("3m");
    expect(card()?.textContent).toContain("3m");
    props.lastSessionsOpen = false;
    props.busySessionIds = new Set();
    props.liveAgents = [];
    await render();
    expect(card()).toBeNull();
  } finally {
    act(() => root.render(null));
    vi.useRealTimers();
  }
});

it("does not double-count a working session when Windows path casing or slashes differ", async () => {
  props.cwd = "G:\\Projects\\my_projects\\bycoda\\mobile";
  props.sessions = [
    {
      id: "win-1",
      cwd: "G:\\Projects\\my_projects\\bycoda\\mobile",
      title: "Mobile task",
      harness: "antigravity",
      model: "antigravity:neon",
      runtimeMode: "full-access",
      createdAt: 1,
      updatedAt: 2,
    },
  ];
  props.openSessions = [
    {
      id: "win-1",
      cwd: "g:/Projects/my_projects/bycoda/mobile",
      title: "Mobile task",
      harness: "antigravity",
      model: "antigravity:neon",
      runtimeMode: "full-access",
      createdAt: 1,
      updatedAt: 2,
    },
  ];
  props.busySessionIds = new Set(["win-1"]);
  await render();
  const tab = container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  expect(tab?.textContent).toContain("1");
  expect(tab?.textContent).not.toContain("2");
});

it("shows the Organize with AI action for both local and remote projects", async () => {
  props.onOrganizeWithAi = vi.fn();
  props.lastSessionsOpen = false;
  props.cwd = "/workspace/project";
  await render();
  const openView = async () => {
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="View"]')!;
    await act(async () => button.click());
  };
  const action = () =>
    document.querySelector<HTMLElement>(
      '[data-session-view-popover] [data-view-action="organize"]',
    );
  await openView();
  expect(action()).not.toBeNull();
  await openView();

  props.cwd = "remote://env-host/srv/project";
  await render();
  await openView();
  expect(action()).not.toBeNull();
});

it("keeps the All sessions project scope inside the View popover and clears it with Clear filters", async () => {
  props.lastSessionsOpen = true;
  props.recents = [
    { path: "/workspace/alpha", openedAt: 2 },
    { path: "/workspace/beta", openedAt: 1 },
  ];
  await render();

  // No standalone project scope bar sits below the tabs in All sessions.
  expect(container.querySelector("[data-global-project-scope]")).toBeNull();

  // Open the unified View popover and pick a project inside Filters.
  const viewTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="View"]')!;
  await act(async () => viewTrigger.click());
  const scopeInPopover = document.querySelector<HTMLElement>(
    "[data-session-view-popover] [data-global-project-scope]",
  );
  expect(scopeInPopover).not.toBeNull();
  expect(scopeInPopover!.textContent).toContain("All projects");

  const projectButton = scopeInPopover!.querySelector<HTMLButtonElement>(
    'button[aria-label="Filter by project"]',
  )!;
  await act(async () => projectButton.click());
  const alphaItem = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
  ).find((item) => item.textContent?.includes("alpha"))!;
  expect(alphaItem).toBeDefined();
  await act(async () => alphaItem.click());

  expect(viewTrigger.querySelector("[data-session-filter-indicator]")).not.toBeNull();
  const clearButton = document.querySelector<HTMLButtonElement>(
    '[data-session-view-popover] [data-view-option="clear"]',
  );
  expect(clearButton).not.toBeNull();

  await act(async () => clearButton!.click());
  expect(viewTrigger.querySelector("[data-session-filter-indicator]")).toBeNull();
  expect(
    document.querySelector("[data-session-view-popover] [data-global-project-scope]")?.textContent,
  ).toContain("All projects");
});
