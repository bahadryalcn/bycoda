// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProjectRail } from "./ProjectRail";
import {
  saveProjectGroupAssignments,
  saveProjectGroups,
} from "../../features/projects/model/projectGroups";
import { SessionRecoveryControl } from "./SessionRecoveryControl";
import { workingProjectPaths } from "../../features/sessions/model/liveAgents";
import { readFileSync } from "node:fs";

it("keeps working decoration compositor-friendly and disables it with motion controls", () => {
  const css = readFileSync("src/styles/working-row.css", "utf8");
  expect(css).toMatch(
    /@keyframes project-row-working-pulse\s*\{[\s\S]*?opacity: 0;[\s\S]*?opacity: 1;/,
  );
  expect(css).toContain("prefers-reduced-motion: no-preference");
  for (const style of ["sweep", "glow", "ripple", "beacon"]) {
    expect(css).toContain(`[data-working-indicator="${style}"]`);
    expect(css).toContain(`[data-working-preview="${style}"]`);
  }
  expect(css).toContain('[data-working-row-motion="off"]');
  expect(css).toContain('[data-window-visible="off"]');
  expect(css).toContain("forced-colors: active");
  expect(css).toContain("data-performance-no-shimmer");
  // Appearance > Motion: "steady" stops only the pulse, "off" also drops the tint.
  expect(css).toMatch(/\[data-working-indicator="steady"\][^,{]*::after/);
  expect(css).toMatch(/\[data-working-indicator="off"\][^,{]*::before/);
  const tokens = readFileSync("src/styles/index.css", "utf8");
  expect(tokens).toMatch(/--ui-working-row-tint:[^;]*var\(--ui-working-row-color\)/);
  expect(tokens).toMatch(/--ui-working-row-sweep:[^;]*var\(--ui-working-row-strength\)/);
});

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async () => undefined),
}));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: () => null,
  useProjectsDiffStats: () => [],
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));

it("places collapsed Activity below Projects and the recovery icon directly before Settings", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onSelectProject = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ProjectRail, {
          cwd: "/work/project",
          recents: [],
          onSelectProject,
          onOpenProject: vi.fn(),
          onOpenInbox: vi.fn(),
          recoveryControl: createElement(SessionRecoveryControl, { count: 28, onOpen: vi.fn() }),
          liveAgents: [
            {
              id: "background",
              cwd: "/work/project",
              title: "Review changes",
              harness: "codex",
              activity: "Working",
              needsApproval: false,
              done: false,
            },
          ],
        }),
      ),
    );
    const preview = container.querySelector('[data-live-agents-preview="full"]')!;
    const inbox = container.querySelector('button[aria-label="Inbox"]')!;
    const recovery = container.querySelector('button[aria-label="Recovered sessions (28)"]')!;
    const footer = container.querySelector('nav[aria-label="Account"]')!;
    const ledger = container.querySelector(".bycoda-project-ledger")!;
    expect(
      ledger.compareDocumentPosition(recovery) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(footer.contains(recovery)).toBe(true);
    expect(ledger.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ledger.contains(preview)).toBe(false);
    expect(footer.querySelector('button[aria-label="Settings"]')).not.toBeNull();
    expect(recovery.querySelector("[data-count-badge]")?.textContent).toBe("28");
    expect(inbox.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(inbox.closest('nav[aria-label="Workspace tools"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-live-agents-preview="full"]')).toHaveLength(1);
    const header = preview.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(header.getAttribute("aria-expanded")).toBe("false");
    act(() => header.click());
    expect(header.getAttribute("aria-expanded")).toBe("true");
    act(() => header.click());
    expect(header.getAttribute("aria-expanded")).toBe("false");
    const project = container.querySelector<HTMLButtonElement>(
      '[data-project-path="/work/project"] > button',
    )!;
    expect(project.closest("[hidden]")).toBeNull();
    act(() => project.click());
    expect(onSelectProject).toHaveBeenCalledWith("/work/project");
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("shows project activity even without the Working preview and clears it on completion", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const agent = {
    id: "host-turn",
    cwd: "/work/arcade",
    title: "Improve game",
    harness: "codex" as const,
    activity: "Working on host",
    needsApproval: false,
    done: false,
  };
  const render = async (done: boolean) => {
    await act(async () =>
      root.render(
        createElement(ProjectRail, {
          cwd: "/work/bycoda",
          recents: [{ path: agent.cwd, openedAt: 1 }],
          busyPaths: workingProjectPaths([{ ...agent, done }]),
          liveAgents: [],
          onSelectProject: vi.fn(),
          onOpenProject: vi.fn(),
        }),
      ),
    );
  };
  try {
    await render(false);
    const project = container.querySelector('[data-project-path="/work/arcade"]')!;
    expect(project.getAttribute("data-project-working")).toBe("true");
    expect(
      project.querySelector("[data-project-working-indicator]")?.getAttribute("aria-label"),
    ).toBe("Working");
    expect(project.querySelector("button")?.getAttribute("aria-label")).toContain("Working");
    expect(
      container
        .querySelector('[data-project-path="/work/bycoda"]')
        ?.hasAttribute("data-project-working"),
    ).toBe(false);
    await render(true);
    expect(project.hasAttribute("data-project-working")).toBe(false);
    expect(project.querySelector("[data-project-working-indicator]")).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("keeps waiting visible alongside working and clears it when the wait ends", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (busyPaths: string[], waitingPaths = ["/work/platform"]) => {
    await act(async () =>
      root.render(
        createElement(ProjectRail, {
          cwd: "/work/bycoda",
          recents: [{ path: "/work/platform", openedAt: 1 }],
          busyPaths,
          waitingPaths,
          liveAgents: [],
          onSelectProject: vi.fn(),
          onOpenProject: vi.fn(),
        }),
      ),
    );
  };
  try {
    await render([]);
    const project = container.querySelector('[data-project-path="/work/platform"]')!;
    expect(project.getAttribute("data-project-waiting")).toBe("true");
    expect(
      project.querySelector("[data-project-waiting-indicator]")?.getAttribute("aria-label"),
    ).toBe("Waiting");
    expect(project.querySelector("button")?.getAttribute("aria-label")).toContain("Waiting");
    await render(["/work/platform"]);
    expect(project.querySelector("[data-project-waiting-indicator]")).not.toBeNull();
    expect(project.getAttribute("data-project-working")).toBe("true");
    await render([], []);
    expect(project.hasAttribute("data-project-waiting")).toBe(false);
    expect(project.querySelector("[data-project-waiting-indicator]")).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("shows waits on the collapsed group and moves the indicator to its project when expanded", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  saveProjectGroups([{ id: "platform", name: "Platform", collapsed: true }]);
  saveProjectGroupAssignments({ "/work/backend": "platform", "/work/web": "platform" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(ProjectRail, {
          cwd: "/work/other",
          recents: ["/work/backend", "/work/web"].map((path) => ({ path, openedAt: 1 })),
          busyPaths: ["/work/backend"],
          waitingPaths: ["/work/web"],
          onSelectProject: vi.fn(),
          onOpenProject: vi.fn(),
        }),
      ),
    );
    const header = container.querySelector<HTMLButtonElement>(
      '[data-project-group="platform"] button[aria-expanded]',
    )!;
    const row = header.closest("[data-group-row]")!;
    expect(row.querySelector("[data-project-working-indicator]")).not.toBeNull();
    expect(row.querySelector("[data-project-waiting-indicator]")).not.toBeNull();
    act(() => header.click());
    expect(row.querySelector("[data-project-waiting-indicator]")).toBeNull();
    expect(
      container.querySelector('[data-project-path="/work/web"] [data-project-waiting-indicator]'),
    ).not.toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
