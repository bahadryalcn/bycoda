// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  label: "main",
  listen: vi.fn(),
  invoke: vi.fn(),
  handle: vi.fn(),
  app: vi.fn(),
  send: vi.fn(),
  locked: new Set<string>(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: mocks.label }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, isTauri: () => false }));
vi.mock("../../../features/orchestration/model/orchestration", () => ({
  orchestrator: { handle: mocks.handle, run: () => null },
}));
vi.mock("../../../features/agent-app/model/agentApp", () => ({ handleAgentApp: mocks.app }));
vi.mock("./appRequest", async (original) => ({
  ...(await original<typeof import("./appRequest")>()),
  readRequestedChat: async () => undefined,
  sendAppRequest: mocks.send,
}));
vi.mock("../../../features/group-lock/model/groupLock", async (original) => ({
  ...(await original<typeof import("../../../features/group-lock/model/groupLock")>()),
  getGroupLockView: () => ({
    groups: [],
    assignments: {},
    lock: { lockedProjectKeys: mocks.locked, lockedGroupIds: new Set<string>() },
  }),
}));
vi.mock("./useHistorySourceRegistration", () => ({ useHistorySourceRegistration: () => {} }));
import { useAppControlRequests, type AppControlRequestDeps } from "./useAppControlRequests";
import { AppRequestUnknownError } from "./appRequest";
import type { QuickLaunchDelivery } from "../../model/quickLaunchSession";
import { newSession } from "../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import { registerToolsUiControl } from "../../../features/host-tools/toolsUiControl";

it("checks the original relay before opening a conversation tools panel", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = { ...newSession("codex", "/shop"), id: "source" };
  resetSessionsStore([source]);
  let deliver!: (event: { payload: unknown }) => void;
  mocks.label = "main";
  mocks.listen.mockImplementation(async (_event: string, callback: typeof deliver) => {
    deliver = callback;
    return vi.fn();
  });
  let authorized = false;
  mocks.invoke.mockReset().mockImplementation(async (method) => {
    if (method === "control_desktop_authorize_effect") return authorized;
  });
  const panel = { open: true, placement: "right", panels: [] } as const;
  const openPanel = vi.fn(async () => ({ ...panel, panels: [] }));
  const unregister = registerToolsUiControl(openPanel);
  const deps = {
    launchQuickSessionRef: { current: vi.fn() },
    openChatRef: { current: vi.fn() },
  } as unknown as AppControlRequestDeps;
  function Harness() {
    useAppControlRequests(deps);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const input = { tab: "browser", projectHost: true };
  const action = "ui.tools.open";
  const call = (id: string) =>
    deliver({
      payload: { id, namespace: "conversation-ui", sessionId: source.id, action, input },
    });
  try {
    await act(async () => root.render(createElement(Harness)));
    call("revoked");
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("control_reply", {
        id: "revoked",
        response: { ok: false, error: "Conversation tools authority is unavailable." },
      }),
    );
    expect(openPanel).not.toHaveBeenCalled();

    authorized = true;
    call("allowed");
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("control_reply", {
        id: "allowed",
        response: { ok: true, result: panel },
      }),
    );
    expect(mocks.invoke).toHaveBeenCalledWith("control_desktop_authorize_effect", {
      id: "allowed",
      action,
    });
    expect(openPanel).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: source.id }),
      action,
      input,
    );
  } finally {
    await act(async () => root.unmount());
    unregister();
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("returns this window's visual palette with a background read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = { ...newSession("codex", "/shop"), id: "source" };
  resetSessionsStore([source]);
  let deliver!: (event: { payload: unknown }) => void;
  mocks.label = "main";
  mocks.listen.mockImplementation(async (_event: string, callback: typeof deliver) => {
    deliver = callback;
    return vi.fn();
  });
  mocks.invoke.mockReset().mockImplementation(async (method) => {
    if (method === "control_desktop_authorize_effect") return true;
  });
  const deps = {
    launchQuickSessionRef: { current: vi.fn() },
    openChatRef: { current: vi.fn() },
  } as unknown as AppControlRequestDeps;
  function Harness() {
    useAppControlRequests(deps);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  document.documentElement.style.setProperty("--ui-chat-pane-canvas", "rgb(0, 0, 0)");
  // The handler loads this module on first use; a cold load is not what the wait below times.
  await import("../../../features/settings/public/backgroundControl");
  try {
    await act(async () => root.render(createElement(Harness)));
    deliver({
      payload: {
        id: "palette",
        namespace: "conversation-ui",
        sessionId: source.id,
        action: "ui.background.read",
        input: { target: "project", limit: 1 },
      },
    });
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("control_reply", {
        id: "palette",
        response: {
          ok: true,
          result: expect.objectContaining({
            visualScheme: {
              dark: true,
              theme: expect.objectContaining({ "--background": "rgb(0, 0, 0)" }),
            },
          }),
        },
      }),
    );
  } finally {
    await act(async () => root.unmount());
    document.documentElement.style.removeProperty("--ui-chat-pane-canvas");
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("marks every message, draft and new chat that an agent asks for", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = { ...newSession("codex", "/shop"), id: "source" };
  const target = { ...newSession("codex", "/shop"), id: "target" };
  resetSessionsStore([source, target]);
  let deliver!: (event: { payload: unknown }) => void;
  mocks.label = "main";
  mocks.listen.mockImplementation(async (_event: string, callback: typeof deliver) => {
    deliver = callback;
    return vi.fn();
  });
  mocks.invoke.mockResolvedValue(undefined);
  mocks.send.mockResolvedValue({ alreadyRecorded: false, draft: false });
  const launch = vi.fn(async () => {});
  const request = { cwd: "/shop", harness: "codex", prompt: "Check", reveal: false };
  mocks.app.mockImplementation(async (_source, _id, _action, _input, actions) => {
    await actions.send("target", "Check", "send-1");
    await actions.draft("target", "Check", "draft-1");
    await actions.start(request, "new-chat");
  });
  const deps = {
    launchQuickSessionRef: { current: launch },
    openChatRef: { current: vi.fn() },
  } as unknown as AppControlRequestDeps;
  function Harness() {
    useAppControlRequests(deps);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    deliver({
      payload: {
        id: "x",
        namespace: "app",
        sessionId: "source",
        requestId: "r",
        action: "send",
        // The request cannot choose the mark.
        input: { agentText: false },
      },
    });
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    expect(launch).toHaveBeenCalledWith(request, "new-chat", undefined, {
      agentText: true,
      requireAllowed: expect.any(Function),
      deliver: expect.any(Function),
    });
    expect(mocks.send.mock.calls.map(([input]) => [input.draft, input.agentText])).toEqual([
      [false, true],
      [true, true],
    ]);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

type Actions = {
  send: (id: string, text: string, requestId: string) => Promise<unknown>;
  start: (launch: object, id: string) => Promise<unknown>;
};

it("checks the lock before every effect, and names nothing that is locked", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = { ...newSession("codex", "/shop"), id: "source" };
  const target = { ...newSession("codex", "/shop"), id: "target", worktreeCwd: "/shop-wt/a" };
  resetSessionsStore([source, target]);
  let deliver!: (event: { payload: unknown }) => void;
  mocks.label = "main";
  mocks.listen.mockImplementation(async (_event: string, callback: typeof deliver) => {
    deliver = callback;
    return vi.fn();
  });
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.send.mockReset();
  mocks.app.mockReset();
  mocks.locked.clear();
  const launch = vi.fn(
    async (_launch: object, id: string, _placement: unknown, mark: QuickLaunchDelivery) =>
      mark.deliver?.({ ...newSession("codex", "/shop"), id }),
  );
  const open = vi.fn(async () => true);
  const deps = {
    launchQuickSessionRef: { current: launch },
    openChatRef: { current: open },
  } as unknown as AppControlRequestDeps;
  function Harness() {
    useAppControlRequests(deps);
    return null;
  }
  let next = 0;
  /** Runs one agent call and returns the reply that the agent gets. */
  const call = async (action: string, run: (actions: Actions) => Promise<unknown>) => {
    mocks.app.mockImplementation(async (_source, _id, _action, _input, actions) => run(actions));
    const id = `call-${(next += 1)}`;
    deliver({
      payload: { id, namespace: "app", sessionId: "source", requestId: id, action, input: {} },
    });
    const reply = () =>
      mocks.invoke.mock.calls.find(([, args]) => (args as { id?: string })?.id === id)?.[1];
    await vi.waitFor(() => expect(reply()).toBeDefined());
    return (reply() as { response: { ok: boolean; error?: string; result?: unknown } }).response;
  };
  const send = (actions: Actions) => actions.send("target", "Check", "send");
  const locked = { ok: false, error: "Conversation project is locked." };
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));

    // Before the request, also when only the target's own worktree is locked.
    mocks.locked.add("/shop");
    expect(await call("sessions.send", send)).toEqual(locked);
    expect(mocks.app).not.toHaveBeenCalled();
    mocks.locked.clear();
    mocks.locked.add("/shop-wt/a");
    expect(await call("sessions.send", send)).toMatchObject({ ok: false });
    expect(mocks.send).not.toHaveBeenCalled();

    // During the Host read and while the tab opens.
    mocks.locked.clear();
    mocks.send.mockImplementationOnce(async (input) => {
      await input.admit();
      expect(input.allows(target)).toBe(true);
      await input.open("target");
      const isCurrent = (
        open.mock.calls as unknown as [string, { isCurrent: () => boolean }][]
      )[0][1].isCurrent;
      expect(isCurrent()).toBe(true);
      mocks.locked.add("/shop");
      expect(isCurrent()).toBe(false);
      expect(input.allows(target)).toBe(false);
      await expect(input.admit()).rejects.toThrow("unavailable");
      throw new Error("The chat Secret plans is busy.");
    });
    expect(await call("sessions.send", send)).toEqual(locked);

    // Before a new chat opens its tab.
    mocks.locked.clear();
    const start =
      (worktreeCwd?: string, cwd = "/shop") =>
      (actions: Actions) =>
        actions.start({ cwd, worktreeCwd, prompt: "Check" }, "new-chat");
    mocks.locked.add("/shop-wt/b");
    expect(await call("sessions.start", start("/shop-wt/b"))).toMatchObject({ ok: false });
    expect(launch).not.toHaveBeenCalled();
    mocks.send.mockReset().mockResolvedValue({ alreadyRecorded: false, draft: false });
    expect(await call("sessions.start", start())).toEqual({ ok: true, result: "sent" });
    expect(launch).toHaveBeenCalledOnce();
    // The launch's own id names the message, so a retry after a reload sends nothing again.
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ requestId: "new-chat", text: "Check", agentText: true }),
    );
    const chat = newSession("codex", "/shop");
    const block = { id: "first", role: "user" as const, text: "Other work" };
    const { allows } = mocks.send.mock.lastCall![0];
    expect(allows(chat)).toBe(true);
    expect(allows({ ...chat, blocks: [block] })).toBe(false);
    expect(allows({ ...chat, blocks: [{ ...block, text: "Check" }] })).toBe(true);

    // The Host's record decides: a refusal is an error, and a lost reply stays unknown.
    mocks.send.mockResolvedValueOnce({ alreadyRecorded: true, draft: true });
    expect(await call("sessions.start", start())).toEqual({ ok: true, result: "draft" });
    for (const reason of ["The budget is used up.", "The account is signed out.", "Refused."]) {
      mocks.send.mockRejectedValueOnce(new Error(reason));
      expect(await call("sessions.start", start())).toEqual({ ok: false, error: reason });
    }
    mocks.send.mockRejectedValueOnce(new AppRequestUnknownError());
    expect(await call("sessions.start", start())).toEqual({ ok: true, result: "unknown" });

    // A connected project has no record here. Its pane takes the message as before.
    mocks.send.mockClear();
    expect(await call("sessions.start", start(undefined, "remote://shop/project"))).toEqual({
      ok: true,
      result: "unknown",
    });
    expect(mocks.send).not.toHaveBeenCalled();

    // While the tab is placed and shown, and while the message waits.
    launch.mockImplementationOnce(async (_launch, _id, _placement, mark) => {
      expect(mark.requireAllowed).not.toThrow();
      mocks.locked.add("/shop");
      mark.requireAllowed!();
    });
    expect(await call("sessions.start", start())).toEqual(locked);
    expect(mocks.send).not.toHaveBeenCalled();
    mocks.locked.clear();
    mocks.send.mockImplementationOnce(async (input) => {
      await input.admit();
      mocks.locked.add("/shop-wt/b");
      await expect(input.admit()).rejects.toThrow("locked");
      mocks.locked.clear();
      mocks.locked.add("/shop");
      expect(input.allows(chat)).toBe(false);
      await input.admit();
    });
    expect(await call("sessions.start", start("/shop-wt/b"))).toEqual(locked);
    mocks.locked.clear();

    // A list that was read before the lock is not returned after it.
    const list = async () => {
      mocks.locked.add("/shop");
      return { sessions: [{ title: "Secret plans" }] };
    };
    expect(await call("sessions.list", list)).toEqual(locked);
  } finally {
    mocks.locked.clear();
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("delivers control to the intended window and disposes a late registration", async () => {
  mocks.locked.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const handlers = new Map<string, (event: { payload: unknown }) => void>();
  let complete!: (release: () => void) => void;
  const release = vi.fn();
  mocks.listen.mockImplementation(
    (
      _event: string,
      callback: (event: { payload: unknown }) => void,
      options: { target: string },
    ) => {
      handlers.set(options.target, callback);
      if (options.target === "other")
        return new Promise((resolve) => {
          complete = resolve;
        });
      return Promise.resolve(vi.fn());
    },
  );
  mocks.handle.mockResolvedValue("accepted");
  mocks.invoke.mockResolvedValue(undefined);
  const deps = {
    launchQuickSessionRef: { current: vi.fn() },
    openChatRef: { current: vi.fn() },
  } as unknown as AppControlRequestDeps;
  function Harness() {
    useAppControlRequests(deps);
    return null;
  }
  const first = createRoot(document.createElement("div"));
  const second = createRoot(document.createElement("div"));
  try {
    mocks.label = "main";
    await act(async () => first.render(createElement(Harness)));
    mocks.label = "other";
    await act(async () => second.render(createElement(Harness)));
    await act(async () => second.unmount());
    handlers.get("other")?.({
      payload: {
        id: "x",
        namespace: "control",
        sessionId: "s",
        requestId: "r",
        action: "go",
        input: {},
      },
    });
    expect(mocks.handle).not.toHaveBeenCalled();
    complete(release);
    await act(async () => {
      await Promise.resolve();
    });
    expect(release).toHaveBeenCalledOnce();
    handlers.get("main")?.({
      payload: {
        id: "x",
        namespace: "control",
        sessionId: "s",
        requestId: "r",
        action: "go",
        input: {},
      },
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.handle).toHaveBeenCalledOnce();
    expect(mocks.invoke).toHaveBeenCalledWith("control_reply", {
      id: "x",
      response: { ok: true, result: "accepted" },
    });
  } finally {
    await act(async () => first.unmount());
    vi.unstubAllGlobals();
  }
});

it("uses preflight authorization for Room ui.tools.open so render failures do not start the effect", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let deliver!: (event: { payload: unknown }) => void;
  mocks.label = "main";
  mocks.listen.mockImplementation(async (_event: string, callback: typeof deliver) => {
    deliver = callback;
    return vi.fn();
  });
  mocks.invoke.mockReset().mockImplementation(async (method) => {
    if (method === "control_desktop_authorize_effect") return true;
  });
  const openPanel = vi.fn(async () => {
    throw new Error("Room browser source changed.");
  });
  const unregister = registerToolsUiControl(openPanel);
  const { buildMobileProjectDirectory } =
    await import("../../../features/projects/model/mobileProjectDirectory");
  const prevProjects = localStorage.getItem("bycoda.recentProjects");
  localStorage.setItem("bycoda.recentProjects", JSON.stringify([{ path: "/shop", openedAt: 1 }]));
  expect(buildMobileProjectDirectory().projects.some((p) => p.cwd === "/shop")).toBe(true);
  const deps = {
    launchQuickSessionRef: { current: vi.fn() },
    openChatRef: { current: vi.fn() },
  } as unknown as AppControlRequestDeps;
  function Harness() {
    useAppControlRequests(deps);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    deliver({
      payload: {
        id: "room-open-1",
        namespace: "assistant-ui",
        threadId: "thread-1",
        environmentId: "host-1",
        projectId: "proj-1",
        targetProjectCwd: "/shop",
        action: "ui.tools.open",
        input: { tab: "browser", projectHost: true },
      },
    });
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("control_reply", {
        id: "room-open-1",
        response: { ok: false, error: "Room browser source changed." },
      }),
    );
    const authCalls = mocks.invoke.mock.calls.filter(
      ([method]) => method === "control_desktop_authorize_effect",
    );
    expect(authCalls).toEqual([
      [
        "control_desktop_authorize_effect",
        { id: "room-open-1", action: "ui.tools.open", preflight: true },
      ],
    ]);
  } finally {
    if (prevProjects === null) localStorage.removeItem("bycoda.recentProjects");
    else localStorage.setItem("bycoda.recentProjects", prevProjects);
    await act(async () => root.unmount());
    unregister();
    vi.unstubAllGlobals();
  }
});

it("handles failed registration without an unhandled rejection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.listen.mockRejectedValueOnce(new Error("registration failed"));
  const root = createRoot(document.createElement("div"));
  function Harness() {
    useAppControlRequests({} as AppControlRequestDeps);
    return null;
  }
  try {
    await act(async () => {
      root.render(createElement(Harness));
      await Promise.resolve();
    });
    expect(warn).toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    warn.mockRestore();
    vi.unstubAllGlobals();
  }
});
