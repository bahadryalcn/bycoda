// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createVoiceToolSessionOwner, registerVoiceToolSessionSource } from "./useVoiceAppBridge";
import { useVoiceAppBridge } from "./useVoiceAppBridge";
import { voiceRailProjects } from "./useVoiceAppBridge";
import { draftTarget } from "../../../features/connections/model/draftTarget";
import { getComposerDraft } from "../../../features/sessions/public/draftCache";
import { NOTHING_LOCKED } from "../../../features/group-lock/model/lockState";
import { pathKey } from "../../../shared/lib/paths";
import { saveGlobalSessionDefaults } from "../../../features/sessions/model/providerSessionDefaults";
import {
  newSession,
  setHarnessModeLimits,
  type Session,
} from "../../../features/sessions/model/session";
import { saveLastModelChoice, setHarnessModels } from "../../../features/sessions/model/models";
import { setHarnessAvailability } from "../../../integrations/harness/core/availabilityState";
import { HARNESSES } from "../../../features/sessions/model/session";
import { saveTabGroupLabel } from "../../../features/workspace/model/tabGroups";
import { projectKey } from "../../../shared/lib/paths";
import {
  getSessions,
  resetSessionsStore,
  sessionsRef,
} from "../../../features/sessions/model/sessionsStore";

const assistantMock = vi.hoisted(() => ({
  profile: undefined as undefined | { execution?: { runtimeMode: string } },
}));
vi.mock("../../../features/assistant/model/assistantClient", () => ({
  latestAssistantSnapshot: () =>
    assistantMock.profile ? { profile: assistantMock.profile } : null,
  assistantRequest: vi.fn(async () => ({})),
}));

const direct = vi.hoisted(() => ({
  goes: vi.fn(async (_message: { occasion: string }) => false),
  send: vi.fn(async (_message: { admit: () => void; occasion: string }) => ({
    requestId: "request",
    earlier: false,
  })),
}));
vi.mock("../control/messageWithoutPane", () => ({
  goesWithoutPane: direct.goes,
  sendWithoutPane: direct.send,
}));

const roomStore = vi.hoisted(() => ({ createRoomSession: vi.fn(async () => ({})) }));
vi.mock("../../../features/sessions/data/sessionStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/sessions/data/sessionStore")>()),
  createRoomSession: roomStore.createRoomSession,
}));

const standingConsentMock = vi.hoisted(() => ({
  read: vi.fn(async (_environmentId?: string) => ({
    fullAccess: false,
    excludes: (_key: string): boolean => true,
  })),
}));
vi.mock("../../../features/assistant/public/standingConsent", () => ({
  readStandingConsent: (environmentId?: string) => standingConsentMock.read(environmentId),
}));

const remoteBridgeMock = vi.hoisted(() => ({
  request: vi.fn(async () => ({ ok: true })),
  featureHost: vi.fn(async () => ({
    machine: { id: "remote-m1", environmentId: "remote-env-1" },
    projectId: "remote-proj-1",
  })),
  remoteList: vi.fn(async () => [] as Array<Record<string, unknown>>),
  shellMap: new Map<string, string>(),
}));
vi.mock("../../../features/connections/model/hostFeatureClient", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../features/connections/model/hostFeatureClient")
  >()),
  featureHost: (...args: unknown[]) => remoteBridgeMock.featureHost(...(args as [])),
  hostToolRequest: remoteBridgeMock.request,
}));
vi.mock("../../../features/connections/model/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/connections/model/connections")>()),
  remoteShellBoundTo: (hostSessionId: string) => remoteBridgeMock.shellMap.get(hostSessionId),
  remoteSessionFor: (shell: string) =>
    [...remoteBridgeMock.shellMap].find(([, value]) => value === shell)?.[0],
  sessionAccessForMachine: () => ({ list: () => remoteBridgeMock.remoteList() }),
}));

const session = (id: string, cwd = "/project") =>
  ({ id, cwd, harness: "codex", model: "test", title: "Voice", blocks: [] }) as Session;

describe("voice management source ownership", () => {
  it("matches the visible rail directory including the current unremembered folder without exposing locked projects", () => {
    const recents = [{ path: "/project", openedAt: 1 }];
    expect(voiceRailProjects(recents, "/current", NOTHING_LOCKED).map((item) => item.path)).toEqual(
      ["/project", "/current"],
    );
    const locked = {
      lockedGroupIds: new Set(["private"]),
      lockedProjectKeys: new Set([pathKey("/current")]),
    };
    expect(voiceRailProjects(recents, "/current", locked).map((item) => item.path)).toEqual([
      "/project",
    ]);
    expect(voiceRailProjects(recents, "~", NOTHING_LOCKED)).toEqual(recents);
    expect(recents).toEqual([{ path: "/project", openedAt: 1 }]);
  });
  it("keeps an unremembered folder listed after navigating away, until it is remembered, forgotten or locked", () => {
    const recents = [{ path: "/project", openedAt: 1 }];
    const visited = new Map();
    const paths = (list: typeof recents, current: string, locks = NOTHING_LOCKED) =>
      voiceRailProjects(list, current, locks, visited).map((item) => item.path);
    expect(paths(recents, "/worktree")).toEqual(["/project", "/worktree"]);
    // Navigation alone: voice would read a missing project as scope loss and close capture.
    expect(paths(recents, "/project")).toEqual(["/project", "/worktree"]);
    const locked = {
      lockedGroupIds: new Set(["private"]),
      lockedProjectKeys: new Set([pathKey("/worktree")]),
    };
    expect(paths(recents, "/project", locked)).toEqual(["/project"]);
    // Once remembered, the recents own it: forgetting it removes it from voice too.
    const remembered = [...recents, { path: "/worktree", openedAt: 2 }];
    expect(paths(remembered, "/project")).toEqual(["/project", "/worktree"]);
    expect(paths(recents, "/project")).toEqual(["/project"]);
  });
  it("publishes renamed display metadata to live context and workspace listing without creating a session", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    const path = "G:/Projects/work/upstream",
      launch = vi.fn(async () => {}),
      appendEmpty = vi.fn();
    let bridge: ReturnType<typeof useVoiceAppBridge> | undefined;
    function Probe() {
      bridge = useVoiceAppBridge({
        projects: [{ path }],
        sessions: [],
        projectPath: path,
        launch,
        appendEmpty,
      });
      return null;
    }
    const element = document.createElement("div"),
      root = createRoot(element);
    try {
      await act(async () => root.render(createElement(Probe)));
      await act(async () => saveTabGroupLabel(projectKey(path), "bycoda"));
      expect(bridge!.projects).toEqual([
        { path, name: "bycoda", folderName: "upstream", aliases: ["bycoda", "upstream"] },
      ]);
      expect(
        await bridge!.workspace.execute("workspace.projects.resolve", { query: "bycoda" }),
      ).toMatchObject({ ambiguous: false, projects: [{ path, name: "bycoda" }] });
      expect(await bridge!.workspace.execute("workspace.projects.list", {})).toMatchObject({
        projects: bridge!.projects,
      });
      expect(launch).not.toHaveBeenCalled();
      expect(appendEmpty).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      localStorage.clear();
    }
  });
  it("speaks with the chosen model once its catalog arrives after the start", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    saveLastModelChoice("opencode", "opencode:ollama/qwen3:8b");
    let bridge: ReturnType<typeof useVoiceAppBridge> | undefined;
    function Probe() {
      bridge = useVoiceAppBridge({
        projects: [{ path: "/project" }],
        sessions: [],
        projectPath: "/project",
        launch: vi.fn(async () => {}),
        appendEmpty: vi.fn(),
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Probe)));
      const { id, model } = bridge!.assistantSession;
      expect(model).not.toBe("opencode:ollama/qwen3:8b");
      await act(async () =>
        setHarnessModels("opencode", [
          {
            id: "opencode:ollama/qwen3:8b",
            harness: "opencode",
            name: "Qwen3 8B",
            nativeId: "ollama/qwen3:8b",
          },
        ]),
      );
      expect(bridge!.assistantSession).toMatchObject({ id, model: "opencode:ollama/qwen3:8b" });
    } finally {
      await act(async () => root.unmount());
      localStorage.clear();
    }
  });
  it("the active app bridge lists projects without creating a management session", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const coding = session("coding");
    resetSessionsStore([coding]);
    const launch = vi.fn(async () => {});
    const appendEmpty = vi.fn();
    let bridge: ReturnType<typeof useVoiceAppBridge> | undefined;
    function Probe() {
      bridge = useVoiceAppBridge({
        projects: [{ path: "/project", name: "Project" }],
        sessions: [coding],
        projectPath: "/project",
        launch,
        appendEmpty,
      });
      return null;
    }
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    try {
      await act(async () => root.render(createElement(Probe)));
      expect(bridge).not.toHaveProperty("ensureToolSession");
      await bridge!.workspace.execute("workspace.projects.list", {});
      expect(getSessions()).toEqual([coding]);
      expect(launch).not.toHaveBeenCalled();
      expect(appendEmpty).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      element.remove();
      resetSessionsStore([]);
    }
  });
  it("registers the persisted management source in the actual desktop relay session store", async () => {
    const coding = session("coding");
    resetSessionsStore([coding]);
    const source = session("management");
    const ensure = createVoiceToolSessionOwner({
      visible: () => true,
      id: () => source.id,
      create: async () => source,
      created: registerVoiceToolSessionSource,
    });
    expect(await ensure("/project")).toBe(source.id);
    expect(getSessions()).toEqual([coding, source]);
    expect(sessionsRef.current.find((entry) => entry.id === source.id)).toBe(source);
    registerVoiceToolSessionSource(source);
    expect(getSessions()).toHaveLength(2);
    expect(source.blocks).toEqual([]);
    expect(source.busy).not.toBe(true);
    resetSessionsStore([]);
  });
  it("does not replace a loaded source whose identity differs", () => {
    const existing = session("management", "/private");
    resetSessionsStore([existing]);
    expect(() => registerVoiceToolSessionSource(session("management", "/other"))).toThrow(
      "identity changed",
    );
    expect(getSessions()).toEqual([existing]);
    resetSessionsStore([]);
  });
  it("joins concurrent requests and retains a separate source for each project", async () => {
    const create = vi.fn(async (path: string, id: string) => session(id, path));
    const created = vi.fn();
    const id = vi.fn().mockReturnValueOnce("source-1").mockReturnValueOnce("source-2");
    const ensure = createVoiceToolSessionOwner({ visible: () => true, create, created, id });
    const first = ensure("/project");
    expect(ensure("/project")).toBe(first);
    expect(await first).toBe("source-1");
    expect(await ensure("/other")).toBe("source-2");
    expect(await ensure("/project")).toBe("source-1");
    expect(create).toHaveBeenCalledTimes(2);
    expect(created).toHaveBeenCalledTimes(2);
  });
  it("refuses a locked project before creating or reading a source", async () => {
    const create = vi.fn();
    const ensure = createVoiceToolSessionOwner({ visible: () => false, create, created: vi.fn() });
    await expect(ensure("/locked")).rejects.toThrow("locked");
    expect(create).not.toHaveBeenCalled();
  });
  it("does not publish a source when the project locks during persistence", async () => {
    let unlocked = true;
    const created = vi.fn();
    const ensure = createVoiceToolSessionOwner({
      visible: () => unlocked,
      created,
      create: async (path, id) => {
        unlocked = false;
        return session(id, path);
      },
    });
    await expect(ensure("/project")).rejects.toThrow("became locked");
    expect(created).not.toHaveBeenCalled();
  });
  it("retries an uncertain creation with the original identity", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockImplementationOnce(async (path: string, id: string) => session(id, path));
    const id = vi.fn(() => "original-source");
    const ensure = createVoiceToolSessionOwner({
      visible: () => true,
      create,
      created: vi.fn(),
      id,
    });
    await expect(ensure("/project")).rejects.toThrow("disconnected");
    expect(await ensure("/project")).toBe("original-source");
    expect(id).toHaveBeenCalledTimes(1);
    expect(create.mock.calls.map((call) => call[1])).toEqual([
      "original-source",
      "original-source",
    ]);
  });
  it("does not release a retained source after the project is locked", async () => {
    let visible = true;
    const create = vi.fn(async (path: string, id: string) => session(id, path));
    const ensure = createVoiceToolSessionOwner({
      visible: () => visible,
      create,
      created: vi.fn(),
    });
    await ensure("/project");
    visible = false;
    await expect(ensure("/project")).rejects.toThrow("locked");
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("sessions the voice assistant creates", () => {
  const helpers = {
    crossAdvisor: JSON.stringify({ harness: "codex", model: "codex:test" }),
    crossSubagents: JSON.stringify([{ harness: "codex", model: "codex:test" }]),
  };
  async function createSubmitted(harness: Session["harness"]) {
    setHarnessAvailability(
      Object.fromEntries(HARNESSES.map((id) => [id, true])) as Parameters<
        typeof setHarnessAvailability
      >[0],
    );
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let out: unknown;
    const launch = vi.fn(async () => {});
    let bridge: ReturnType<typeof useVoiceAppBridge> | undefined;
    function Probe() {
      bridge = useVoiceAppBridge({
        projects: [{ path: "/project", name: "Project" }],
        sessions: [],
        projectPath: "/project",
        launch,
        appendEmpty: vi.fn(),
      });
      return null;
    }
    const element = document.createElement("div"),
      root = createRoot(element);
    try {
      await act(async () => root.render(createElement(Probe)));
      out = await bridge!.workspace.execute("workspace.sessions.create", {
        projectPath: "/project",
        requestId: "r1",
        prompt: "do it",
        submit: true,
        harness,
      });
    } finally {
      await act(async () => root.unmount());
    }
    const call = launch.mock.calls[0] as unknown[] | undefined;
    if (!call) throw new Error("no launch " + JSON.stringify(out));
    return { ...(call[0] as { runtimeMode?: string; model?: string }), id: String(call[1]) };
  }
  afterEach(() => {
    assistantMock.profile = undefined;
    setHarnessModeLimits("codex", undefined);
    setHarnessAvailability(
      Object.fromEntries(HARNESSES.map((id) => [id, false])) as Parameters<
        typeof setHarnessAvailability
      >[0],
    );
  });

  it("lets a Room request create and submit in one call through the normal submit path", async () => {
    setHarnessAvailability(
      Object.fromEntries(HARNESSES.map((id) => [id, true])) as Parameters<
        typeof setHarnessAvailability
      >[0],
    );
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const onSubmit = vi.fn(async () => true);
    const appendEmpty = vi.fn();
    let bridge: ReturnType<typeof useVoiceAppBridge> | undefined;
    function Probe() {
      bridge = useVoiceAppBridge({
        projects: [{ path: "/project", name: "Project" }],
        sessions: [],
        projectPath: "/project",
        launch: vi.fn(async () => {}),
        appendEmpty,
        onSubmit,
      });
      return null;
    }
    const element = document.createElement("div"),
      root = createRoot(element);
    try {
      await act(async () => root.render(createElement(Probe)));
      const result = await bridge!.workspace.execute(
        "workspace.sessions.create",
        { projectPath: "/project", requestId: "r1", prompt: "do it", submit: true },
        "room-1",
      );
      expect(result).toMatchObject({ status: "accepted", submitted: true });
      expect(onSubmit).toHaveBeenCalledWith(expect.any(String), "do it", [], { agentText: true });
      expect(appendEmpty).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
    }
  });

  async function roomCreate(
    onSubmit: () => Promise<boolean>,
    submit = true,
    choice: { harness?: string; model?: string } = {},
  ) {
    setHarnessAvailability(
      Object.fromEntries(HARNESSES.map((id) => [id, true])) as Parameters<
        typeof setHarnessAvailability
      >[0],
    );
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let bridge: ReturnType<typeof useVoiceAppBridge> | undefined;
    function Probe() {
      bridge = useVoiceAppBridge({
        projects: [{ path: "/project", name: "Project" }],
        sessions: [],
        projectPath: "/project",
        launch: vi.fn(async () => {}),
        appendEmpty: vi.fn(),
        onSubmit,
      });
      return null;
    }
    const element = document.createElement("div"),
      root = createRoot(element);
    try {
      await act(async () => root.render(createElement(Probe)));
      return await bridge!.workspace.execute(
        "workspace.sessions.create",
        {
          projectPath: "/project",
          requestId: "r1",
          prompt: "Build a snake game\nwith scores",
          submit,
          ...choice,
        },
        "room-1",
      );
    } finally {
      await act(async () => root.unmount());
    }
  }

  /** Checks that this computer's helper defaults, saved below, are in new chats but not in `target`. */
  const expectNoHelpers = (target: ReturnType<typeof draftTarget>) => {
    expect(newSession("codex", "/project").modelSettings).toMatchObject(helpers);
    for (const id of Object.keys(helpers)) expect(target?.settings).not.toHaveProperty(id);
    expect(target).not.toHaveProperty("helpersChosen");
  };
  beforeEach(() => saveGlobalSessionDefaults("codex", { extras: helpers }));
  afterEach(() => saveGlobalSessionDefaults("codex", {}));

  it("keeps only what the request chose for the new conversation", async () => {
    const created = async (choice?: { harness?: string; model?: string }) =>
      draftTarget(String((await roomCreate(async () => true, true, choice)).sessionId));
    const asked = [
      await created({ harness: "codex", model: "codex:test" }),
      await created({ harness: "codex" }),
    ];
    expect(asked).toMatchObject([
      { harness: "codex", chosen: "model", helpersOpen: true },
      { harness: "codex", chosen: "provider", helpersOpen: true },
    ]);
    expect(await created()).toBeUndefined();
    for (const target of asked) expectNoHelpers(target);
  });

  it("does not count the default model a launch carries as chosen", async () => {
    const launched = await createSubmitted("codex");
    expect(launched.model).toEqual(expect.any(String));
    const target = draftTarget(launched.id);
    expect(target).toMatchObject({ harness: "codex", chosen: "provider", helpersOpen: true });
    expectNoHelpers(target);
  });

  it("leaves unsent text in the new conversation's composer", async () => {
    const onSubmit = vi.fn(async () => true);
    const result = await roomCreate(onSubmit, false);
    expect(getComposerDraft(String(result.sessionId))).toBe("Build a snake game\nwith scores");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("reports a created session that refused the work as created, not submitted", async () => {
    const { assistantRequest } = await import("../../../features/assistant/model/assistantClient");
    vi.mocked(assistantRequest).mockClear();
    const result = await roomCreate(async () => false);
    expect(result).toMatchObject({ status: "accepted", submitted: false });
    expect(result.sessionId).toEqual(expect.any(String));
    expect(String(result.next)).toContain("workspace.sessions.submit");
    // Nothing runs in it, so there is nothing to follow.
    expect(assistantRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ op: "tracked.follow" }),
    );
  });

  it("follows a submitted session under a title taken from its prompt", async () => {
    const { assistantRequest } = await import("../../../features/assistant/model/assistantClient");
    vi.mocked(assistantRequest).mockClear();
    const result = await roomCreate(async () => true);
    expect(assistantRequest).toHaveBeenCalledWith({
      op: "tracked.follow",
      sessionId: result.sessionId,
      projectPath: "/project",
      title: "Build a snake game",
    });
  });

  it("opens in full access when the assistant profile's worker is full access", async () => {
    assistantMock.profile = { execution: { runtimeMode: "full-access" } };
    expect(await createSubmitted("codex")).toMatchObject({ runtimeMode: "full-access" });
  });

  it("keeps the provider default for other profile modes or no profile", async () => {
    assistantMock.profile = { execution: { runtimeMode: "supervised" } };
    expect(await createSubmitted("codex")).toMatchObject({ runtimeMode: "supervised" });
    assistantMock.profile = undefined;
    expect(await createSubmitted("codex")).toMatchObject({ runtimeMode: "supervised" });
  });

  it("degrades exactly like other new sessions when the harness lacks full access", async () => {
    assistantMock.profile = { execution: { runtimeMode: "full-access" } };
    setHarnessModeLimits("codex", {
      runtimeModes: { "full-access": "no" },
      newSessionMode: "auto",
    });
    expect(await createSubmitted("codex")).toMatchObject({ runtimeMode: "auto" });
  });
});

describe("voice work for existing chats", () => {
  async function bridge(
    work: (value: ReturnType<typeof useVoiceAppBridge>) => Promise<void>,
    path = "/project",
  ) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    resetSessionsStore([session("chat", path)]);
    direct.goes.mockReset().mockResolvedValue(true);
    direct.send.mockReset().mockResolvedValue({ requestId: "request", earlier: false });
    const onSubmit = vi.fn(async () => true);
    const projects = [{ path, name: "Project" }];
    let value!: ReturnType<typeof useVoiceAppBridge>;
    function Probe() {
      value = useVoiceAppBridge({
        projects,
        sessions: [],
        projectPath: "/project",
        launch: vi.fn(async () => {}),
        appendEmpty: vi.fn(),
        onSubmit,
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Probe)));
      await work(value);
      return { onSubmit, projects };
    } finally {
      await act(async () => root.unmount());
      resetSessionsStore([]);
    }
  }

  function submit(
    workspace: ReturnType<typeof useVoiceAppBridge>["workspace"],
    text: string,
    projectPath = "/project",
  ) {
    return workspace.execute("workspace.sessions.submit", {
      sessionId: "chat",
      projectPath,
      requestId: crypto.randomUUID(),
      text,
    });
  }

  it("sends to a chat without a pane through the Host", async () => {
    const { onSubmit, projects } = await bridge(async ({ workspace }) => {
      expect(
        await workspace.execute("workspace.sessions.submit", {
          sessionId: "chat",
          projectPath: "/project",
          requestId: "r1",
          text: "Check the shop",
        }),
      ).toMatchObject({ status: "accepted", accepted: true });
    });
    expect(direct.send).toHaveBeenCalledOnce();
    expect(direct.send.mock.calls[0]![0]).toMatchObject({ occasion: "voice:r1" });
    expect(onSubmit).not.toHaveBeenCalled();
    // The project is checked again up to the moment the message leaves.
    const { admit } = direct.send.mock.calls[0]![0];
    expect(admit).not.toThrow();
    projects.length = 0;
    expect(admit).toThrow("locked");
  });

  it("registers accepted follow-up work with the Host even when the call closes", async () => {
    const { assistantRequest } = await import("../../../features/assistant/model/assistantClient");
    vi.mocked(assistantRequest).mockClear();
    await bridge(async ({ workspace }) => {
      await workspace.execute("workspace.sessions.submit", {
        sessionId: "chat",
        projectPath: "/project",
        requestId: "first",
        text: "Run checks",
      });
      direct.goes.mockResolvedValue(false);
      expect(await submit(workspace, "Review results")).toMatchObject({ status: "accepted" });
    });
    expect(vi.mocked(assistantRequest).mock.calls.map(([input]) => input)).toEqual([
      { op: "tracked.follow", projectPath: "/project", sessionId: "chat" },
      { op: "tracked.follow", projectPath: "/project", sessionId: "chat" },
    ]);
  });

  it("retries only the follow after a lost acknowledgement and stops at a project lock", async () => {
    const { assistantRequest } = await import("../../../features/assistant/model/assistantClient");
    const follow = vi.mocked(assistantRequest);
    const dropped = new Error("RPC_WS_INTERRUPTED: Host disconnected");
    const local = await import("../../../features/connections/model/localHostState");
    const identity = vi
      .spyOn(local, "localHostIdentity")
      .mockReturnValue({ environmentId: "local-env", machineId: "local-m" });
    vi.useFakeTimers();
    try {
      follow.mockClear().mockRejectedValueOnce(dropped);
      await bridge(async ({ workspace }) => {
        expect(await submit(workspace, "Run once")).toMatchObject({ status: "accepted" });
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(follow).toHaveBeenCalledTimes(2);
      expect(follow.mock.calls[0]![0]).toMatchObject({ requestId: expect.any(String) });
      expect(follow.mock.calls[1]![0]).toMatchObject({
        ...follow.mock.calls[0]![0],
        elapsedMs: expect.any(Number),
      });
      expect(direct.send).toHaveBeenCalledOnce();
      expect(follow.mock.calls[1]![1]).toBe("local-env");
      follow.mockClear().mockRejectedValueOnce(dropped);
      const locked = await bridge(async ({ workspace }) => {
        expect(await submit(workspace, "Second")).toMatchObject({ status: "accepted" });
      });
      locked.projects.length = 0;
      await vi.advanceTimersByTimeAsync(30000);
      expect(follow).toHaveBeenCalledOnce();
    } finally {
      identity.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not retry cancelled follows and only falls back to a legacy call on local refusal", async () => {
    const { assistantRequest } = await import("../../../features/assistant/model/assistantClient");
    const follow = vi.mocked(assistantRequest);
    vi.useFakeTimers();
    try {
      await bridge(async ({ workspace }) => {
        const register = () =>
          workspace.followCreated({
            sessionId: "chat",
            projectPath: "/project",
            prompt: "",
            environmentId: "local-env",
          });
        follow.mockClear().mockRejectedValueOnce(new Error("RPC_WS_VALIDATION: extra fields"));
        await register();
        expect(follow).toHaveBeenLastCalledWith(
          { op: "tracked.follow", projectPath: "/project", sessionId: "chat" },
          "local-env",
        );
        follow.mockClear().mockRejectedValueOnce(new Error("RPC_WS_CANCELLED: cancelled"));
        await register();
        await vi.advanceTimersByTimeAsync(30000);
        expect(follow).toHaveBeenCalledOnce();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("never follows a rejected submission or loses acceptance when following fails", async () => {
    const { assistantRequest } = await import("../../../features/assistant/model/assistantClient");
    vi.mocked(assistantRequest).mockClear();
    await bridge(async ({ workspace }) => {
      direct.send.mockRejectedValueOnce(new Error("not accepted"));
      expect(await submit(workspace, "Check")).toMatchObject({
        status: "rejected",
        error: "not accepted",
      });
      expect(assistantRequest).not.toHaveBeenCalled();
      vi.mocked(assistantRequest).mockRejectedValueOnce(new Error("follow offline"));
      expect(await submit(workspace, "Check")).toMatchObject({ status: "accepted" });
      expect(assistantRequest).toHaveBeenCalledOnce();
    });
  });

  it("never moves a pending follow to a different machine registration", async () => {
    remoteBridgeMock.request
      .mockClear()
      .mockRejectedValueOnce(new Error("RPC_WS_INTERRUPTED: Host disconnected"));
    remoteBridgeMock.shellMap.set("remote-chat", "chat");
    vi.useFakeTimers();
    try {
      await bridge(async ({ workspace }) => {
        direct.goes.mockResolvedValue(false);
        expect(await submit(workspace, "Run checks", "remote://remote-env-1/repo")).toMatchObject({
          status: "accepted",
        });
      }, "remote://remote-env-1/repo");
      expect(remoteBridgeMock.request).toHaveBeenCalledOnce();
      remoteBridgeMock.featureHost.mockResolvedValueOnce({
        machine: { id: "replacement", environmentId: "remote-env-1" },
        projectId: "remote-project",
      });
      await vi.advanceTimersByTimeAsync(30000);
      expect(remoteBridgeMock.request).toHaveBeenCalledOnce();
    } finally {
      remoteBridgeMock.shellMap.clear();
      vi.useRealTimers();
    }
  });

  it("only follows the remote Host session, never its shell or a replacement machine", async () => {
    const { assistantRequest } = await import("../../../features/assistant/model/assistantClient");
    vi.mocked(assistantRequest).mockClear();
    remoteBridgeMock.request.mockClear();
    remoteBridgeMock.shellMap.set("remote-chat", "chat");
    try {
      await bridge(async ({ workspace }) => {
        direct.goes.mockResolvedValue(false);
        expect(await submit(workspace, "Run checks", "remote://remote-env-1/repo")).toMatchObject({
          status: "accepted",
        });
        expect(remoteBridgeMock.request).toHaveBeenCalledExactlyOnceWith(
          "",
          "assistant.v1",
          "assistant.request",
          {
            op: "tracked.follow",
            projectPath: "/repo",
            sessionId: "remote-chat",
            requestId: expect.any(String),
            elapsedMs: expect.any(Number),
          },
          { kind: "machine", machineId: "remote-m1" },
          "remote-env-1",
        );
        remoteBridgeMock.featureHost.mockResolvedValueOnce({
          machine: { id: "other", environmentId: "other" },
          projectId: "other",
        });
        expect(await submit(workspace, "Check again", "remote://remote-env-1/repo")).toMatchObject({
          status: "accepted",
        });
        expect(remoteBridgeMock.request).toHaveBeenCalledOnce();
        expect(assistantRequest).not.toHaveBeenCalled();
      }, "remote://remote-env-1/repo");
    } finally {
      remoteBridgeMock.shellMap.clear();
    }
  });

  it("gives every spoken request its own occasion, also with the same text", async () => {
    await bridge(async ({ workspace }) => {
      await submit(workspace, "continue");
      await submit(workspace, "continue");
    });
    const occasions = direct.send.mock.calls.map(([message]) => message.occasion);
    expect(new Set(occasions).size).toBe(2);
    expect(direct.goes.mock.calls.map(([message]) => message.occasion)).toEqual(occasions);
  });

  it("keeps using the pane of an open chat", async () => {
    const { onSubmit } = await bridge(async ({ workspace }) => {
      direct.goes.mockResolvedValue(false);
      expect(await submit(workspace, "Check the shop")).toMatchObject({ status: "accepted" });
    });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("chat", "Check the shop");
    expect(direct.send).not.toHaveBeenCalled();
  });
});

describe("voice autonomy per-tool consent and remote session targeting", () => {
  afterEach(() => {
    standingConsentMock.read.mockReset().mockResolvedValue({
      fullAccess: false,
      excludes: () => true,
    });
    remoteBridgeMock.featureHost.mockReset().mockResolvedValue({
      machine: { id: "remote-m1", environmentId: "remote-env-1" },
      projectId: "remote-proj-1",
    });
    remoteBridgeMock.remoteList.mockReset().mockResolvedValue([]);
    remoteBridgeMock.shellMap.clear();
    resetSessionsStore([]);
  });

  it("deletes autonomously when deleteSession is granted even if other critical exclusions remain, and checks remote Host consent by environmentId", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const localSession = session("local-s", "/project");
    const remoteSession = session("shell-s", "remote://mac/repo");
    resetSessionsStore([localSession, remoteSession]);
    const onDelete = vi.fn(async () => true);
    const onDeleteNow = vi.fn(async () => true);
    let value!: ReturnType<typeof useVoiceAppBridge>;
    function Probe() {
      value = useVoiceAppBridge({
        projects: [
          { path: "/project", name: "Local" },
          { path: "remote://mac/repo", name: "Remote" },
        ],
        sessions: [localSession, remoteSession],
        projectPath: "/project",
        launch: vi.fn(async () => {}),
        appendEmpty: vi.fn(),
        onDelete,
        onDeleteNow,
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Probe)));
      // Owner granted everything except pushMain: deleteSession IS granted even though fullAccess is false.
      standingConsentMock.read.mockResolvedValueOnce({
        fullAccess: false,
        excludes: (key: string) => key === "pushMain",
      });
      const localResult = await value.workspace.execute("workspace.sessions.delete", {
        projectPath: "/project",
        sessionId: "local-s",
        requestId: "del-local-1",
      });
      expect(localResult).toMatchObject({
        status: "completed",
        confirmation: "not_required_full_access",
      });
      expect(standingConsentMock.read).toHaveBeenCalledWith(undefined);
      expect(onDeleteNow).toHaveBeenCalledWith("local-s");
      expect(onDelete).not.toHaveBeenCalled();

      // Remote project checks the remote Host's environmentId consent; when excluded, it keeps confirmation.
      standingConsentMock.read.mockResolvedValueOnce({
        fullAccess: false,
        excludes: (key: string) => key === "deleteSession",
      });
      onDeleteNow.mockClear();
      const remoteResult = await value.workspace.execute("workspace.sessions.delete", {
        projectPath: "remote://mac/repo",
        sessionId: "shell-s",
        requestId: "del-remote-1",
      });
      expect(remoteResult).toMatchObject({ status: "accepted" });
      expect(standingConsentMock.read).toHaveBeenLastCalledWith("remote-env-1");
      expect(onDeleteNow).not.toHaveBeenCalled();
      expect(onDelete).toHaveBeenCalledWith("shell-s");

      // A remote Host without an environment id cannot borrow local standing permission.
      remoteBridgeMock.featureHost.mockResolvedValueOnce({
        machine: { id: "remote-m1", environmentId: "" },
        projectId: "remote-proj-1",
      });
      standingConsentMock.read.mockClear();
      await value.workspace.execute("workspace.sessions.delete", {
        projectPath: "remote://mac/repo",
        sessionId: "shell-s",
        requestId: "del-remote-2",
      });
      expect(standingConsentMock.read).not.toHaveBeenCalled();
      expect(onDeleteNow).not.toHaveBeenCalled();
      expect(onDelete).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("deduplicates adopted remote sessions in workspace.sessions.list and focuses them by either shell or Host id", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const adopted = session("shell-1", "remote://mac/repo");
    adopted.busy = true;
    resetSessionsStore([adopted]);
    remoteBridgeMock.shellMap.set("host-s1", "shell-1");
    remoteBridgeMock.remoteList.mockResolvedValue([
      {
        id: "host-s1",
        title: "Remote work",
        harness: "codex",
        model: "gpt",
        status: "running",
        archived: false,
        updatedAt: 100,
      },
      {
        id: "host-s2",
        title: "Unopened remote",
        harness: "codex",
        model: "gpt",
        status: "idle",
        archived: false,
        updatedAt: 90,
      },
    ]);
    const onOpen = vi.fn(async () => {});
    const onOpenRemote = vi.fn();
    let value!: ReturnType<typeof useVoiceAppBridge>;
    function Probe() {
      value = useVoiceAppBridge({
        projects: [{ path: "remote://mac/repo", name: "Remote" }],
        sessions: [adopted],
        projectPath: "remote://mac/repo",
        activeId: "shell-1",
        launch: vi.fn(async () => {}),
        appendEmpty: vi.fn(),
        onOpen,
        onOpenRemote,
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Probe)));
      const listed = await value.workspace.execute("workspace.sessions.list", {
        projectPath: "remote://mac/repo",
      });
      expect(listed).toMatchObject({
        status: "completed",
        total: 2,
      });
      expect(
        (listed.sessions as Array<{ id: string; loaded: boolean }>).map((s) => [s.id, s.loaded]),
      ).toEqual([
        ["shell-1", true],
        ["host-s2", false],
      ]);

      // Opening the adopted session by its raw Host ID focuses the existing desktop shell instead of re-adopting.
      await value.workspace.execute("workspace.sessions.open", {
        projectPath: "remote://mac/repo",
        sessionId: "host-s1",
        requestId: "open-adopted",
      });
      expect(onOpen).toHaveBeenCalledWith("shell-1");
      expect(onOpenRemote).not.toHaveBeenCalled();

      // Opening an unopened remote session uses onOpenRemote with the raw Host ID.
      await value.workspace.execute("workspace.sessions.open", {
        projectPath: "remote://mac/repo",
        sessionId: "host-s2",
        requestId: "open-unopened",
      });
      expect(onOpenRemote).toHaveBeenCalledWith("remote://mac/repo", "host-s2");
    } finally {
      await act(async () => root.unmount());
    }
  });
});
