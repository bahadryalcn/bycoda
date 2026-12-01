// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadRecents, rememberProject } from "../../features/projects/model/recents";
import { draftTarget, saveDraftTarget } from "../../features/connections/model/draftTarget";
import { ProjectNotFoundError } from "../../features/projects/model/projectLocationError";
import { launchReceiver } from "../../features/quick-composer/model/launchDelivery";
import type { QuickLaunch } from "../../features/quick-composer/model/quickComposer";
import { newSession, type Attachment, type Session } from "../../features/sessions/model/session";
import {
  leafIds,
  newTab,
  splitPane,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { filterTabsForProject } from "../../features/workspace/model/workspaceTabGroups";
import { acceptQuickLaunch } from "./quickLaunchSession";
import { submitAfterProjectSync, type SubmissionAcceptance } from "./submissionAcceptance";

const storedValues = new Map<string, string>();
vi.stubGlobal("localStorage", {
  clear: () => storedValues.clear(),
  getItem: (key: string) => storedValues.get(key) ?? null,
  setItem: (key: string, value: string) => storedValues.set(key, value),
  removeItem: (key: string) => storedValues.delete(key),
});

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function setup(reveal = false) {
  const oldSession = newSession("codex", "/old-project");
  const oldTab = newTab(oldSession.id);
  void rememberProject(oldSession.cwd).catch(() => {});
  const state = {
    sessions: [oldSession],
    tabs: [oldTab],
    projectCwd: oldSession.cwd,
    recents: loadRecents(),
    activeTabId: oldTab.id,
  };
  const request: QuickLaunch = {
    cwd: "/new-project",
    harness: "codex",
    prompt: "hello from the floating composer",
    reveal,
  };
  const commit = vi.fn((id: string, text: string, _attachments: Attachment[]) => {
    state.sessions = state.sessions.map((session) =>
      session.id === id
        ? {
            ...session,
            blocks: [...session.blocks, { id: "user-turn", role: "user" as const, text }],
          }
        : session,
    );
    return true;
  });
  const submit = vi.fn((...args: Parameters<typeof commit>): SubmissionAcceptance =>
    commit(...args),
  );
  const workspace = {
    getSessions: () => state.sessions,
    updateSessions: (update: (sessions: Session[]) => Session[]) => {
      state.sessions = update(state.sessions);
    },
    appendTab: vi.fn((tab: WorkspaceTab) => {
      state.tabs.push(tab);
    }),
    setProjectCwd: vi.fn((cwd: string) => {
      state.projectCwd = cwd;
    }),
    setRecents: vi.fn((recents: typeof state.recents) => {
      state.recents = recents;
    }),
    revealTab: vi.fn((id: string, cwd: string) => {
      // Assert the title bar and recents already point at the revealed project.
      expect(
        filterTabsForProject(state.tabs, state.sessions, state.projectCwd).some(
          (tab) => tab.id === id,
        ),
      ).toBe(true);
      expect(state.recents[0].path).toBe(request.cwd);
      expect(cwd).toBe(request.cwd);
      state.activeTabId = id;
    }),
    submit,
    saveDraft: vi.fn((id: string, text: string, _attachments: Attachment[]) => {
      state.sessions = state.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              blocks: [
                ...session.blocks,
                {
                  id: "draft-turn",
                  role: "user" as const,
                  text,
                  draft: true,
                },
              ],
            }
          : session,
      );
      return true;
    }),
  };
  const queue = [{ id: "quick-session", request }];
  const ack = vi.fn(async () => {
    queue.shift();
  });
  const receive = launchReceiver({
    take: async () => queue[0] ?? null,
    accept: (launch, id) => acceptQuickLaunch(launch, id, workspace),
    ack,
    accepted: new Set(),
    accepting: new Map(),
    disposed: () => false,
  });
  return { state, oldTab, request, commit, workspace, queue, ack, receive };
}

it("switches project and recents before revealing a cross-project quick session", async () => {
  const { state, workspace, receive } = setup(true);
  await receive();
  expect(state.projectCwd).toBe("/new-project");
  expect(state.recents.map((entry) => entry.path)).toEqual(["/new-project", "/old-project"]);
  expect(workspace.revealTab).toHaveBeenCalledOnce();
  expect(
    filterTabsForProject(state.tabs, state.sessions, state.projectCwd).map((tab) => tab.id),
  ).toContain(state.activeTabId);
});

it("leaves the selected project, recents, and active tab unchanged for background launches", async () => {
  const { state, oldTab, workspace, receive } = setup();
  await receive();
  expect(state.projectCwd).toBe("/old-project");
  expect(state.activeTabId).toBe(oldTab.id);
  expect(state.recents.map((entry) => entry.path)).toEqual(["/old-project"]);
  expect(workspace.setProjectCwd).not.toHaveBeenCalled();
  expect(workspace.setRecents).not.toHaveBeenCalled();
  expect(workspace.revealTab).not.toHaveBeenCalled();
});

it("starts the first turn in the mode picked in the floating composer", async () => {
  const { request, workspace } = setup();
  request.intent = "orchestrate";
  await acceptQuickLaunch(request, "quick-session", workspace);
  expect(workspace.submit).toHaveBeenCalledWith("quick-session", request.prompt, [], {
    intent: "orchestrate",
  });
});

it("keeps the model or provider the launch chose, and leaves its account open", async () => {
  const chosen = setup();
  chosen.request.model = "codex:test";
  await acceptQuickLaunch(chosen.request, "with-model", chosen.workspace);
  const { model } = chosen.state.sessions.find((session) => session.id === "with-model")!;
  expect(draftTarget("with-model")).toMatchObject({ harness: "codex", model, chosen: "model" });
  expect(draftTarget("with-model")).not.toHaveProperty("account");

  const open = setup();
  await acceptQuickLaunch(open.request, "provider-only", open.workspace);
  expect(draftTarget("provider-only")).toMatchObject({ harness: "codex", chosen: "provider" });
});

it("leaves helpers open unless the launch names them, also as Off", async () => {
  const open = setup();
  await acceptQuickLaunch(open.request, "open-helpers", open.workspace);
  expect(draftTarget("open-helpers")).toMatchObject({ helpersOpen: true });
  expect(draftTarget("open-helpers")).not.toHaveProperty("helpersChosen");
  for (const id of ["crossAdvisor", "crossSubagents"])
    expect(draftTarget("open-helpers")?.settings).not.toHaveProperty(id);

  const off = setup();
  off.request.modelSettings = { crossAdvisor: "null" };
  await acceptQuickLaunch(off.request, "advisor-off", off.workspace);
  expect(draftTarget("advisor-off")).toMatchObject({
    settings: { crossAdvisor: "null" },
    helpersOpen: true,
    helpersChosen: ["crossAdvisor", "advisor"],
  });
  expect(draftTarget("advisor-off")?.settings).not.toHaveProperty("crossSubagents");
});

it("uses this computer's helper accounts only for projects here", async () => {
  const advisor = { harness: "codex", model: "codex:test" };
  const start = async (id: string, cwd: string, ...mark: [{ agentText: true }?]) => {
    const launch = setup();
    launch.request.cwd = cwd;
    launch.request.modelSettings = {
      crossAdvisor: JSON.stringify({ ...advisor, providerAccountId: "work" }),
    };
    await acceptQuickLaunch(launch.request, id, launch.workspace, undefined, ...mark);
    const session = launch.state.sessions.find((entry) => entry.id === id)!;
    return { target: draftTarget(id)!, session };
  };
  const read = (settings?: Record<string, string>) => JSON.parse(settings!.crossAdvisor!);

  const here = await start("here", "/new-project");
  expect(read(here.target.settings)).toEqual({ ...advisor, providerAccountId: "work" });
  expect(here.target).not.toHaveProperty("helperAccountsOpen");

  const there = await start("there", "remote://shop/new-project");
  expect(read(there.target.settings)).toEqual(advisor);
  expect(read(there.session.modelSettings)).toEqual(advisor);
  expect(there.target).toMatchObject({
    helperAccountsOpen: true,
    helpersChosen: ["crossAdvisor", "advisor"],
  });

  // An agent's chat is already on that computer, so its accounts are too.
  const agent = await start("agent", "remote://shop/new-project", { agentText: true });
  expect(read(agent.target.settings)).toEqual({ ...advisor, providerAccountId: "work" });
});

it("does not replace a target that was saved before the launch arrived", async () => {
  const { request, workspace } = setup();
  const saved = {
    harness: "claude" as const,
    model: "claude:test",
    settings: {},
    mode: "supervised" as const,
    chosen: "owner" as const,
  };
  saveDraftTarget("again", saved);
  await acceptQuickLaunch(request, "again", workspace);
  expect(draftTarget("again")).toEqual(saved);
});

it("starts the first turn in the session named by the delivery", async () => {
  const { request, workspace } = setup();
  await acceptQuickLaunch(request, "app-lead-start-1", workspace);
  expect(workspace.submit).toHaveBeenCalledWith("app-lead-start-1", request.prompt, [], {});
});

it("marks an agent's message and draft, but never from the launch itself", async () => {
  // The quick composer has no shell lines: its `!` text starts a chat as a normal message.
  const bang = setup();
  bang.request.prompt = "!check the totals";
  await acceptQuickLaunch(bang.request, "bang", bang.workspace);
  expect(bang.workspace.submit).toHaveBeenCalledWith("bang", "!check the totals", [], {});
  const mark = { agentText: true } as const;
  const sent = setup();
  await acceptQuickLaunch(sent.request, "marked", sent.workspace, undefined, mark);
  expect(sent.workspace.submit).toHaveBeenCalledWith("marked", sent.request.prompt, [], mark);
  const saved = setup();
  saved.request.draft = true;
  await acceptQuickLaunch(saved.request, "draft", saved.workspace, undefined, mark);
  expect(saved.workspace.saveDraft).toHaveBeenCalledWith("draft", saved.request.prompt, [], mark);
  const owner = setup();
  await acceptQuickLaunch({ ...owner.request, ...mark }, "owner", owner.workspace);
  expect(owner.workspace.submit).toHaveBeenCalledWith("owner", owner.request.prompt, [], {});
});

it("creates a draft-only session without submitting an agent turn", async () => {
  const { state, request, workspace } = setup();
  request.draft = true;
  await acceptQuickLaunch(request, "quick-session", workspace);
  expect(workspace.submit).not.toHaveBeenCalled();
  expect(workspace.saveDraft).toHaveBeenCalledWith("quick-session", request.prompt, []);
  expect(state.sessions.find((session) => session.id === "quick-session")).toMatchObject({
    quickLaunchAccepted: true,
    blocks: [
      {
        role: "user",
        text: request.prompt,
        draft: true,
      },
    ],
  });
  await acceptQuickLaunch(request, "quick-session", workspace);
  expect(workspace.saveDraft).toHaveBeenCalledOnce();
  state.sessions = state.sessions.map((session) =>
    session.id === "quick-session"
      ? {
          ...session,
          quickLaunchAccepted: undefined,
          blocks: session.blocks.map((block) => ({ ...block, draft: false })),
        }
      : session,
  );
  await acceptQuickLaunch(request, "quick-session", workspace);
  expect(workspace.saveDraft).toHaveBeenCalledOnce();
});

it("does not send again into a chat its launch already started before a restart", async () => {
  const { state, request, workspace } = setup();
  // After a restart the app has the tab, but only the Host has the message.
  const shell = { ...newSession("codex", request.cwd), id: "quick-session" };
  state.sessions = [...state.sessions, shell];
  const startedChat = vi.fn(async (): Promise<Session | undefined> => ({
    ...shell,
    blocks: [{ id: "first", role: "user", text: request.prompt }],
  }));
  await acceptQuickLaunch(request, "quick-session", { ...workspace, startedChat });
  // A cleared conversation was started too.
  startedChat.mockResolvedValue({ ...shell, blocks: [] });
  await acceptQuickLaunch(request, "quick-session", { ...workspace, startedChat });
  expect(startedChat).toHaveBeenCalledWith("quick-session");
  expect(workspace.submit).not.toHaveBeenCalled();
});

it("keeps a launch waiting while the Host cannot say whether it started", async () => {
  const { state, request, workspace } = setup();
  const startedChat = vi.fn(async () => {
    throw new Error("offline");
  });
  await expect(
    acceptQuickLaunch(request, "quick-session", { ...workspace, startedChat }),
  ).rejects.toThrow("offline");
  expect(state.sessions.some((session) => session.id === "quick-session")).toBe(false);
  expect(workspace.submit).not.toHaveBeenCalled();
});

it("places successive sessions in right and down splits of the same tab", async () => {
  const { state, oldTab, request, workspace } = setup(true);
  request.cwd = state.sessions[0].cwd;
  request.draft = true;
  const placeSession = vi.fn(
    (sessionId: string, placement: { direction: "right" | "down"; besideSessionId: string }) => {
      const tab = state.tabs.find((entry) =>
        leafIds(entry.layout).includes(placement.besideSessionId),
      );
      if (!tab) throw new Error("Target pane unavailable");
      state.tabs = state.tabs.map((entry) =>
        entry.id === tab.id
          ? {
              ...entry,
              layout: splitPane(
                entry.layout,
                placement.besideSessionId,
                placement.direction,
                sessionId,
              ),
              focusedId: sessionId,
            }
          : entry,
      );
      return tab.id;
    },
  );
  await acceptQuickLaunch(
    request,
    "right-session",
    { ...workspace, placeSession },
    { direction: "right", besideSessionId: state.sessions[0].id },
  );
  await acceptQuickLaunch(
    request,
    "down-session",
    { ...workspace, placeSession },
    { direction: "down", besideSessionId: "right-session" },
  );
  expect(state.tabs).toHaveLength(1);
  expect(state.tabs[0].id).toBe(oldTab.id);
  expect(state.tabs[0].layout).toMatchObject({
    type: "split",
    dir: "right",
    children: [
      { type: "leaf", id: state.sessions[0].id },
      {
        type: "split",
        dir: "down",
        children: [
          { type: "leaf", id: "right-session" },
          { type: "leaf", id: "down-session" },
        ],
      },
    ],
  });
  expect(workspace.appendTab).not.toHaveBeenCalled();
  expect(workspace.revealTab).toHaveBeenLastCalledWith(oldTab.id, request.cwd);
  expect(workspace.submit).not.toHaveBeenCalled();
});

it("rejects a missing pane before adding or submitting a session", async () => {
  const { state, request, workspace } = setup();
  await expect(
    acceptQuickLaunch(
      request,
      "lost-session",
      {
        ...workspace,
        placeSession: () => {
          throw new Error("Target pane unavailable");
        },
      },
      { direction: "right", besideSessionId: "missing" },
    ),
  ).rejects.toThrow("Target pane unavailable");
  expect(state.sessions.some((session) => session.id === "lost-session")).toBe(false);
  expect(workspace.submit).not.toHaveBeenCalled();
});

it("does not acknowledge or mark accepted while project synchronization is pending", async () => {
  const { state, workspace, commit, ack, receive } = setup();
  let resolveSync!: (location: { path: string; identity: string; moved: boolean }) => void;
  const sync = new Promise<{ path: string; identity: string; moved: boolean }>((resolve) => {
    resolveSync = resolve;
  });
  workspace.submit.mockImplementationOnce((...args) =>
    submitAfterProjectSync({
      cwd: "/new-project",
      sync,
      applyLocationChange: vi.fn(),
      submit: () => commit(...args),
      onError: vi.fn(),
    }),
  );
  const pending = receive();
  await vi.waitFor(() => expect(workspace.submit).toHaveBeenCalledOnce());
  expect(ack).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(state.sessions.find((s) => s.id === "quick-session")?.quickLaunchAccepted).toBeUndefined();
  resolveSync({ path: "/new-project", identity: "repo", moved: false });
  await pending;
  expect(commit).toHaveBeenCalledOnce();
  expect(ack).toHaveBeenCalledOnce();
  expect(state.sessions.find((s) => s.id === "quick-session")?.quickLaunchAccepted).toBe(true);
});

it.each(["sync failure", "deferred rejection", "deferred exception"])(
  "retains the prompt after %s and retries the same session",
  async (failure) => {
    const { state, workspace, commit, queue, ack, receive } = setup();
    const onError = vi.fn();
    const deferredSubmit = vi.fn(() => {
      if (failure === "deferred exception") throw new Error("submission failed");
      return false;
    });
    workspace.submit.mockImplementationOnce(() =>
      submitAfterProjectSync({
        cwd: "/new-project",
        sync:
          failure === "sync failure"
            ? Promise.reject(new Error("disk unavailable"))
            : Promise.resolve({
                path: "/new-project",
                identity: "repo",
                moved: false,
              }),
        applyLocationChange: vi.fn(),
        submit: deferredSubmit,
        onError,
      }),
    );
    await expect(receive()).rejects.toThrow("could not accept");
    expect(ack).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
    const session = state.sessions.find((s) => s.id === "quick-session")!;
    expect(session.quickLaunchAccepted).toBeUndefined();
    expect(session.blocks.some((block) => block.role === "user")).toBe(false);
    expect(deferredSubmit).toHaveBeenCalledTimes(failure.startsWith("deferred") ? 1 : 0);
    expect(onError).toHaveBeenCalledTimes(failure === "deferred rejection" ? 0 : 1);

    await vi.advanceTimersByTimeAsync(250);
    expect(queue).toHaveLength(0);
    expect(ack).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    expect(state.sessions.filter((s) => s.id === "quick-session")).toHaveLength(1);
    expect(workspace.appendTab).toHaveBeenCalledOnce();
    expect(state.sessions.find((s) => s.id === "quick-session")?.quickLaunchAccepted).toBe(true);
  },
);

it("retains a missing project's prompt without automatic retries, then accepts an explicit retry after reconnection", async () => {
  const { state, workspace, commit, queue, ack, receive } = setup();
  const onError = vi.fn();
  let connected = false;
  workspace.submit.mockImplementation((...args) =>
    submitAfterProjectSync({
      cwd: "/new-project",
      sync: Promise.resolve(
        connected ? { path: "/new-project", identity: "repo", moved: false } : null,
      ),
      applyLocationChange: vi.fn(),
      submit: () => commit(...args),
      onError,
    }),
  );
  await expect(receive()).rejects.toBeInstanceOf(ProjectNotFoundError);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(workspace.submit).toHaveBeenCalledOnce();
  expect(onError).toHaveBeenCalledOnce();
  expect(commit).not.toHaveBeenCalled();
  expect(ack).not.toHaveBeenCalled();
  expect(queue).toHaveLength(1);
  expect(state.sessions.find((s) => s.id === "quick-session")?.quickLaunchAccepted).toBeUndefined();

  connected = true;
  await receive();
  expect(queue).toHaveLength(0);
  expect(commit).toHaveBeenCalledOnce();
  expect(ack).toHaveBeenCalledOnce();
  expect(workspace.appendTab).toHaveBeenCalledOnce();
});

it("lets the Host's record decide about an agent's first message", async () => {
  for (const draft of [false, true]) {
    const { state, request, workspace } = setup();
    if (draft) request.draft = true;
    const accepted = () =>
      state.sessions.find((session) => session.id === "agent-chat")?.quickLaunchAccepted;
    const deliver = vi.fn(async (session: Session) => {
      expect(session.id).toBe("agent-chat");
      expect(accepted()).toBeFalsy();
    });
    const launch = () =>
      acceptQuickLaunch(request, "agent-chat", workspace, undefined, { agentText: true, deliver });
    deliver.mockRejectedValueOnce(new Error("The account is signed out."));
    await expect(launch()).rejects.toThrow("signed out");
    expect(accepted()).toBeFalsy();
    // A retry uses the same tab, also when it shows a message that the Host may not have.
    workspace.updateSessions((sessions) =>
      sessions.map((session) =>
        session.id === "agent-chat"
          ? { ...session, blocks: [{ id: "first", role: "user", text: request.prompt }] }
          : session,
      ),
    );
    await launch();
    expect(accepted()).toBe(true);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(workspace.appendTab).toHaveBeenCalledOnce();
    expect(workspace.submit).not.toHaveBeenCalled();
    expect(workspace.saveDraft).not.toHaveBeenCalled();
  }
});

it("opens no second tab when the Host already has an agent's chat", async () => {
  const { request, workspace } = setup();
  const hosted = { ...newSession("codex", "/new-project"), id: "agent-chat" };
  const deliver = vi.fn(async () => {});
  await acceptQuickLaunch(
    request,
    "agent-chat",
    { ...workspace, startedChat: async () => hosted },
    undefined,
    { agentText: true, deliver },
  );
  expect(deliver).toHaveBeenCalledExactlyOnceWith(hosted);
  expect(workspace.appendTab).not.toHaveBeenCalled();
});

it("opens, shows and sends nothing once an agent's launch is no longer allowed", async () => {
  for (const allowedChecks of [0, 1]) {
    const { request, workspace } = setup(true);
    const deliver = vi.fn(async () => {});
    let checks = 0;
    const requireAllowed = () => {
      checks += 1;
      if (checks > allowedChecks) throw new Error("Conversation project is locked.");
    };
    await expect(
      acceptQuickLaunch(request, `locked-${allowedChecks}`, workspace, undefined, {
        agentText: true,
        deliver,
        requireAllowed,
      }),
    ).rejects.toThrow("locked");
    expect(workspace.appendTab).toHaveBeenCalledTimes(allowedChecks);
    expect(workspace.revealTab).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  }
});

it("passes only the mark on when a pane sends an agent's message", async () => {
  const mark = { agentText: true as const, requireAllowed: () => {} };
  const sent = setup();
  await acceptQuickLaunch(sent.request, "remote-chat", sent.workspace, undefined, mark);
  expect(sent.workspace.submit).toHaveBeenCalledWith("remote-chat", sent.request.prompt, [], {
    agentText: true,
  });
  const saved = setup();
  saved.request.draft = true;
  await acceptQuickLaunch(saved.request, "remote-draft", saved.workspace, undefined, mark);
  expect(saved.workspace.saveDraft).toHaveBeenCalledWith("remote-draft", saved.request.prompt, [], {
    agentText: true,
  });
});

it("does not submit an accepted prompt again after a lost ACK", async () => {
  const { workspace, ack, receive, queue } = setup();
  ack.mockRejectedValueOnce(new Error("IPC interrupted"));
  await expect(receive()).rejects.toThrow("IPC interrupted");
  await vi.advanceTimersByTimeAsync(250);
  expect(workspace.submit).toHaveBeenCalledOnce();
  expect(queue).toHaveLength(0);
});
