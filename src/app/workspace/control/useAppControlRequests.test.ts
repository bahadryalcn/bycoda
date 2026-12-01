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
  confirm: vi.fn(async () => "sent"),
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
vi.mock("./startedChatOutcome", () => ({ confirmStartedChat: mocks.confirm }));
vi.mock("../../../features/group-lock/model/groupLock", async (original) => ({
  ...(await original<typeof import("../../../features/group-lock/model/groupLock")>()),
  getGroupLockView: () => ({ lock: { lockedProjectKeys: mocks.locked } }),
}));
vi.mock("./useHistorySourceRegistration", () => ({ useHistorySourceRegistration: () => {} }));
import { useAppControlRequests, type AppControlRequestDeps } from "./useAppControlRequests";
import { newSession } from "../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";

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
    expect(launch).toHaveBeenCalledWith(request, "new-chat", undefined, { agentText: true });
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
  const launch = vi.fn(async () => {});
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
    const start = (worktreeCwd?: string) => (actions: Actions) =>
      actions.start({ cwd: "/shop", worktreeCwd, prompt: "Check" }, "new-chat");
    mocks.locked.add("/shop-wt/b");
    expect(await call("sessions.start", start("/shop-wt/b"))).toMatchObject({ ok: false });
    expect(launch).not.toHaveBeenCalled();
    expect(await call("sessions.start", start())).toEqual({ ok: true, result: "sent" });
    expect(launch).toHaveBeenCalledOnce();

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
