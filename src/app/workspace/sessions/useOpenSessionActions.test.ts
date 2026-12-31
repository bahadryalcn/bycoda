// @vitest-environment happy-dom
vi.mock("../../model/sessionWindowOwnership", () => ({
  remoteSessionOwnershipKey: (project: string, id: string) => `remote:${project}:${id}`,
  reserveSessionWindow: vi.fn(async () => async () => {}),
}));
import { rememberRemoteSession } from "../../../features/connections/model/connections";
import { sideQuestionAsked } from "../../../features/connections/model/sideQuestions";
import { reserveSessionWindow } from "../../model/sessionWindowOwnership";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newDefaultSession, type Session } from "../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import {
  clearComposerDraft,
  setComposerAttachments,
  setComposerDraft,
} from "../../../features/sessions/model/draftCache";
import { leafIds, newTab, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { normalizeSessionPreview } from "../../../features/workspace/model/sessionPreview";
import { useOpenSessionActions, type OpenSessionActionsDeps } from "./useOpenSessionActions";
import { toast } from "../../../shared/ui/ToastRegion";
vi.mock("../../../shared/ui/ToastRegion", () => ({ toast: { show: vi.fn() } }));

let root: Root;
let container: HTMLDivElement;
let actions: ReturnType<typeof useOpenSessionActions>;
let deps: OpenSessionActionsDeps;
let sessions: Session[];
let active: string;
let currentNavigation: boolean;

function session(id: string, cwd = "/preview-project"): Session {
  return { ...newDefaultSession(cwd), id, title: id };
}

function Harness() {
  actions = useOpenSessionActions(deps);
  return null;
}

it("carries the Room privacy mutation through a history open", async () => {
  await act(async () => {
    await actions.onSelectHistorySession(sessions[0].id, { workspaceRequestId: "native-pending" });
  });
  expect(deps.followProject).toHaveBeenCalledWith(sessions[0].cwd, expect.anything());
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(toast.show).mockClear();
  sessions = Array.from({ length: 12 }, (_, i) => session(`session-${i}`));
  resetSessionsStore(sessions);
  active = "";
  currentNavigation = true;
  const tabsRef = { current: [] as WorkspaceTab[] };
  deps = {
    sessions,
    tabsRef,
    setTabs: (update) => {
      const next = typeof update === "function" ? update(tabsRef.current) : update;
      tabsRef.current = next.map(normalizeSessionPreview);
    },
    setActiveTabId: (id) => {
      active = id;
    },
    setProjectTerminalFocused: vi.fn(),
    setComposerFocused: vi.fn(),
    setInspectedWorkerId: vi.fn(),
    followProject: vi.fn(),
    appendTab: (tab) => {
      tabsRef.current = [...tabsRef.current, tab];
    },
    insertBesideActive: (tabs, tab) => [...tabs, tab],
    ensureOpenSession: vi.fn(async (id) => sessions.find((entry) => entry.id === id) ?? null),
    focusOpenSession: (id) => {
      const tab = tabsRef.current.find((entry) => leafIds(entry.layout).includes(id));
      if (!tab) return false;
      active = tab.id;
      return true;
    },
    replaceBlankPaneWithSession: vi.fn(() => false),
    linkedSessionUpdatesRef: { current: new Map() },
    revealLinkedSessionUpdate: vi.fn(),
    orchestrator: {
      forSession: () => undefined,
    } as unknown as OpenSessionActionsDeps["orchestrator"],
    workspaceNavigation: { cancel: vi.fn(), captureRequest: () => () => currentNavigation },
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(createElement(Harness)));
});

afterEach(() => {
  act(() => root.unmount());
  for (const entry of sessions) clearComposerDraft(entry.id);
  resetSessionsStore([]);
  container.remove();
  vi.unstubAllGlobals();
});

async function preview(id: string) {
  await act(async () => {
    await actions.onPreviewHistorySession(id);
  });
}

it("browses ten sessions in one stable slot and leaves the last selected", async () => {
  for (let i = 0; i < 10; i++) await preview(sessions[i].id);
  expect(deps.tabsRef.current).toHaveLength(1);
  expect(deps.tabsRef.current[0].previewSessionId).toBe(sessions[9].id);
  expect(deps.tabsRef.current[0].id).toBe(active);
  expect(deps.replaceBlankPaneWithSession).toHaveBeenCalledTimes(1);
});

it("keeps text and attachments immediately, even if the text is later cleared", async () => {
  await preview(sessions[0].id);
  act(() => setComposerDraft(sessions[0].id, "a draft"));
  act(() => setComposerDraft(sessions[0].id, ""));
  await preview(sessions[1].id);
  act(() => setComposerAttachments(sessions[1].id, [{ name: "file.txt" } as never]));
  await preview(sessions[2].id);
  expect(deps.tabsRef.current).toHaveLength(3);
  expect(deps.tabsRef.current.map((tab) => tab.previewSessionId)).toEqual([
    undefined,
    undefined,
    sessions[2].id,
  ]);
});

it("keeps a preview once the owner asks a side question in it", async () => {
  await preview(sessions[0].id);
  // A question in another chat says nothing about this one.
  act(() => sideQuestionAsked(sessions[5].id));
  expect(deps.tabsRef.current[0].previewSessionId).toBe(sessions[0].id);
  act(() => sideQuestionAsked(sessions[0].id));
  await preview(sessions[1].id);
  expect(deps.tabsRef.current.map((tab) => tab.previewSessionId)).toEqual([
    undefined,
    sessions[1].id,
  ]);
  expect(leafIds(deps.tabsRef.current[0].layout)).toEqual([sessions[0].id]);
});

it("keeps all ten sessions when the user works in each", async () => {
  for (let i = 0; i < 10; i++) {
    await preview(sessions[i].id);
    act(() => setComposerDraft(sessions[i].id, "work"));
  }
  expect(deps.tabsRef.current).toHaveLength(10);
  expect(deps.tabsRef.current.every((tab) => !tab.previewSessionId)).toBe(true);
});

it("focuses existing tabs without duplicates and supports explicit keep-open", async () => {
  await preview(sessions[0].id);
  await act(async () => {
    await actions.onPreviewHistorySession(sessions[0].id, { keepOpen: true });
  });
  await preview(sessions[1].id);
  await preview(sessions[0].id);
  expect(deps.tabsRef.current).toHaveLength(2);
  expect(deps.tabsRef.current[0].previewSessionId).toBeUndefined();
  expect(active).toBe(deps.tabsRef.current[0].id);
});

it("does not replace another project's preview or a busy session", async () => {
  sessions[1].cwd = "/other-project";
  sessions[2].busy = true;
  await preview(sessions[0].id);
  await preview(sessions[1].id);
  await preview(sessions[2].id);
  await preview(sessions[3].id);
  expect(deps.tabsRef.current).toHaveLength(3);
  expect(
    deps.tabsRef.current.some(
      (tab) => leafIds(tab.layout).includes(sessions[2].id) && !tab.previewSessionId,
    ),
  ).toBe(true);
});

it("ignores slow earlier opens and navigation superseded by a project change", async () => {
  sessions[0].cwd = "/project-a";
  sessions[1].cwd = "/project-b";
  let resolve!: (value: Session) => void;
  deps.ensureOpenSession = vi.fn((id: string) =>
    id === sessions[0].id
      ? new Promise<Session>((yes) => {
          resolve = yes;
        })
      : Promise.resolve(sessions[1]),
  );
  act(() => root.render(createElement(Harness)));
  let pending!: Promise<unknown>;
  act(() => {
    pending = actions.onPreviewHistorySession(sessions[0].id);
  });
  await preview(sessions[1].id);
  await act(async () => {
    resolve(sessions[0]);
    await pending;
  });
  expect(deps.tabsRef.current).toHaveLength(1);
  expect(deps.tabsRef.current[0].previewSessionId).toBe(sessions[1].id);
  expect(deps.followProject).toHaveBeenCalledTimes(1);
  expect(deps.followProject).toHaveBeenLastCalledWith("/project-b");
  act(() => {
    pending = actions.onPreviewHistorySession(sessions[0].id);
  });
  currentNavigation = false;
  await act(async () => {
    resolve(sessions[0]);
    await pending;
  });
  expect(deps.tabsRef.current[0].previewSessionId).toBe(sessions[1].id);
});

it("opens a listed inbox discussion for the owner, but never for a Room", async () => {
  const ask = sessions[0];
  ask.inboxAsk = {
    key: "github:example.com:/shop/app/issues/1",
    title: "Filters reset",
    url: "https://example.com/shop/app/issues/1",
    provider: "github",
  };
  await act(async () => {
    await expect(
      actions.onSelectHistorySession(ask.id, { workspaceRequestId: "native-pending" }),
    ).rejects.toThrow("Room session is unavailable.");
  });
  expect(deps.tabsRef.current).toEqual([]);
  await act(async () => {
    expect(await actions.onSelectHistorySession(ask.id)).toBe(true);
  });
  expect(leafIds(deps.tabsRef.current[0].layout)).toEqual([ask.id]);
});

it("opens side-by-side sessions as a kept composition", async () => {
  await preview(sessions[0].id);
  await act(async () => {
    await actions.onOpenSessionsSideBySide([sessions[0].id, sessions[1].id]);
  });
  const tab = deps.tabsRef.current.find((entry) => entry.id === active)!;
  expect(leafIds(tab.layout)).toEqual(expect.arrayContaining([sessions[0].id, sessions[1].id]));
  expect(tab.previewSessionId).toBeUndefined();
});

it("rejects an oversized composition explicitly before loading or changing any tabs", async () => {
  await actions.onOpenSessionsSideBySide(sessions.slice(0, 10).map((entry) => entry.id));
  expect(toast.show).toHaveBeenCalledWith({
    tone: "warning",
    message: "Select at most 9 sessions to open side by side.",
  });
  expect(deps.ensureOpenSession).not.toHaveBeenCalled();
  expect(deps.tabsRef.current).toEqual([]);
  expect(deps.workspaceNavigation.cancel).not.toHaveBeenCalled();
});

it("opens all nine distinct requests and ignores duplicate IDs without dropping a session", async () => {
  const ids = sessions.slice(0, 9).map((entry) => entry.id);
  await actions.onOpenSessionsSideBySide([...ids, ids[0]]);
  expect(toast.show).not.toHaveBeenCalled();
  expect(deps.ensureOpenSession).toHaveBeenCalledTimes(9);
  expect(new Set(leafIds(deps.tabsRef.current[0].layout))).toEqual(new Set(ids));
});

it("preserves existing kept tabs", async () => {
  const kept = newTab(sessions[0].id);
  deps.tabsRef.current = [kept];
  await preview(sessions[1].id);
  await preview(sessions[2].id);
  expect(deps.tabsRef.current[0]).toBe(kept);
  expect(deps.tabsRef.current).toHaveLength(2);
});

it("keeps a preview when its workspace gains an editor", async () => {
  await preview(sessions[0].id);
  act(() =>
    deps.setTabs((tabs) =>
      tabs.map((tab) => ({
        ...tab,
        editorPanes: [
          {
            id: "editor",
            activeFileId: "file",
            files: [{ id: "file", path: "a.ts", cwd: sessions[0].cwd }],
          },
        ],
      })),
    ),
  );
  await preview(sessions[1].id);
  expect(deps.tabsRef.current).toHaveLength(2);
  expect(deps.tabsRef.current[0].editorPanes[0].files[0].path).toBe("a.ts");
  expect(deps.tabsRef.current[0].previewSessionId).toBeUndefined();
});

it("does not create a local pane when another window owns the requested session", async () => {
  vi.mocked(reserveSessionWindow).mockResolvedValueOnce(null);
  let opened: boolean | undefined;
  await act(async () => {
    opened = await actions.onSelectHistorySession(sessions[0].id);
  });
  expect(deps.tabsRef.current).toHaveLength(0);
  expect(deps.replaceBlankPaneWithSession).not.toHaveBeenCalled();
  // The owning window was focused, so the conversation did open.
  expect(opened).toBe(true);
});

it("reports whether a history conversation opened", async () => {
  let missing: boolean | undefined;
  let opened: boolean | undefined;
  let focused: boolean | undefined;
  await act(async () => {
    missing = await actions.onSelectHistorySession("deleted-session");
    opened = await actions.onSelectHistorySession(sessions[0].id);
    focused = await actions.onSelectHistorySession(sessions[0].id);
  });
  expect(missing).toBe(false);
  expect(opened).toBe(true);
  expect(focused).toBe(true);
  expect(deps.tabsRef.current).toHaveLength(1);
});

it("says that a conversation is unavailable, but not when a newer open replaced it", async () => {
  const onUnavailable = vi.fn();
  await act(async () => {
    expect(await actions.onSelectHistorySession("deleted-session", { onUnavailable })).toBe(false);
  });
  expect(onUnavailable).toHaveBeenCalledOnce();

  onUnavailable.mockClear();
  await act(async () => {
    const replaced = actions.onSelectHistorySession("deleted-session", { onUnavailable });
    expect(await actions.onSelectHistorySession(sessions[0].id, { onUnavailable })).toBe(true);
    expect(await replaced).toBe(false);
  });
  expect(onUnavailable).not.toHaveBeenCalled();

  currentNavigation = false;
  await act(async () => {
    await actions.onSelectHistorySession("deleted-session", { onUnavailable });
  });
  expect(onUnavailable).not.toHaveBeenCalled();
});

it("reports a conversation as shown only when this window shows that conversation", async () => {
  const onShown = vi.fn();
  const open = (id: string, preview = false) =>
    act(async () => {
      expect(await actions.onSelectHistorySession(id, { onShown, preview })).toBe(true);
    });
  // Another window has it: the conversation was loaded here, but it is not shown here.
  vi.mocked(reserveSessionWindow).mockResolvedValueOnce(null);
  await open(sessions[0].id);
  expect(deps.ensureOpenSession).toHaveBeenCalledWith(sessions[0].id);
  expect(onShown).not.toHaveBeenCalled();

  // A new tab, its focus, a new preview and a replaced preview.
  await open(sessions[0].id);
  await open(sessions[0].id);
  await open(sessions[1].id, true);
  await open(sessions[2].id, true);
  vi.mocked(deps.replaceBlankPaneWithSession).mockReturnValueOnce(true);
  await open(sessions[3].id);
  expect(onShown.mock.calls.flat()).toEqual([0, 0, 1, 2, 3].map((index) => sessions[index].id));

  // A child and a worker open through another conversation.
  onShown.mockClear();
  sessions[4].modelSettings = {
    delegationParent: JSON.stringify({
      parentSessionId: sessions[0].id,
      runId: "r",
      kind: "subagent",
      model: "m",
      startedAt: 1,
    }),
  };
  sessions[5].orchestrationLeadId = sessions[0].id;
  await open(sessions[4].id);
  await open(sessions[5].id);
  expect(onShown).not.toHaveBeenCalled();
});

it("releases an in-flight reservation when navigation becomes stale", async () => {
  let resolve!: (value: (retain?: boolean) => Promise<void>) => void;
  const release = vi.fn(async () => {});
  vi.mocked(reserveSessionWindow).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const opened = actions.onSelectHistorySession(sessions[0].id);
  await vi.waitFor(() => expect(reserveSessionWindow).toHaveBeenCalled());
  currentNavigation = false;
  await act(async () => {
    resolve(release);
    await opened;
  });
  expect(release).toHaveBeenCalledWith(false);
  expect(deps.tabsRef.current).toHaveLength(0);
});

it.each(["advisor", "subagent"] as const)(
  "never opens a delegated %s as a workspace tab",
  async (kind) => {
    sessions[1].modelSettings = {
      delegationParent: JSON.stringify({
        parentSessionId: sessions[0].id,
        runId: "r",
        kind,
        model: "m",
        startedAt: 1,
      }),
    };
    await act(async () => actions.onSelectHistorySession(sessions[1].id));
    expect(deps.tabsRef.current.flatMap((tab) => leafIds(tab.layout))).toContain(sessions[0].id);
    await act(async () =>
      actions.onOpenSessionsSideBySide([sessions[0].id, sessions[1].id, sessions[2].id]),
    );
    expect(deps.tabsRef.current.flatMap((tab) => leafIds(tab.layout))).not.toContain(
      sessions[1].id,
    );
    expect(deps.tabsRef.current.flatMap((tab) => leafIds(tab.layout))).toContain(sessions[0].id);
  },
);

it("does not navigate for missing or cyclic parents", async () => {
  for (const parentId of ["missing", sessions[1].id]) {
    sessions[1].modelSettings = {
      delegationParent: JSON.stringify({
        parentSessionId: parentId,
        runId: "r",
        kind: "advisor",
        model: "m",
        startedAt: 1,
      }),
    };
    const onUnavailable = vi.fn();
    await act(async () => actions.onSelectHistorySession(sessions[1].id, { onUnavailable }));
    expect(deps.tabsRef.current).toHaveLength(0);
    expect(onUnavailable).toHaveBeenCalledOnce();
  }
});

it("opens an already mapped remote parent shell for a remote child", async () => {
  sessions[0].cwd = sessions[1].cwd = "remote://environment/repo";
  sessions[1].modelSettings = {
    delegationParent: JSON.stringify({
      parentSessionId: "remote-parent",
      runId: "r",
      kind: "advisor",
      model: "m",
      startedAt: 1,
    }),
  };
  rememberRemoteSession(sessions[0].id, "remote-parent");
  rememberRemoteSession(sessions[1].id, "remote-child");
  resetSessionsStore(sessions);
  try {
    await act(async () => actions.onSelectHistorySession(sessions[1].id));
    expect(deps.tabsRef.current.flatMap((tab) => leafIds(tab.layout))).toContain(sessions[0].id);
    expect(deps.tabsRef.current.flatMap((tab) => leafIds(tab.layout))).not.toContain(
      sessions[1].id,
    );
  } finally {
    rememberRemoteSession(sessions[0].id);
    rememberRemoteSession(sessions[1].id);
  }
});

it("does not write the tab state for a session that no tab previews", () => {
  deps.tabsRef.current = [newTab("session-0"), newTab("session-1")];
  const write = vi.spyOn(deps, "setTabs");
  act(() => root.render(createElement(Harness, { key: "spied" })));
  act(() => actions.onKeepSession("session-0"));
  expect(write).not.toHaveBeenCalled();
});

it("keeps a preview tab that is written but not yet in the committed tab list", () => {
  const queued: ((tabs: WorkspaceTab[]) => WorkspaceTab[])[] = [];
  const committed = [newTab("session-1")];
  deps.tabsRef.current = committed;
  deps.setTabs = (update) => {
    if (typeof update === "function") queued.push(update);
  };
  act(() => root.render(createElement(Harness, { key: "queued" })));
  act(() => actions.onKeepSession("session-0"));
  const preview = { ...newTab("session-0"), previewSessionId: "session-0" };
  const next = queued.reduce((tabs, update) => update(tabs), [...committed, preview]);
  expect(next.find((tab) => tab.id === preview.id)?.previewSessionId).toBeUndefined();
});
