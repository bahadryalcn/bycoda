// @vitest-environment happy-dom
import { act, createElement, useState, type Dispatch, type SetStateAction } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrchestrationRun } from "../../features/orchestration/model/orchestration";
import { useUnseenFinishedSessions } from "../../features/sessions/hooks/useUnseenFinishedSessions";
import {
  clearComposerDraft,
  getComposerDraft,
  setComposerDraft,
} from "../../features/sessions/model/draftCache";
import { liveAgentsFromSessions } from "../../features/sessions/model/liveAgents";
import { rememberRemoteSession } from "../../features/connections/model/connections";
import { remotePath } from "../../features/connections/model/remoteProjects";
import { newSession, type Session } from "../../features/sessions/model/session";
import { newTab, type WorkspaceTab } from "../../features/workspace/model/layout";
import { useIdleSessionDetach } from "./useIdleSessionDetach";

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
  localStorage.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function chat(id: string, patch: Partial<Session> = {}): Session {
  return {
    ...newSession("claude", "/repo"),
    id,
    blocks: [
      { id: `${id}-user`, role: "user", text: "Review the assigned files" },
      { id: `${id}-answer`, role: "assistant", text: "The assignment is complete." },
    ],
    ...patch,
  };
}

function run(status: OrchestrationRun["status"]): OrchestrationRun {
  return {
    version: 1,
    leadId: "lead",
    cwd: "/repo",
    status,
    allowedHarnesses: ["claude"],
    maxWorkers: 1,
    cli: "bycoda",
    tasks: [],
    continuations: 0,
    requests: {},
  };
}

type WorkspaceState = {
  sessions: Session[];
  tabs: WorkspaceTab[];
  orchestrationRuns: OrchestrationRun[];
  busySessionIds: ReadonlySet<string>;
  activeSessionId: string;
  liveAgentsEnabled: boolean;
  retainedSessionIds?: readonly string[];
};

function mountWorkspace(initial: Partial<WorkspaceState> = {}) {
  let props: WorkspaceState = {
    sessions: [
      chat("lead", { busy: true }),
      chat("worker", { busy: true, orchestrationLeadId: "lead" }),
      chat("other"),
    ],
    tabs: [newTab("lead"), newTab("other")],
    orchestrationRuns: [run("active")],
    busySessionIds: new Set(["lead", "worker"]),
    activeSessionId: "other",
    liveAgentsEnabled: true,
    ...initial,
  };
  const sessionsRef = { current: props.sessions };
  const tabsRef = { current: props.tabs };
  const openingSessionIds = { current: new Set<string>() };
  const loadedSessionCache = { current: new Map<string, Session>() };
  const skipForgetSessionIds = { current: new Set<string>() };
  let snapshot!: {
    sessions: Session[];
    unseenFinishedIds: Set<string>;
    setSessions: Dispatch<SetStateAction<Session[]>>;
  };

  function Workspace(state: WorkspaceState) {
    const [sessions, setSessions] = useState(state.sessions);
    sessionsRef.current = sessions;
    tabsRef.current = state.tabs;
    const unseenFinishedIds = useUnseenFinishedSessions(
      sessions,
      state.busySessionIds,
      state.activeSessionId,
    );
    useIdleSessionDetach({
      ...state,
      sessions,
      sessionsRef,
      tabsRef,
      unseenFinishedIds,
      openingSessionIds,
      loadedSessionCache,
      skipForgetSessionIds,
      setSessions,
    });
    snapshot = { sessions, unseenFinishedIds, setSessions };
    return null;
  }

  act(() => root!.render(createElement(Workspace, props)));
  const update = (patch: Partial<WorkspaceState>) => {
    props = { ...props, ...patch };
    act(() => {
      if (patch.sessions) snapshot.setSessions(patch.sessions);
      root!.render(createElement(Workspace, props));
    });
  };
  return {
    snapshot: () => snapshot,
    update,
    ids: () => snapshot.sessions.map((session) => session.id),
    finish: (status: OrchestrationRun["status"] = "finished") =>
      update({
        sessions: snapshot.sessions.map((session) => ({ ...session, busy: false })),
        busySessionIds: new Set(),
        orchestrationRuns: [run(status)],
      }),
    openingSessionIds: openingSessionIds.current,
    cache: loadedSessionCache.current,
    skipForgetSessionIds: skipForgetSessionIds.current,
  };
}

async function advance(milliseconds = 250) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

describe("idle session detachment", () => {
  it("retains delegated children of an idle worker retained by its open lead", async () => {
    const lead = chat("lead");
    const worker = chat("worker", { orchestrationLeadId: lead.id });
    const child = chat("worker-child", {
      modelSettings: {
        delegationParent: JSON.stringify({
          parentSessionId: worker.id,
          runId: "worker-run",
          kind: "subagent",
          model: "claude:haiku",
          startedAt: 1,
        }),
      },
    });
    const workspace = mountWorkspace({
      sessions: [lead, worker, child],
      tabs: [newTab(lead.id)],
      orchestrationRuns: [],
      busySessionIds: new Set(),
      liveAgentsEnabled: false,
    });
    await advance(5_250);
    expect(workspace.ids()).toEqual([lead.id, worker.id, child.id]);
  });

  it.each(["tab", "background", "opening", "protected"])(
    "retains completed delegated children with their %s parent across discovery polls",
    async (owner) => {
      const parent = chat("parent", owner === "background" ? { continuingElsewhere: true } : {});
      const child = chat("delegated-child", {
        modelSettings: {
          delegationParent: JSON.stringify({
            parentSessionId: parent.id,
            runId: "delegated-run",
            kind: "subagent",
            model: "claude:haiku",
            startedAt: 1,
          }),
        },
      });
      const unrelated = chat("unrelated-child", {
        ...child,
        id: "unrelated-child",
        cwd: "/another-project",
      });
      const workspace = mountWorkspace({
        sessions: [parent, child, unrelated],
        tabs: owner === "tab" ? [newTab(parent.id)] : [],
        orchestrationRuns: [],
        busySessionIds: new Set(),
        liveAgentsEnabled: false,
      });
      if (owner === "opening") workspace.openingSessionIds.add(parent.id);
      if (owner === "protected") workspace.skipForgetSessionIds.add(parent.id);
      await advance(5_250);
      expect(workspace.ids()).toEqual([parent.id, child.id]);
      workspace.openingSessionIds.delete(parent.id);
      workspace.skipForgetSessionIds.delete(parent.id);
      workspace.update({
        tabs: [],
        sessions: [{ ...parent, continuingElsewhere: undefined }, child],
      });
      await advance();
      expect(workspace.snapshot().sessions).toEqual([]);
    },
  );

  it("keeps a Social panel conversation and its unsent draft without a workspace tab", async () => {
    const social = chat("social-panel", { blocks: [] });
    setComposerDraft(social.id, "Keep this social draft");
    const workspace = mountWorkspace({
      sessions: [social],
      tabs: [],
      orchestrationRuns: [],
      busySessionIds: new Set(),
      liveAgentsEnabled: false,
      retainedSessionIds: [social.id],
    });
    await advance();
    expect(workspace.ids()).toEqual([social.id]);
    expect(getComposerDraft(social.id)).toBe("Keep this social draft");
    clearComposerDraft(social.id);
  });

  it("uses the latest panel ownership when cleanup was scheduled before the panel opened", async () => {
    const social = chat("late-social-panel", { blocks: [] });
    const workspace = mountWorkspace({
      sessions: [social],
      tabs: [],
      orchestrationRuns: [],
      busySessionIds: new Set(),
      liveAgentsEnabled: false,
    });
    await advance(100);
    workspace.update({ retainedSessionIds: [social.id] });
    await advance(150);
    expect(workspace.ids()).toEqual([social.id]);
    workspace.update({ retainedSessionIds: [] });
    await advance();
    expect(workspace.snapshot().sessions).toEqual([]);
  });

  it("keeps a Host-running session attached after its tab closes until the Host finishes", async () => {
    const running = chat("running", { continuingElsewhere: true });
    const workspace = mountWorkspace({
      sessions: [running, chat("other")],
      tabs: [newTab("other")],
      orchestrationRuns: [],
      busySessionIds: new Set(["running"]),
      liveAgentsEnabled: false,
    });
    await advance();
    expect(workspace.ids()).toContain("running");
    workspace.update({
      sessions: [{ ...running, continuingElsewhere: undefined }, chat("other")],
      busySessionIds: new Set(),
    });
    await advance();
    expect(workspace.ids()).not.toContain("running");
  });

  it("retains finished workers until their lead closes, then drops them", async () => {
    const workspace = mountWorkspace();
    await advance();
    workspace.finish();
    await advance();
    expect(workspace.ids()).toContain("worker");

    workspace.update({ tabs: [newTab("other")] });
    await advance(249);
    expect(workspace.ids()).toContain("worker");
    await advance(1);

    expect(workspace.ids()).toEqual(["lead", "other"]);
    expect(workspace.snapshot().unseenFinishedIds).toEqual(new Set(["lead"]));
    expect(
      liveAgentsFromSessions(workspace.snapshot().sessions, workspace.snapshot().unseenFinishedIds),
    ).toMatchObject([{ id: "lead", done: true }]);
  });

  it.each(["active", "paused"] as const)(
    "keeps idle workers of a closed lead attached while the run is %s",
    async (status) => {
      const workspace = mountWorkspace();
      workspace.finish(status);
      workspace.update({ tabs: [newTab("other")] });
      await advance();
      expect(workspace.ids()).toContain("worker");

      workspace.update({ orchestrationRuns: [run("finished")] });
      await advance();
      expect(workspace.ids()).not.toContain("worker");
    },
  );

  it.each(["finished", "stopped"] as const)(
    "uses the latest %s run and closed tabs when a detach timer is already pending",
    async (status) => {
      const workspace = mountWorkspace();
      await advance(100);
      workspace.finish(status);
      workspace.update({ tabs: [newTab("other")] });
      await advance(150);
      expect(workspace.ids()).not.toContain("worker");
    },
  );

  it.each(["busy", "opening", "transferring"] as const)(
    "does not detach a %s worker even after the run finishes",
    async (reason) => {
      const workspace = mountWorkspace({
        sessions: [
          chat("worker", { orchestrationLeadId: "lead", busy: reason === "busy" }),
          chat("other"),
        ],
        tabs: [newTab("other")],
        orchestrationRuns: [run("finished")],
        busySessionIds: new Set(reason === "busy" ? ["lead", "worker"] : []),
      });
      if (reason === "opening") workspace.openingSessionIds.add("worker");
      if (reason === "transferring") workspace.skipForgetSessionIds.add("worker");
      await advance();
      expect(workspace.ids()).toContain("worker");
    },
  );

  it("keeps ordinary unseen finished chats until they are focused", async () => {
    const workspace = mountWorkspace({
      sessions: [chat("ordinary", { busy: true }), chat("other")],
      tabs: [newTab("other")],
      orchestrationRuns: [],
      busySessionIds: new Set(["ordinary"]),
    });
    workspace.finish();
    await advance();
    expect(workspace.snapshot().unseenFinishedIds).toEqual(new Set(["ordinary"]));
    expect(workspace.ids()).toContain("ordinary");

    workspace.update({ tabs: [newTab("ordinary")], activeSessionId: "ordinary" });
    await advance();
    expect(workspace.snapshot().unseenFinishedIds.size).toBe(0);
    workspace.update({ tabs: [], activeSessionId: "other" });
    await advance();
    expect(workspace.ids()).not.toContain("ordinary");
  });

  it("does not mark an owner-stopped background chat as unseen finished", async () => {
    const stopped = chat("stopped", { busy: true });
    const workspace = mountWorkspace({
      sessions: [stopped, chat("other")],
      tabs: [newTab("other")],
      orchestrationRuns: [],
      busySessionIds: new Set(["stopped"]),
    });
    workspace.update({
      sessions: [
        {
          ...stopped,
          busy: false,
          blocks: [
            { id: "u1", role: "user", text: "go", turnOutcome: "stopped" },
            { id: "s1", role: "system", notice: "interrupt", text: "Stopped by you." },
          ],
        },
        chat("other"),
      ],
      busySessionIds: new Set(),
    });
    await advance();
    expect(workspace.snapshot().unseenFinishedIds.size).toBe(0);
  });

  it("does not retain unseen finished chats when Live Agents is disabled", async () => {
    const workspace = mountWorkspace({
      sessions: [chat("ordinary", { busy: true }), chat("other")],
      tabs: [newTab("other")],
      orchestrationRuns: [],
      busySessionIds: new Set(["ordinary"]),
    });
    workspace.finish();
    await advance();
    workspace.update({ liveAgentsEnabled: false });
    await advance();
    expect(workspace.ids()).toEqual(["other"]);
  });

  it("keeps inbox discussions mounted without marking them unseen", async () => {
    const workspace = mountWorkspace({
      sessions: [chat("inbox", { inboxAsk: true, busy: true }), chat("other")],
      tabs: [newTab("other")],
      orchestrationRuns: [],
      busySessionIds: new Set(["inbox"]),
    });
    workspace.finish();
    await advance();
    expect(workspace.snapshot().unseenFinishedIds.size).toBe(0);
    expect(workspace.ids()).toContain("inbox");
  });

  it("drops a closed idle chat and leaves its unsent composer text in the draft cache", async () => {
    setComposerDraft("ordinary", "Follow-up still being written");
    const workspace = mountWorkspace({
      sessions: [chat("ordinary"), chat("other")],
      tabs: [newTab("other")],
      orchestrationRuns: [],
      busySessionIds: new Set(),
    });
    await advance();
    expect(workspace.ids()).toEqual(["other"]);
    expect(getComposerDraft("ordinary")).toBe("Follow-up still being written");
    clearComposerDraft("ordinary");
  });

  it.each([
    ["busy", { busy: true }],
    ["continuing", { continuingElsewhere: true }],
  ])(
    "drops a closed %s remote tab once another tab shows its Host session",
    async (_, state: Partial<Session>) => {
      const cwd = remotePath("env", "/srv/app");
      const closed = chat("closed-shell", { cwd, ...state });
      const reopened = chat("reopened-shell", { cwd, busy: true });
      rememberRemoteSession(closed.id, "host-session");
      const workspace = mountWorkspace({
        sessions: [closed],
        tabs: [],
        orchestrationRuns: [],
        busySessionIds: new Set([closed.id]),
      });
      await advance();
      // Still bound: its machine's list keeps its run state current.
      expect(workspace.ids()).toEqual([closed.id]);

      rememberRemoteSession(reopened.id, "host-session");
      workspace.update({
        sessions: [closed, reopened],
        tabs: [newTab(reopened.id)],
        busySessionIds: new Set([closed.id, reopened.id]),
      });
      await advance();
      const agents = liveAgentsFromSessions(workspace.snapshot().sessions);
      expect(agents.map((agent) => agent.id)).toEqual([reopened.id]);
    },
  );

  it("drops a running remote tab whose close removed its binding", async () => {
    const shell = chat("shell", { cwd: remotePath("env", "/srv/app"), busy: true });
    rememberRemoteSession(shell.id, "host-session");
    const workspace = mountWorkspace({
      sessions: [shell],
      tabs: [newTab(shell.id)],
      orchestrationRuns: [],
      busySessionIds: new Set([shell.id]),
    });
    await advance();
    rememberRemoteSession(shell.id);
    workspace.update({ tabs: [] });
    await advance();
    expect(workspace.ids()).toEqual([]);
  });

  it("keeps an unbound remote tab that is still open while its first message runs", async () => {
    const shell = chat("new-shell", { cwd: remotePath("env", "/srv/app"), busy: true });
    const workspace = mountWorkspace({
      sessions: [shell],
      tabs: [newTab(shell.id)],
      orchestrationRuns: [],
      busySessionIds: new Set([shell.id]),
    });
    await advance();
    expect(workspace.ids()).toEqual([shell.id]);
  });

  it("cancels pending detachment when the workspace unmounts", async () => {
    const workspace = mountWorkspace();
    workspace.finish();
    workspace.update({ tabs: [newTab("other")] });
    act(() => root!.unmount());
    root = undefined;
    await advance();
    expect(workspace.ids()).toContain("worker");
  });
});
