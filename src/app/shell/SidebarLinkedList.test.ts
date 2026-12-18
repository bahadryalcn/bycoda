// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatSessionTitle } from "../../features/sessions/model/session";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { Sidebar } from "./Sidebar";
import { remoteSessionSummary } from "./sidebarSessionCollections";
import { globalSessionListPrefs } from "../../features/sessions/model/globalSessionSections";
import { useLocalLifecycleMachine } from "../../features/sessions/hooks/useLocalLifecycleMachine";
import * as lifecycleClient from "../../features/sessions/model/sessionLifecycleClient";
import { setSessionLifecycleList } from "../../features/sessions/model/sessionLifecycleClient";
import * as connections from "../../features/connections/model/connections";
import { rememberRemoteProject } from "../../features/connections/model/remoteProjects";
import type { HostProject, HostSessionSummary } from "../../features/connections/model/protocol";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import { resetProjectRepositoryReads } from "../../features/projects/model/projectRepositories";
import { resetRemoteSessionLifecycleLists } from "../../features/sessions/hooks/useSessionLifecycle";
import { saveLifecycleMarks } from "../../features/sessions/model/lifecycleMarksCache";
import { pathKey } from "../../shared/lib/paths";
import {
  useProjectDiffStats,
  useProjectsDiffStats,
} from "../../features/source-control/hooks/useProjectDiffStats";
import { listSessionsByProject } from "../../features/sessions/data/sessionStore";
import {
  isProjectLocked,
  isProjectPasswordLocked,
} from "../../features/group-lock/model/groupLock";
import { compareSessionSummaries } from "../../features/sessions/model/compareSessionSummaries";
import { useMachineAvailability } from "../../features/connections/model/machineAvailability";
import { registerAppConfirmHost, type AppConfirmRequest } from "../../shared/model/appConfirm";
import { toast } from "../../shared/ui/ToastRegion";
import { useLockSnapshot } from "../../features/group-lock/hooks/useGroupLock";

vi.mock("../../features/sessions/hooks/useLocalLifecycleMachine", () => ({
  useLocalLifecycleMachine: vi.fn(() => "local-machine"),
}));
vi.mock("../../features/group-lock/model/groupLock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../features/group-lock/model/groupLock")>();
  return {
    ...actual,
    isProjectPasswordLocked: vi.fn(actual.isProjectPasswordLocked),
    isProjectLocked: vi.fn(actual.isProjectLocked),
  };
});
vi.mock("../../features/group-lock/hooks/useGroupLock", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../features/group-lock/hooks/useGroupLock")>();
  return { ...actual, useLockSnapshot: vi.fn(actual.useLockSnapshot) };
});
vi.mock("../../features/connections/model/machineAvailability", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../features/connections/model/machineAvailability")>();
  const available = { available: true } as const;
  return {
    ...actual,
    readMachineAvailability: vi.fn(() => available),
    useMachineAvailability: vi.fn(() => available),
  };
});
vi.mock("../../features/sessions/model/compareSessionSummaries", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../features/sessions/model/compareSessionSummaries")>();
  return { ...actual, compareSessionSummaries: vi.fn(actual.compareSessionSummaries) };
});
vi.mock("../../features/sessions/data/sessionStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/sessions/data/sessionStore")>()),
  listSessionsByProject: vi.fn(async () => []),
}));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: vi.fn(() => null),
  useProjectsDiffStats: vi.fn(() => []),
}));
vi.mock("../../features/source-control/hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: undefined, refresh: async () => false }),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));
vi.mock("../../features/projects/model/projectData", () => ({
  projectSessionCount: vi.fn(async () => 0),
}));

const LOCAL = "/workspace/project";
const NOW = Date.UTC(2026, 10, 30, 12);
const MINUTE = 60_000;
const OFFICE = "office-machine";
const NOTHING_LOCKED = { lockedGroupIds: {}, lockedProjectKeys: {} } as ReturnType<
  typeof useLockSnapshot
>;

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;
let remote: ReturnType<typeof rememberRemoteProject>;
let machine: { id: string; environmentId: string; endpoint: string; name: string };
let realLifecycleClient: typeof lifecycleClient.sessionLifecycleClient;
let remoteLifecycleRecords: lifecycleClient.SessionLifecycleList["records"] = [];
let localLifecycleRecords: lifecycleClient.SessionLifecycleList["records"] = [];

function local(id: string, minutesAgo: number, over: Partial<SessionSummary> = {}): SessionSummary {
  const at = NOW - minutesAgo * MINUTE;
  return {
    id,
    cwd: LOCAL,
    harness: "codex",
    model: "",
    runtimeMode: "supervised",
    title: formatSessionTitle("codex", id),
    createdAt: at,
    updatedAt: at,
    lastActivityAt: at,
    ...over,
  };
}

function hosted(id: string, minutesAgo: number, over: Partial<HostSessionSummary> = {}) {
  const at = NOW - minutesAgo * MINUTE;
  return {
    id,
    projectId: remote.projectId,
    status: "idle",
    revision: 1,
    title: id,
    harness: "codex",
    updatedAt: at,
    lastActivityAt: at,
    ...over,
  } as HostSessionSummary;
}

const settledRecord = (sessionId: string) => ({
  sessionId,
  state: "settled" as const,
  settledAt: NOW,
  participants: [],
});

function railRows(list: readonly HostSessionSummary[], fresh = true): RemoteRailSession[] {
  return list.map((session) => ({ project: remote.key, session, fresh }));
}

type Fixture = {
  localRows: SessionSummary[];
  remoteRows: HostSessionSummary[];
  localSettled: string[];
  remoteSettled: string[];
  busy?: string[];
};

/** One repository on this computer and on the office computer, `selected` being the open copy. */
function showProject(selected: "local" | "remote", fixture: Fixture) {
  remoteLifecycleRecords = fixture.remoteSettled.map(settledRecord);
  localLifecycleRecords = fixture.localSettled.map(settledRecord);
  setSessionLifecycleList({
    records: fixture.localSettled.map(settledRecord),
    autoSettle: { afterDays: 3 },
  });
  vi.mocked(listSessionsByProject).mockResolvedValue(fixture.localRows);
  props.busySessionIds = new Set(fixture.busy ?? []);
  props.lastSessionsRemoteRows = railRows(fixture.remoteRows);
  if (selected === "local") {
    props.cwd = LOCAL;
    props.sessions = fixture.localRows;
    props.activeSessionId = fixture.localRows[0]?.id ?? null;
  } else {
    props.cwd = remote.key;
    props.sessions = [];
    props.activeSessionId = undefined;
    vi.spyOn(connections, "useRemoteProjectSessions").mockReturnValue({
      machine,
      sessions: fixture.remoteRows,
      loaded: true,
      machinesLoaded: true,
      failed: false,
      dataState: { phase: "ready" },
      confirmPin: vi.fn(),
      refresh: vi.fn(),
    } as unknown as ReturnType<typeof connections.useRemoteProjectSessions>);
  }
}

async function render() {
  await act(async () => {
    root.render(createElement(Sidebar, props));
  });
  // Lifecycle lists and the other copy's store read land after the first commit.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** The list as drawn: group headers with their counts and every session row, in order. */
function drawnList(): string[] {
  return [
    ...container.querySelectorAll<HTMLElement>(
      "[data-pinned-sessions], [data-settled-sessions], [data-session-card]",
    ),
  ].map((element) => {
    if (element.matches("[data-pinned-sessions]")) return `pinned:${count(element)}`;
    if (element.matches("[data-settled-sessions]")) return `settled:${count(element)}`;
    return element.dataset.sessionCard!;
  });
}

function count(group: HTMLElement): string {
  return group.textContent?.match(/\d+/)?.[0] ?? "";
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(useProjectDiffStats).mockReturnValue(null);
  vi.mocked(useProjectsDiffStats).mockReturnValue([]);
  vi.mocked(useLocalLifecycleMachine).mockReturnValue("local-machine");
  // Nothing is locked until a test locks a copy; earlier tests must not leak their locks.
  vi.mocked(isProjectPasswordLocked).mockImplementation(() => false);
  vi.mocked(isProjectLocked).mockImplementation(() => false);
  vi.mocked(useLockSnapshot).mockReturnValue(NOTHING_LOCKED);
  vi.mocked(useMachineAvailability).mockReturnValue({ available: true, connecting: false });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  remote = rememberRemoteProject("linked-office", {
    id: "host-project",
    cwd: "/repo",
  } as HostProject);
  machine = {
    id: OFFICE,
    environmentId: remote.environmentId,
    endpoint: "ssh://office",
    name: "Office",
  };
  vi.spyOn(connections, "knownRemoteMachine").mockReturnValue(machine);
  realLifecycleClient = lifecycleClient.sessionLifecycleClient;
  const real = realLifecycleClient;
  vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockImplementation((id, ...rest) => ({
    ...real(id, ...rest),
    list: async () => ({
      records: id === OFFICE ? remoteLifecycleRecords : localLifecycleRecords,
      autoSettle: { afterDays: 3 },
    }),
  }));
  // One repository, two computers: the rail folds them and the list is the project's.
  localStorage.setItem(
    "bycoda.projectRepositories",
    JSON.stringify({
      [pathKey(LOCAL)]: "github.com/acme/app",
      [pathKey(remote.key)]: "github.com/acme/app",
    }),
  );
  localStorage.setItem("bycoda.settledSessionsExpanded", "1");
  resetProjectRepositoryReads();
  resetRemoteSessionLifecycleLists();
  props = {
    cwd: LOCAL,
    open: true,
    sessions: [],
    busySessionIds: new Set(),
    approvalSessionIds: new Set(),
    activeSessionId: undefined,
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    recents: [
      { path: LOCAL, openedAt: NOW },
      { path: remote.key, openedAt: NOW - MINUTE },
    ],
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn(),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const fixture = (): Fixture => ({
  localRows: [
    local("L-pin", 30, { pinned: true }),
    local("L-work", 20),
    local("L-idle", 10),
    local("L-old-1", 400),
    local("L-old-2", 500),
  ],
  remoteRows: [
    hosted("R-pin", 40, { pinned: true }),
    hosted("R-idle", 5),
    hosted("R-old-1", 600),
    hosted("R-old-2", 700),
    hosted("R-old-3", 800),
    hosted("R-old-4", 900),
  ],
  localSettled: ["L-old-1", "L-old-2"],
  remoteSettled: ["R-old-1", "R-old-2", "R-old-3", "R-old-4"],
  busy: ["L-work"],
});

describe("one project on two computers", () => {
  it("settled sessions of this computer stay off the loose rows while another copy is open", async () => {
    showProject("remote", fixture());
    await render();
    const drawn = drawnList();
    const shelf = drawn.findIndex((entry) => entry.startsWith("settled:"));
    expect(shelf).toBeGreaterThan(drawn.indexOf("L-idle"));
    // This computer's settled sessions sit on the shelf, never among the loose rows above it.
    expect(drawn.indexOf("L-old-1")).toBeGreaterThan(shelf);
    expect(drawn.indexOf("L-old-2")).toBeGreaterThan(shelf);
    expect(drawn.indexOf("L-idle")).toBeGreaterThanOrEqual(0);
  });

  it("draws the same rows, order and counts whichever copy is open", async () => {
    showProject("local", fixture());
    await render();
    const fromLocal = drawnList();
    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    showProject("remote", fixture());
    await render();
    const fromRemote = drawnList();
    expect(fromLocal).toEqual(fromRemote);
    // Pinned counts both computers' pins, the shelf both computers' settled sessions.
    expect(fromLocal).toContain("pinned:2");
    expect(fromLocal).toContain("settled:6");
    expect(fromLocal).toContain("R-old-4");
    expect(fromLocal).toContain("L-old-2");
  });
});

const lockOnly = (path: string) =>
  vi.fn((candidate: string) => pathKey(candidate) === pathKey(path));

describe("a locked copy", () => {
  it("adds no rows, counts, keyboard steps or lifecycle reads, also right after it is locked", async () => {
    props.onSessionNavigationOrder = vi.fn();
    showProject("local", fixture());
    await render();
    expect(drawnList()).toContain("R-idle");
    expect(drawnList()).toContain("pinned:2");
    const reads = () =>
      vi.mocked(lifecycleClient.sessionLifecycleClient).mock.calls.filter(([id]) => id === OFFICE)
        .length;
    expect(reads()).toBeGreaterThan(0);
    const before = reads();
    // A lock changes the lock snapshot the sidebar reads, then the answer for the copy.
    vi.mocked(isProjectPasswordLocked).mockImplementation(lockOnly(remote.key));
    vi.mocked(useLockSnapshot).mockReturnValue({ locked: true } as never);
    // The sidebar is memoized: a store change re-renders it, here an unrelated prop does.
    props = { ...props, onTabChange: vi.fn() };
    await render();
    expect(drawnList().filter((entry) => entry.startsWith("R-"))).toEqual([]);
    expect(drawnList()).toContain("pinned:1");
    expect(drawnList()).toContain("settled:2");
    const stepped = vi.mocked(props.onSessionNavigationOrder!).mock.lastCall![0];
    expect(stepped.map((item) => item.cwd)).not.toContain(remote.key);
    expect(reads()).toBe(before);
  });

  it.each(["password lock", "group lock"] as const)(
    "is left out from the start by the %s",
    async (kind) => {
      const lock = kind === "password lock" ? isProjectPasswordLocked : isProjectLocked;
      vi.mocked(lock).mockImplementation(lockOnly(remote.key));
      showProject("local", fixture());
      await render();
      expect(drawnList().filter((entry) => entry.startsWith("R-"))).toEqual([]);
      expect(drawnList()).toContain("settled:2");
      expect(
        vi.mocked(lifecycleClient.sessionLifecycleClient).mock.calls.some(([id]) => id === OFFICE),
      ).toBe(false);
    },
  );
});

describe("the same session id on two computers", () => {
  const same = () => {
    const data = fixture();
    data.localRows = [local("same", 3), local("L-other", 8)];
    data.remoteRows = [hosted("same", 4), hosted("R-other", 9)];
    data.localSettled = [];
    data.remoteSettled = [];
    data.busy = [];
    return data;
  };

  it("lists both as separate rows and opens each on its own computer", async () => {
    props.onSelectListedSession = vi.fn();
    showProject("local", same());
    await render();
    const rows = container.querySelectorAll<HTMLElement>('[data-session-card="same"]');
    expect(rows).toHaveLength(2);
    const remoteRow = [...rows].find((row) => row.closest("[data-session-copy]"))!;
    await act(async () => remoteRow.querySelector<HTMLElement>("[data-session-select]")!.click());
    expect(props.onSelectListedSession).toHaveBeenCalledExactlyOnceWith("same", remote.key, {
      keepOpen: false,
    });
    const localRow = [...rows].find((row) => !row.closest("[data-session-copy]"))!;
    await act(async () => localRow.querySelector<HTMLElement>("[data-session-select]")!.click());
    expect(props.onSelectSession).toHaveBeenCalledWith("same", expect.anything());
  });

  it("sends a menu action to the Host that owns the row", async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const client = connections.sessionAccessForMachine(OFFICE, false, true);
    vi.spyOn(connections, "sessionAccessForMachine").mockReturnValue({ ...client, update });
    props.onArchiveSession = vi.fn();
    showProject("local", same());
    await render();
    const rows = container.querySelectorAll<HTMLElement>('[data-session-card="same"]');
    const remoteRow = [...rows].find((row) => row.closest("[data-session-copy]"))!;
    act(() =>
      remoteRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const archive = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Archive",
    )!;
    await act(async () => archive.click());
    expect(update).toHaveBeenCalledExactlyOnceWith("same", {
      projectId: remote.projectId,
      authorityGeneration: undefined,
      archived: true,
    });
    expect(props.onArchiveSession).not.toHaveBeenCalled();
  });
});

describe("a computer whose settled marks are unknown", () => {
  it("keeps its running, waiting and unread sessions and holds back the rest until it answers", async () => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    vi.mocked(lifecycleClient.sessionLifecycleClient).mockImplementation((id, ...rest) => ({
      ...realLifecycleClient(id, ...rest),
      list: async () => {
        if (id === OFFICE) await answered;
        return {
          records: id === OFFICE ? remoteLifecycleRecords : localLifecycleRecords,
          autoSettle: { afterDays: 3 },
        };
      },
    }));
    const data = fixture();
    data.remoteRows = [
      hosted("R-work", 3, { status: "running" }),
      hosted("R-input", 4, { status: "running", needsInput: true }),
      hosted("R-unread", 6),
      hosted("R-quiet-1", 700),
      hosted("R-quiet-2", 800),
    ];
    data.remoteSettled = ["R-quiet-2"];
    props.unseenFinishedIds = new Set(["R-unread"]);
    showProject("local", data);
    await render();
    const before = drawnList();
    expect(before).toEqual(expect.arrayContaining(["R-work", "R-input", "R-unread", "L-idle"]));
    expect(before).not.toContain("R-quiet-1");
    expect(before).not.toContain("R-quiet-2");
    expect(before.find((entry) => entry.startsWith("settled:"))).toBe("settled:2");
    await act(async () => {
      answer();
      await answered;
    });
    await render();
    const after = drawnList();
    expect(after).toContain("R-quiet-1");
    expect(after.slice(after.findIndex((entry) => entry.startsWith("settled:")))).toContain(
      "R-quiet-2",
    );
  });
});

describe("a computer that goes offline", () => {
  it("keeps its rows in place, dimmed and idle, and out of the actions", async () => {
    showProject("local", fixture());
    await render();
    const online = drawnList();
    props.lastSessionsRemoteRows = railRows(fixture().remoteRows, false);
    await render();
    expect(drawnList()).toEqual(online);
    const dimmed = container
      .querySelector('[data-session-card="R-idle"]')!
      .closest("[data-session-copy]")!;
    expect(dimmed.className).toContain("opacity-60");
  });
});

describe("the open copy cannot list its sessions", () => {
  const list = () => drawnList().filter((entry) => entry.startsWith("L-"));

  it("keeps the other computer's list and shows its notice above it while the open machine is off", async () => {
    vi.mocked(useMachineAvailability).mockReturnValue({ available: false, reason: "turned-off" });
    showProject("remote", fixture());
    await render();
    expect(list()).toEqual(expect.arrayContaining(["L-pin", "L-work", "L-idle"]));
    expect(container.querySelector("[data-machine-unavailable]")).not.toBeNull();
  });

  it("keeps the other computer's list while the open machine's sessions are still loading", async () => {
    showProject("remote", fixture());
    vi.spyOn(connections, "useRemoteProjectSessions").mockReturnValue({
      machine,
      sessions: [],
      loaded: false,
      machinesLoaded: true,
      failed: false,
      dataState: { phase: "loading" },
      confirmPin: vi.fn(),
      refresh: vi.fn(),
    } as unknown as ReturnType<typeof connections.useRemoteProjectSessions>);
    await render();
    expect(list()).toEqual(expect.arrayContaining(["L-pin", "L-work", "L-idle"]));
    // The open machine's own rows are not here yet: nothing replaces the list while they load.
    expect(container.querySelector("[data-machine-unavailable]")).toBeNull();
  });

  it("still replaces the list by the notice when no other computer has rows to show", async () => {
    vi.mocked(useMachineAvailability).mockReturnValue({ available: false, reason: "turned-off" });
    const data = fixture();
    data.localRows = [];
    data.localSettled = [];
    showProject("remote", data);
    await render();
    expect(list()).toEqual([]);
    expect(container.querySelector("[data-machine-unavailable]")).not.toBeNull();
  });
});

describe("Archive all and Delete all on the shared shelf", () => {
  const requests: AppConfirmRequest[] = [];
  let unregister: (() => void) | undefined;
  let access: { update: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    requests.length = 0;
    unregister = registerAppConfirmHost(async (request) => {
      requests.push(request);
      return true;
    });
    access = {
      update: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const client = connections.sessionAccessForMachine(OFFICE, false, true);
    vi.spyOn(connections, "sessionAccessForMachine").mockReturnValue({
      ...client,
      ...access,
    } as unknown as ReturnType<typeof connections.sessionAccessForMachine>);
    props.onDeleteSessionNow = vi.fn().mockResolvedValue(true);
    props.onArchiveSession = vi.fn().mockResolvedValue(true);
    props.onArchiveSessions = vi.fn();
    props.onDeleteSessions = vi.fn();
  });
  afterEach(() => unregister?.());

  async function openShelfMenu(action: "Archive all" | "Delete all") {
    const header = container.querySelector<HTMLElement>(
      "[data-settled-sessions] [data-folder-row]",
    )!;
    act(() =>
      header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent === action,
    )!;
    await act(async () => item.click());
  }

  it("deletes each computer's settled rows on its own Host after one confirmation naming both counts", async () => {
    showProject("local", fixture());
    await render();
    await openShelfMenu("Delete all");
    expect(requests).toHaveLength(1);
    expect(requests[0].title).toBe("Delete 6 conversations?");
    expect(requests[0].message).toContain("This computer: 2");
    expect(requests[0].message).toMatch(/: 4/);
    expect(vi.mocked(props.onDeleteSessionNow!).mock.calls.map(([id]) => id)).toEqual([
      "L-old-1",
      "L-old-2",
    ]);
    expect(access.delete.mock.calls.map(([id]) => id).sort()).toEqual([
      "R-old-1",
      "R-old-2",
      "R-old-3",
      "R-old-4",
    ]);
    expect(access.delete.mock.calls.every(([, project]) => project === remote.projectId)).toBe(
      true,
    );
  });

  it("reaches the same rows from the other copy", async () => {
    showProject("remote", fixture());
    await render();
    await openShelfMenu("Delete all");
    expect(requests[0].title).toBe("Delete 6 conversations?");
    expect(vi.mocked(props.onDeleteSessionNow!).mock.calls).toHaveLength(2);
    expect(access.delete).toHaveBeenCalledTimes(4);
  });

  it("skips a running session and counts it in no computer's line", async () => {
    const data = fixture();
    data.busy = ["L-old-2"];
    showProject("local", data);
    await render();
    await openShelfMenu("Delete all");
    expect(requests[0].title).toBe("Delete 5 conversations?");
    expect(requests[0].message).toContain("1 running conversation will be skipped.");
    expect(requests[0].message).toContain("This computer: 1");
    expect(vi.mocked(props.onDeleteSessionNow!).mock.calls.map(([id]) => id)).toEqual(["L-old-1"]);
    expect(access.delete).toHaveBeenCalledTimes(4);
  });

  it("never acts on or counts an unreachable computer's rows", async () => {
    const data = fixture();
    showProject("local", data);
    props.lastSessionsRemoteRows = railRows(data.remoteRows, false);
    await render();
    await openShelfMenu("Delete all");
    // Only this computer's rows are left: they keep the existing delete flow and its confirmation.
    expect(requests).toHaveLength(0);
    expect(props.onDeleteSessions).toHaveBeenCalledExactlyOnceWith(["L-old-1", "L-old-2"]);
    expect(access.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["another computer", OFFICE],
    ["this computer", "local-machine"],
  ])(
    "leaves out the rows of %s while its settled marks are only the stored ones",
    async (_name, silent) => {
      const data = fixture();
      showProject("local", data);
      saveLifecycleMarks(OFFICE, remoteLifecycleRecords);
      const reported = vi.mocked(lifecycleClient.sessionLifecycleClient).getMockImplementation()!;
      vi.mocked(lifecycleClient.sessionLifecycleClient).mockImplementation((id, ...rest) => ({
        ...reported(id, ...rest),
        ...(id === silent ? { list: () => new Promise<never>(() => {}) } : {}),
      }));
      await render();
      expect(drawnList()).toContain("settled:6");
      await openShelfMenu("Delete all");
      if (silent === OFFICE) {
        expect(props.onDeleteSessions).toHaveBeenCalledExactlyOnceWith(["L-old-1", "L-old-2"]);
        expect(access.delete).not.toHaveBeenCalled();
      } else {
        expect(requests[0].title).toBe("Delete 4 conversations?");
        expect(props.onDeleteSessionNow).not.toHaveBeenCalled();
        expect(access.delete).toHaveBeenCalledTimes(4);
      }
    },
  );

  it("keeps one computer's result when the other fails", async () => {
    const show = vi.spyOn(toast, "show").mockReturnValue("shelf-toast");
    access.delete.mockRejectedValue(new Error("Host refused"));
    showProject("local", fixture());
    await render();
    await openShelfMenu("Delete all");
    expect(vi.mocked(props.onDeleteSessionNow!)).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenCalled();
  });

  it("archives on each owner and keeps going when one computer fails", async () => {
    access.update.mockRejectedValue(new Error("Host refused"));
    showProject("local", fixture());
    await render();
    await openShelfMenu("Archive all");
    expect(props.onArchiveSessions).toHaveBeenCalledExactlyOnceWith(["L-old-1", "L-old-2"], true);
    expect(access.update).toHaveBeenCalled();
    expect(
      access.update.mock.calls.every(([, patch]) => (patch as { archived?: boolean }).archived),
    ).toBe(true);
  });
});

describe("sorting a long project list", () => {
  it("sorts once per change, not on every render", async () => {
    const data = fixture();
    data.localRows = Array.from({ length: 300 }, (_, index) => local(`L-${index}`, index + 1));
    data.remoteRows = Array.from({ length: 300 }, (_, index) => hosted(`R-${index}`, index + 1));
    data.localSettled = [];
    data.remoteSettled = [];
    data.busy = [];
    showProject("local", data);
    await render();
    const settledCalls = vi.mocked(compareSessionSummaries).mock.calls.length;
    // 600 rows: a handful of sorts at n log n comparisons each, not one per render.
    expect(settledCalls).toBeLessThan(600 * 10 * 6);
    for (let round = 0; round < 5; round += 1) await render();
    expect(vi.mocked(compareSessionSummaries).mock.calls.length).toBe(settledCalls);
  });
});

describe("All sessions remote settled marks", () => {
  it("uses cached settled marks when remote rail rows are not fresh yet", async () => {
    globalSessionListPrefs.save({
      view: { groupBy: "none", sort: "newest" },
      collapsed: [],
      scopedProjects: [],
    });
    const active = hosted("R-active", 2);
    const settledFailed = hosted("R-settled-failed", 60 * 24 * 10, { issue: "failed" });
    saveLifecycleMarks(OFFICE, [settledRecord("R-settled-failed")]);
    vi.mocked(lifecycleClient.sessionLifecycleClient).mockImplementation((id, ...rest) => ({
      ...realLifecycleClient(id, ...rest),
      list: () => new Promise(() => {}),
    }));
    props.lastSessionsOpen = true;
    props.lastSessionsRemoteRows = railRows([active, settledFailed], false);
    props.lastSessionsData = {
      rows: [
        remoteSessionSummary(active, remote.key),
        remoteSessionSummary(settledFailed, remote.key),
      ],
      loading: false,
      error: null,
      refresh: vi.fn(),
    };
    await render();
    const list = drawnList();
    const shelfIndex = list.findIndex((entry) => entry.startsWith("settled:"));
    expect(shelfIndex).toBeGreaterThan(-1);
    expect(list.slice(0, shelfIndex)).toContain("R-active");
    expect(list.slice(0, shelfIndex)).not.toContain("R-settled-failed");
  });

  it("holds back remote rows with unknown settled marks in All sessions until the remote Host answers", async () => {
    globalSessionListPrefs.save({
      view: { groupBy: "none", sort: "newest" },
      collapsed: [],
      scopedProjects: [],
    });
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const running = hosted("R-work", 1, { status: "running" });
    const activeIdle = hosted("R-active", 5);
    const settledFailed = hosted("R-settled-failed", 60 * 24 * 10, { issue: "failed" });
    remoteLifecycleRecords = [settledRecord("R-settled-failed")];
    vi.mocked(lifecycleClient.sessionLifecycleClient).mockImplementation((id, ...rest) => ({
      ...realLifecycleClient(id, ...rest),
      list: async () => {
        if (id === OFFICE) await answered;
        return {
          records: id === OFFICE ? remoteLifecycleRecords : localLifecycleRecords,
          autoSettle: { afterDays: 3 },
        };
      },
    }));
    props.lastSessionsOpen = true;
    props.busySessionIds = new Set(["R-work"]);
    props.lastSessionsRemoteRows = railRows([running, activeIdle, settledFailed], true);
    props.lastSessionsData = {
      rows: [
        remoteSessionSummary(running, remote.key),
        remoteSessionSummary(activeIdle, remote.key),
        remoteSessionSummary(settledFailed, remote.key),
      ],
      loading: false,
      error: null,
      refresh: vi.fn(),
    };
    await render();
    const before = drawnList();
    expect(before).toContain("R-work");
    expect(before).not.toContain("R-settled-failed");
    expect(before).not.toContain("R-active");

    await act(async () => {
      answer();
      await answered;
    });
    await render();
    const after = drawnList();
    const shelfIndex = after.findIndex((entry) => entry.startsWith("settled:"));
    expect(shelfIndex).toBeGreaterThan(-1);
    expect(after.slice(0, shelfIndex)).toContain("R-active");
    expect(after.slice(0, shelfIndex)).not.toContain("R-settled-failed");
  });
});
