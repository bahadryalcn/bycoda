// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNewSessionActions, type NewSessionActionDeps } from "./useNewSessionActions";
import { newSessionProject } from "./newSessionProject";
import {
  getSessions,
  resetSessionsStore,
  setSessions,
} from "../../../features/sessions/model/sessionsStore";
import {
  projectLinks,
  resetProjectRepositoryReads,
} from "../../../features/projects/model/projectRepositories";
import {
  isProjectLocked,
  isProjectPasswordLocked,
} from "../../../features/group-lock/model/groupLock";
import { pathKey } from "../../../shared/lib/paths";

vi.mock("../../../features/group-lock/model/groupLock", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../features/group-lock/model/groupLock")>();
  return {
    ...actual,
    isProjectPasswordLocked: vi.fn(() => false),
    isProjectLocked: vi.fn(() => false),
  };
});

const PC = "G:\\Projects\\shop";
const MAC = "remote://mac-env/Users/me/shop";
const links = projectLinks([PC, MAC], {
  [pathKey(PC)]: "github.com/acme/shop",
  [pathKey(MAC)]: "github.com/acme/shop",
});

describe("newSessionProject", () => {
  it("starts on this computer's copy while the other computer's copy is open", () => {
    expect(newSessionProject(MAC, links, () => false)).toBe(PC);
  });

  it("stays on the open copy when it is this computer's own", () => {
    expect(newSessionProject(PC, links, () => false)).toBe(PC);
  });

  it("never targets a locked copy", () => {
    expect(newSessionProject(MAC, links, (path) => path === PC)).toBe(MAC);
  });

  it("stays on the open copy when the project has no copy on this computer", () => {
    const solo = projectLinks([MAC], { [pathKey(MAC)]: "github.com/acme/shop" });
    expect(newSessionProject(MAC, solo, () => false)).toBe(MAC);
  });

  it("never moves a project that only shares a name", () => {
    const other = projectLinks([PC, MAC], {
      [pathKey(PC)]: "github.com/acme/shop",
      [pathKey(MAC)]: "github.com/someone-else/shop",
    });
    expect(newSessionProject(MAC, other, () => false)).toBe(MAC);
  });
});

describe("New session of a project on two computers", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actions: ReturnType<typeof useNewSessionActions>;
  let sidebarCwd = MAC;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const stored = new Map<string, string>([
      ["bycoda.recentProjects", JSON.stringify([PC, MAC].map((path) => ({ path, openedAt: 1 })))],
      [
        "bycoda.projectRepositories",
        JSON.stringify({
          [pathKey(PC)]: "github.com/acme/shop",
          [pathKey(MAC)]: "github.com/acme/shop",
        }),
      ],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
    resetProjectRepositoryReads();
    vi.mocked(isProjectPasswordLocked).mockReturnValue(false);
    vi.mocked(isProjectLocked).mockReturnValue(false);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    resetSessionsStore([]);
    const tabsRef: NewSessionActionDeps["tabsRef"] = { current: [] };
    const sessionsRef = { current: getSessions() };
    const deps: NewSessionActionDeps = {
      active: undefined,
      sessionDefaults: undefined,
      projectCwd: sidebarCwd,
      sidebarCwd,
      tabsRef,
      sessionsRef,
      setSessions: (update) => {
        setSessions(update);
        sessionsRef.current = getSessions();
      },
      setTabs: (update) => {
        tabsRef.current = typeof update === "function" ? update(tabsRef.current) : update;
      },
      setSearchViewOpen: vi.fn(),
      setInboxViewOpen: vi.fn(),
      setNotesViewOpen: vi.fn(),
      setAutomationsViewOpen: vi.fn(),
      setSidebarTab: vi.fn(),
      setActiveTabId: vi.fn(),
      setComposerFocused: vi.fn(),
      workspaceNavigation: { cancel: vi.fn() },
      activateTab: vi.fn(),
      appendTab: (tab) => deps.setTabs((tabs) => [...tabs, tab]),
      followProject: vi.fn(),
    };
    function Harness() {
      actions = useNewSessionActions(deps);
      return null;
    }
    act(() => root.render(createElement(Harness)));
  });

  afterEach(() => {
    act(() => root.unmount());
    resetSessionsStore([]);
    container.remove();
    vi.unstubAllGlobals();
  });

  it("starts on this computer's copy while the other computer's copy is open", () => {
    act(() => void actions.onNew());
    expect(getSessions()).toHaveLength(1);
    expect(pathKey(getSessions()[0].cwd)).toBe(pathKey(PC));
  });

  it("starts on the open copy when this computer's copy is locked, also right after locking", () => {
    vi.mocked(isProjectPasswordLocked).mockImplementation((path) => pathKey(path) === pathKey(PC));
    act(() => void actions.onNew());
    expect(getSessions()[0].cwd).toBe(MAC);
    vi.mocked(isProjectPasswordLocked).mockReturnValue(false);
    vi.mocked(isProjectLocked).mockImplementation((path) => pathKey(path) === pathKey(PC));
    act(() => void actions.onNew());
    expect(getSessions()[1].cwd).toBe(MAC);
  });

  it("leaves a project chosen from the Run on picker where it was chosen", () => {
    act(() => void actions.onNewSessionForProject(MAC));
    expect(getSessions()[0].cwd).toBe(MAC);
  });
});
