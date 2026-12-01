// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  getSessions,
  resetSessionsStore,
  setSessions,
} from "../../../features/sessions/model/sessionsStore";
import {
  registerRemoteSessionActions,
  remoteSessionActions,
} from "../../../features/connections/model/remoteSessionActions";
import { useQuickSessionLaunch, type QuickSessionLaunchDeps } from "./useQuickSessionLaunch";

vi.mock("../control/appRequest", () => ({ readRequestedChat: vi.fn(async () => undefined) }));

const launchDeps = (
  overrides: Pick<QuickSessionLaunchDeps, "submitSession"> & Partial<QuickSessionLaunchDeps>,
): QuickSessionLaunchDeps => ({
  appendTab: vi.fn(),
  onSaveDraft: vi.fn(() => true),
  tabsRef: { current: [] },
  setTabs: vi.fn(),
  setActiveTabId: vi.fn(),
  setComposerFocused: vi.fn(),
  setSearchViewOpen: vi.fn(),
  setInboxViewOpen: vi.fn(),
  setNotesViewOpen: vi.fn(),
  setAutomationsViewOpen: vi.fn(),
  setSidebarTab: vi.fn(),
  setProjectCwd: vi.fn(),
  setRecents: vi.fn(),
  ...overrides,
});

it("saves a quick draft once the new conversation's pane is open", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSessionsStore([]);
  const release = vi.fn();
  const deps = launchDeps({
    submitSession: vi.fn(() => true),
    onSaveDraft: vi.fn((id: string) => !!remoteSessionActions(id)),
  });
  let launch!: ReturnType<typeof useQuickSessionLaunch>["launchQuickSession"];
  function Harness() {
    launch = useQuickSessionLaunch(deps).launchQuickSession;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      const saved = launch(
        { cwd: "/repo", harness: "codex", prompt: "later", reveal: false, draft: true },
        "draft-delivery",
      );
      await vi.waitFor(() => expect(deps.appendTab).toHaveBeenCalledOnce());
      release.mockImplementation(
        registerRemoteSessionActions("draft-delivery", {
          buildPlan: vi.fn(),
          submit: vi.fn(() => true),
          saveDraft: vi.fn(),
          stop: vi.fn(),
          rewind: vi.fn(async () => true),
          compact: vi.fn(() => true),
          approve: vi.fn(),
          answer: vi.fn(),
        }),
      );
      await saved;
    });
    expect(deps.onSaveDraft).toHaveBeenCalledOnce();
    expect(getSessions()[0]).toMatchObject({ id: "draft-delivery", quickLaunchAccepted: true });
  } finally {
    release();
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("saves a waiting Orchestrator launch as a draft and starts no turn", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSessionsStore([]);
  const deps = launchDeps({ submitSession: vi.fn(() => true) });
  const release = registerRemoteSessionActions("waiting", {
    buildPlan: vi.fn(),
    submit: vi.fn(() => true),
    saveDraft: vi.fn(),
    stop: vi.fn(),
    rewind: vi.fn(async () => true),
    compact: vi.fn(() => true),
    approve: vi.fn(),
    answer: vi.fn(),
  });
  let launch!: ReturnType<typeof useQuickSessionLaunch>["launchQuickSession"];
  function Harness() {
    launch = useQuickSessionLaunch(deps).launchQuickSession;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      await launch(
        {
          cwd: "/repo",
          harness: "codex",
          prompt: "Rebuild the shop",
          reveal: false,
          intent: "orchestrate",
        },
        "waiting",
      );
    });
    expect(deps.submitSession).not.toHaveBeenCalled();
    expect(deps.onSaveDraft).toHaveBeenCalledExactlyOnceWith(
      "waiting",
      "/orchestrator Rebuild the shop",
      [],
    );
    expect(getSessions()).toMatchObject([{ id: "waiting", quickLaunchAccepted: true }]);
  } finally {
    release();
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("publishes one quick session before submitting and preserves the accepted turn", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSessionsStore([]);
  const submitSession = vi.fn((id: string, text: string) => {
    expect(getSessions().filter((session) => session.id === id)).toHaveLength(1);
    setSessions((sessions) =>
      sessions.map((session) =>
        session.id === id
          ? { ...session, blocks: [{ id: "turn", role: "user" as const, text }] }
          : session,
      ),
    );
    return true;
  });
  const deps = launchDeps({ submitSession });
  let launch!: ReturnType<typeof useQuickSessionLaunch>["launchQuickSession"];
  function Harness() {
    launch = useQuickSessionLaunch(deps).launchQuickSession;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      await launch({ cwd: "/repo", harness: "codex", prompt: "hello", reveal: false }, "delivery");
    });
    expect(submitSession).toHaveBeenCalledOnce();
    expect(deps.appendTab).toHaveBeenCalledOnce();
    expect(getSessions()).toHaveLength(1);
    expect(getSessions()[0]).toMatchObject({
      id: "delivery",
      quickLaunchAccepted: true,
      blocks: [{ id: "turn", text: "hello" }],
    });
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});
