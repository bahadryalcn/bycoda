// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { rememberRemoteSession, remoteSessionFor } from "../../connections/model/connections";
import { appendUser } from "../../../integrations/harness/core/apply";
import { CONTINUE_PROMPT, INTERRUPT_MESSAGE, canAutoContinue } from "../../sessions/model/inFlight";
import {
  leaf,
  leafIds,
  newAgentTab,
  newChangesTab,
  newCommitTab,
  newFileTab,
  newEditorWorkspaceTab,
  newReleaseNotesWorkspaceTab,
  newSessionChangesTab,
  newSubagentTab,
  newTab,
  newTerminalFile,
  newIntegrationTab,
  openEditorTab,
  splitPane,
} from "./layout";
import { createProjectTerminal, splitTerminalInDock } from "../../projects/model/projectTerminal";
import { newSession, sessionWorkCwd, type Session } from "../../sessions/model/session";
import {
  collectWorkspaceSnapshot,
  hydrateWorkspaceSnapshot,
  parseWorkspaceSnapshot,
} from "./workspaceSnapshot";

function chat(id: string, cwd: string): Session {
  const session = newSession("cursor", cwd);
  session.id = id;
  session.blocks = [{ id: "u1", role: "user", text: "hello" }];
  session.providerSessionId = "p1";
  return session;
}

it("restores the remote Host of a projectless draft and its acknowledged conversation", () => {
  const draft = { ...newSession("codex", "~"), remoteExecutionEnvironmentId: "office" };
  const tab = newTab(draft.id);
  rememberRemoteSession(draft.id, "office-session");
  const snapshot = collectWorkspaceSnapshot([tab], [draft], tab.id, "~", new Map());
  rememberRemoteSession(draft.id, undefined);

  const restored = hydrateWorkspaceSnapshot(snapshot, new Map());
  expect(restored?.sessions[0]).toMatchObject({ cwd: "~", remoteExecutionEnvironmentId: "office" });
  expect(remoteSessionFor(draft.id)).toBe("office-session");
});

it("restores an unsent handoff card and drops a damaged one", () => {
  const handoffCard = {
    from: "claude" as const,
    to: "codex" as const,
    brief: "Finish search",
    source: { sessionId: "source-chat", blockId: "reply", title: "Shop search" },
  };
  const target = { ...newSession("codex", "/shop"), handoffCard };
  const tab = newTab(target.id);
  const snapshot = JSON.parse(
    JSON.stringify(collectWorkspaceSnapshot([tab], [target], tab.id, "/shop", new Map())),
  );
  expect(hydrateWorkspaceSnapshot(snapshot, new Map())?.sessions[0].handoffCard).toEqual(
    handoffCard,
  );
  snapshot.sessions[0].handoffCard.brief = "";
  expect(hydrateWorkspaceSnapshot(snapshot, new Map())?.sessions[0].handoffCard).toBeUndefined();
});

it("restores unsent note and inbox cards and drops damaged ones", () => {
  const noteCard = { id: "note-a", slug: "review", title: "Review", body: "Check the totals" };
  const inboxCard = {
    provider: "github" as const,
    kind: "issue" as const,
    identifier: "#12",
    title: "Add filters",
    url: "https://github.com/acme/shop/issues/12",
    source: "acme/shop",
    labels: [{ name: "ui", color: "336699" }],
    prompt: "Work on this GitHub issue:\n\n#12 Add filters",
  };
  const target = { ...newSession("codex", "/shop"), noteCard, inboxCard };
  const tab = newTab(target.id);
  const snapshot = JSON.parse(
    JSON.stringify(collectWorkspaceSnapshot([tab], [target], tab.id, "/shop", new Map())),
  );
  expect(hydrateWorkspaceSnapshot(snapshot, new Map())?.sessions[0]).toMatchObject({
    noteCard,
    inboxCard,
  });
  snapshot.sessions[0].noteCard.body = "";
  snapshot.sessions[0].inboxCard.prompt = "";
  const restored = hydrateWorkspaceSnapshot(snapshot, new Map())?.sessions[0];
  expect(restored?.noteCard).toBeUndefined();
  expect(restored?.inboxCard).toBeUndefined();
});

it("restores the scratch directory without upgrading old projectless tabs", () => {
  const scratch = newSession("codex", "~");
  const legacy = { ...newSession("codex", "~"), scratchWorkspace: undefined };
  const tab = newTab(scratch.id);
  const snapshot = collectWorkspaceSnapshot(
    [tab, newTab(legacy.id)],
    [scratch, legacy],
    tab.id,
    "~",
    new Map(),
  );
  const parsed = parseWorkspaceSnapshot(JSON.parse(JSON.stringify(snapshot)));
  expect(parsed).not.toBeNull();
  const restored = hydrateWorkspaceSnapshot(parsed!, new Map());
  expect(restored?.sessions.find((session) => session.id === scratch.id)).toMatchObject({
    scratchWorkspace: true,
  });
  expect(
    restored?.sessions.find((session) => session.id === legacy.id)?.scratchWorkspace,
  ).toBeUndefined();
  expect(restored?.sessions.map(sessionWorkCwd)).toContain(sessionWorkCwd(scratch));
});

describe("remote conversation identity across a restart", () => {
  beforeEach(() => localStorage.clear());

  it("restores the host binding and cached title after browser storage is lost", () => {
    const shell = newSession("codex", "remote://env/repo");
    rememberRemoteSession(shell.id, "host-thread");
    localStorage.setItem(
      `bycoda.remote-history.v2:${shell.cwd}`,
      JSON.stringify([{ id: "host-thread", title: "Repair the build", harness: "claude" }]),
    );
    const tab = newTab(shell.id);
    const snapshot = collectWorkspaceSnapshot([tab], [shell], tab.id, shell.cwd, new Map());
    expect(snapshot.sessions[0]).toMatchObject({
      remoteSessionId: "host-thread",
      title: "Repair the build",
      harness: "claude",
    });
    localStorage.clear();
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(remoteSessionFor(shell.id)).toBe("host-thread");
    expect(restored?.sessions[0].title).toBe("Repair the build");
  });

  it("keeps a newer live binding when the saved snapshot is older", () => {
    const shell = newSession("codex", "remote://env/repo");
    rememberRemoteSession(shell.id, "old-thread");
    const tab = newTab(shell.id);
    const snapshot = collectWorkspaceSnapshot([tab], [shell], tab.id, shell.cwd, new Map());
    rememberRemoteSession(shell.id, "new-thread");
    hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(remoteSessionFor(shell.id)).toBe("new-thread");
  });

  it("drops a stub whose host session is already bound to another shell", () => {
    const open = newSession("codex", "remote://env/repo");
    const duplicate = newSession("codex", "remote://env/repo");
    const other = newSession("codex", "remote://env/repo");
    rememberRemoteSession(open.id, "host-thread");
    const duplicateTab = newTab(duplicate.id);
    const otherTab = newTab(other.id);
    rememberRemoteSession(duplicate.id, "host-thread");
    rememberRemoteSession(other.id, "other-thread");
    const snapshot = collectWorkspaceSnapshot(
      [duplicateTab, otherTab],
      [duplicate, other],
      otherTab.id,
      duplicate.cwd,
      new Map(),
    );
    localStorage.clear();
    rememberRemoteSession(open.id, "host-thread");
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(restored?.sessions.map((session) => session.id)).toEqual([other.id]);
    expect(restored?.tabs.map((tab) => tab.id)).toEqual([otherTab.id]);
    expect(remoteSessionFor(open.id)).toBe("host-thread");
    expect(remoteSessionFor(duplicate.id)).toBeUndefined();
    expect(remoteSessionFor(other.id)).toBe("other-thread");
  });

  it("restores only the first of two stubs that share a host session", () => {
    const first = newSession("codex", "remote://env/repo");
    const second = newSession("codex", "remote://env/repo");
    rememberRemoteSession(first.id, "host-thread");
    const base = newTab(first.id);
    const tab = {
      ...base,
      layout: splitPane(base.layout, first.id, "right", second.id),
    };
    const snapshot = collectWorkspaceSnapshot([tab], [first, second], tab.id, first.cwd, new Map());
    snapshot.sessions[1].remoteSessionId = "host-thread";
    localStorage.clear();
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(restored?.sessions.map((session) => session.id)).toEqual([first.id]);
    expect(leafIds(restored!.tabs[0].layout)).toEqual([first.id]);
    expect(remoteSessionFor(first.id)).toBe("host-thread");
    expect(remoteSessionFor(second.id)).toBeUndefined();
  });

  it("does not restore host bindings onto local conversations", () => {
    const local = chat("local", "/repo");
    const tab = newTab(local.id);
    const snapshot = collectWorkspaceSnapshot([tab], [local], tab.id, local.cwd, new Map());
    snapshot.sessions[0].remoteSessionId = "unrelated-host-thread";
    hydrateWorkspaceSnapshot(snapshot, new Map([[local.id, local]]));
    expect(remoteSessionFor(local.id)).toBeUndefined();
  });
});

describe("project return snapshots", () => {
  it("migrates saved host file tabs to shared remote paths", () => {
    const project = "remote://env/repo";
    const file = {
      ...newFileTab("/repo/src/index.ts", "/repo", false, undefined, project),
      remoteFile: {
        machineId: "machine",
        projectId: "project",
        relativePath: "src/index.ts",
      },
    };
    const tab = newEditorWorkspaceTab(file);
    const snapshot = collectWorkspaceSnapshot([tab], [], tab.id, project, new Map());
    const restored = parseWorkspaceSnapshot(snapshot);
    expect(restored?.tabs[0].editorPanes[0].files[0]).toMatchObject({
      path: "remote://env/repo/src/index.ts",
      cwd: project,
    });
    expect(restored?.tabs[0].editorPanes[0].files[0].remoteFile).toBeUndefined();
    const malformed = JSON.parse(JSON.stringify(snapshot));
    malformed.tabs[0].editorPanes[0].files[0].remoteFile = { machineId: 42 };
    expect(parseWorkspaceSnapshot(malformed)).toBeNull();
  });
  it("restores a host diff tab with its review state", () => {
    const project = "remote://env/repo";
    const file = {
      ...newFileTab("/repo/a.ts", "/repo", true, "staged", project),
      remoteFile: {
        machineId: "machine",
        projectId: "project",
        relativePath: "a.ts",
      },
    };
    const tab = newEditorWorkspaceTab(file);
    const snapshot = collectWorkspaceSnapshot([tab], [], tab.id, project, new Map());
    const restored = parseWorkspaceSnapshot(snapshot);
    expect(restored?.tabs[0].editorPanes[0].files[0]).toMatchObject({
      review: true,
      changeKind: "staged",
      path: "remote://env/repo/a.ts",
    });
  });
  function saved() {
    const sessions = [
      chat("a1", "/alpha"),
      chat("a2", "/alpha"),
      chat("b1", "/beta"),
      chat("b2", "/beta"),
    ];
    const tabs = sessions.map((session) => ({
      ...newTab(session.id),
      id: `tab-${session.id}`,
    }));
    return {
      ...collectWorkspaceSnapshot(tabs, sessions, "tab-b2", "/beta", new Map()),
      projectReturnTargets: [
        { projectPath: "/alpha", tabId: "a2" },
        { projectPath: "/beta", tabId: "b2" },
      ],
    };
  }

  it("collects and round-trips choices while rejecting stale references", () => {
    const sessions = [chat("a1", "/alpha"), chat("a2", "/alpha"), chat("b2", "/beta")];
    const tabs = sessions.map((session) => ({
      ...newTab(session.id),
      id: `tab-${session.id}`,
    }));
    const memory = new Map([
      ["/alpha", "a2"],
      ["/beta", "b2"],
      ["/gone", "missing"],
    ]);
    const snapshot = collectWorkspaceSnapshot(tabs, sessions, "tab-b2", "/beta", memory);
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect([...(restored?.projectReturnMemory ?? [])]).toEqual([
      ["/alpha", "a2"],
      ["/beta", "b2"],
    ]);
    expect(memory.size).toBe(3);
  });

  it("restores both project choices, not just the active tab", () => {
    const restored = hydrateWorkspaceSnapshot(saved(), new Map());
    expect(restored?.projectReturnMemory?.get("/alpha")).toBe("a2");
    expect(restored?.projectReturnMemory?.get("/beta")).toBe("b2");
  });

  it("loads old snapshots and seeds only the active project", () => {
    const { projectReturnTargets: _targets, ...old } = saved();
    const restored = hydrateWorkspaceSnapshot(old, new Map());
    expect([...(restored?.projectReturnMemory ?? [])]).toEqual([["/beta", "b2"]]);
  });

  it("prunes invalid entries and uses the last valid duplicate", () => {
    const raw = saved();
    const parsed = parseWorkspaceSnapshot({
      ...raw,
      projectReturnTargets: [
        null,
        42,
        {},
        { projectPath: "/alpha", tabId: 12 },
        { projectPath: "/alpha/", tabId: "a1" },
        { projectPath: "/alpha", tabId: "a2" },
        { projectPath: "/gone", tabId: "missing" },
        { projectPath: "/beta", tabId: "a1" },
      ],
    });
    expect(parsed?.projectReturnTargets).toEqual([{ projectPath: "/alpha", tabId: "a2" }]);
  });

  it("lets the restored active tab override inconsistent saved preference", () => {
    const raw = saved();
    raw.projectReturnTargets[1].tabId = "tab-b1";
    expect(hydrateWorkspaceSnapshot(raw, new Map())?.projectReturnMemory?.get("/beta")).toBe("b2");
  });

  it.each([null, "broken", {}])("ignores a malformed choice list: %j", (projectReturnTargets) => {
    const restored = hydrateWorkspaceSnapshot({ ...saved(), projectReturnTargets }, new Map());
    expect(restored?.tabs).toHaveLength(4);
    expect([...(restored?.projectReturnMemory ?? [])]).toEqual([["/beta", "b2"]]);
  });

  it("rechecks project membership against loaded sessions", () => {
    const restored = hydrateWorkspaceSnapshot(saved(), new Map([["a2", chat("a2", "/moved")]]));
    expect(restored?.projectReturnMemory?.has("/alpha")).toBe(false);
    expect(restored?.projectReturnMemory?.get("/beta")).toBe("b2");
  });
});

describe("collectWorkspaceSnapshot", () => {
  it("preserves standalone documents without assigning their folder to a project", () => {
    const document = newEditorWorkspaceTab({
      ...newFileTab("/Downloads/report.pdf", "/Downloads"),
      external: true,
    });
    const snapshot = collectWorkspaceSnapshot([document], [], document.id, "/repo", new Map());
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(restored?.projectCwd).toBe("/repo");
    expect(restored?.tabs[0]?.editorPanes[0]?.files[0]).toMatchObject({
      path: "/Downloads/report.pdf",
      cwd: "/Downloads",
      external: true,
    });
  });
  it("stores tabs, stubs, and the focused tab — not transcripts", () => {
    const session = chat("s1", "/tmp/a");
    session.worktreeCwd = "/tmp/a-worktrees/feature";
    session.worktreeRemoved = true;
    session.blocks.push({ id: "a1", role: "assistant", text: "hi" });
    const file = newFileTab("/tmp/a/README.md", "/tmp/a");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [session], "t1", "/tmp/a", new Map());
    expect(snapshot.activeTabId).toBe("t1");
    expect(snapshot.tabs[0]?.editorPanes[0]?.files[0]?.path).toBe("/tmp/a/README.md");
    expect(snapshot.sessions).toEqual([
      expect.objectContaining({
        id: "s1",
        cwd: "/tmp/a",
        providerSessionId: "p1",
        worktreeCwd: "/tmp/a-worktrees/feature",
        worktreeRemoved: true,
      }),
    ]);
    expect("blocks" in snapshot.sessions[0]!).toBe(false);
    expect(snapshot.projectTerminals).toEqual([]);
  });

  it("drops agent tabs, and the pane holding only them", () => {
    const file = newFileTab("/tmp/a/README.md", "/tmp/a");
    const agent = newAgentTab("Audit the UI", "/tmp/a", {
      sessionId: "worker",
      leadId: "s1",
      harness: "codex",
    });
    const mixed = newAgentTab("Audit the engine", "/tmp/a", {
      sessionId: "worker-2",
      leadId: "s1",
      harness: "codex",
    });
    const tab = {
      ...newTab("s1"),
      id: "t1",
      layout: splitPane(newTab("s1").layout, "s1", "right", "e1"),
      editorPanes: [
        { id: "e1", files: [agent], activeFileId: agent.id },
        { id: "e2", files: [file, mixed], activeFileId: mixed.id },
      ],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [], "t1", "/tmp/a", new Map());
    const panes = snapshot.tabs[0]!.editorPanes;
    // The agent-only pane is gone along with its leaf; the mixed one keeps its
    // file and falls back to it as the active tab.
    expect(panes.map((pane) => pane.id)).toEqual(["e2"]);
    expect(panes[0]!.files.map((entry) => entry.path)).toEqual(["/tmp/a/README.md"]);
    expect(panes[0]!.activeFileId).toBe(file.id);
    expect(leafIds(snapshot.tabs[0]!.layout)).toEqual(["s1"]);
  });

  it("drops transient subagent tabs while keeping the owning chat", () => {
    const sub = newSubagentTab("/tmp/a", {
      parentSessionId: "s1",
      childSessionId: "child-1",
      title: "issue-1521",
      harness: "claude",
    });
    const tab = {
      ...newTab("s1"),
      id: "t1",
      layout: splitPane(newTab("s1").layout, "s1", "right", "e1"),
      editorPanes: [{ id: "e1", files: [sub], activeFileId: sub.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [], "t1", "/tmp/a", new Map());
    expect(snapshot.tabs[0]!.editorPanes).toEqual([]);
    expect(leafIds(snapshot.tabs[0]!.layout)).toEqual(["s1"]);
  });

  it("keeps workspace files and chat when the snapshot drops live work-item documents", () => {
    const chat = newTab("s1");
    const workItem = newIntegrationTab(
      { source: "mention", provider: "jira", ref: "ENG-42" },
      "/tmp/a",
    );
    const file = newFileTab("/tmp/a/README.md", "/tmp/a");
    const withDocument = openEditorTab(chat, workItem);
    const withBoth = openEditorTab(openEditorTab(chat, file), workItem);
    const only = collectWorkspaceSnapshot([withDocument], [], chat.id, "/tmp/a", new Map());
    const mixed = collectWorkspaceSnapshot([withBoth], [], chat.id, "/tmp/a", new Map());

    expect(leafIds(only.tabs[0]!.layout)).toEqual(["s1"]);
    expect(mixed.tabs[0]!.editorPanes[0]?.files).toHaveLength(1);
    expect(mixed.tabs[0]!.editorPanes[0]?.activeFileId).toBe(file.id);
    expect(mixed.tabs[0]!.editorPanes[0]?.files[0]?.path).toBe(file.path);
  });

  it("round-trips a unified Changes tab", () => {
    const file = newChangesTab("/tmp/a", "/tmp/a/src/lib.rs", "staged");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [], "t1", "/tmp/a", new Map());
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    const restored = workspace?.tabs[0]?.editorPanes[0]?.files[0];
    expect(restored?.changes).toBe(true);
    expect(restored?.review).toBe(true);
    expect(restored?.path).toBe("/tmp/a/src/lib.rs");
    expect(restored?.changeKind).toBe("staged");
  });

  it("round-trips a session-scoped Changes tab", () => {
    const file = newSessionChangesTab("/tmp/a", "session-a", "/tmp/a/src/lib.rs");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [], "t1", "/tmp/a", new Map());
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map())?.tabs[0]?.editorPanes[0]
      ?.files[0];
    expect(restored?.sessionChanges).toEqual({ sessionId: "session-a" });
    expect(restored?.review).toBe(true);
    expect(restored?.path).toBe("/tmp/a/src/lib.rs");
  });

  it("preserves a worktree editor's execution directory and owning project", () => {
    const file = newFileTab(
      "/repo-worktrees/feature/readme.md",
      "/repo-worktrees/feature",
      false,
      undefined,
      "/repo",
    );
    const tab = {
      ...newTab("editor"),
      editorPanes: [{ id: "editor", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [], tab.id, "/repo", new Map());
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map())?.tabs[0]?.editorPanes[0]
      ?.files[0];
    expect(restored).toMatchObject({
      cwd: "/repo-worktrees/feature",
      projectCwd: "/repo",
    });
  });

  it("round-trips a commit review tab", () => {
    const file = newCommitTab("/tmp/a", {
      sha: "abc1234deadbeef",
      shortSha: "abc1234",
      subject: "Fix the graph",
    });
    const tab = {
      ...newTab("s1"),
      id: "t1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [], "t1", "/tmp/a", new Map());
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    const restored = workspace?.tabs[0]?.editorPanes[0]?.files[0];
    expect(restored?.commit).toEqual({
      sha: "abc1234deadbeef",
      shortSha: "abc1234",
      subject: "Fix the graph",
    });
  });

  it("round-trips a release-note descriptor", () => {
    const tab = newReleaseNotesWorkspaceTab({ version: "0.1.22" });
    const snapshot = collectWorkspaceSnapshot([tab], [], tab.id, "~", new Map());
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());

    expect(workspace?.tabs[0]?.editorPanes[0]?.files[0]?.releaseNotes).toEqual({
      version: "0.1.22",
    });
    expect(workspace?.sessions).toEqual([]);
  });

  it("stores the project terminal dock", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const dock = createProjectTerminal("/tmp/a", term);
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [dock],
    );
    expect(snapshot.projectTerminals).toEqual([
      expect.objectContaining({
        projectPath: "/tmp/a",
        side: "bottom",
        open: true,
      }),
    ]);
    expect(snapshot.projectTerminals[0]?.pane.files[0]?.id).toBe(term.id);
  });

  it("round-trips split terminal groups and discards invalid or repeated members", () => {
    const first = newTerminalFile("/tmp/a", "zsh");
    const second = newTerminalFile("/tmp/a", "zsh 2");
    const dock = splitTerminalInDock(createProjectTerminal("/tmp/a", first), first.id, second);
    dock.splitGroups = [[first.id, second.id, first.id, "missing"], [second.id]];
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [dock],
    );
    expect(snapshot.projectTerminals[0]?.splitGroups).toEqual([[first.id, second.id]]);
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(workspace?.projectTerminals?.[0]?.splitGroups).toEqual([[first.id, second.id]]);
  });

  it("does not restore a remote command dock as a local terminal", () => {
    const project = "remote://fixture/project";
    const dock = createProjectTerminal(project, newTerminalFile(project, "Code block"));
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      project,
      new Map(),
      [dock],
    );
    expect(snapshot.projectTerminals).toEqual([]);
    const workspace = hydrateWorkspaceSnapshot(
      { ...snapshot, projectTerminals: [dock] },
      new Map(),
    );
    expect(workspace?.projectTerminals).toEqual([]);
  });

  it("stores the last dock side for new projects", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const dock = createProjectTerminal("/tmp/a", term);
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [dock],
      "right",
    );
    expect(snapshot.lastDockSide).toBe("right");
    expect(
      collectWorkspaceSnapshot([{ ...newTab("s1"), id: "t1" }], [], "t1", "/tmp/a", new Map())
        .lastDockSide,
    ).toBeUndefined();
  });
});

describe("parseWorkspaceSnapshot", () => {
  it("returns null for empty or invalid payloads", () => {
    expect(parseWorkspaceSnapshot(null)).toBeNull();
    expect(parseWorkspaceSnapshot({ tabs: [], activeTabId: "t1" })).toBeNull();
    expect(parseWorkspaceSnapshot({ tabs: [{}], activeTabId: "t1" })).toBeNull();
  });

  it("keeps a valid last dock side and drops an invalid one", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [createProjectTerminal("/tmp/a", term)],
      "right",
    );
    const raw = JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;
    expect(parseWorkspaceSnapshot(raw)?.lastDockSide).toBe("right");
    raw.lastDockSide = "diagonal";
    expect(parseWorkspaceSnapshot(raw)?.lastDockSide).toBeUndefined();
  });

  it("drops unknown fields and repairs a missing active tab", () => {
    const tab = { ...newTab("s1"), id: "t1" };
    const parsed = parseWorkspaceSnapshot({
      tabs: [{ ...tab, extra: true }],
      sessions: [
        {
          id: "s1",
          harness: "cursor",
          runtimeMode: "supervised",
          cwd: "/tmp/a",
        },
      ],
      activeTabId: "missing",
      projectCwd: "/tmp/a",
    });
    expect(parsed?.activeTabId).toBe("t1");
    expect(parsed?.tabs[0] && "extra" in parsed.tabs[0]).toBe(false);
  });

  it("prefers a tab from the saved project when the active tab is missing", () => {
    const background = chat("background", "/byshoot");
    const foreground = chat("foreground", "/jira");
    const backgroundTab = newTab(background.id);
    const foregroundTab = newTab(foreground.id);
    const snapshot = collectWorkspaceSnapshot(
      [backgroundTab, foregroundTab],
      [background, foreground],
      "missing",
      foreground.cwd,
      new Map(),
    );

    expect(parseWorkspaceSnapshot(snapshot)?.activeTabId).toBe(foregroundTab.id);
  });

  it("opens No project when no tab from the saved project survives", () => {
    const background = chat("background", "/byshoot");
    const foreground = chat("foreground", "/jira");
    const backgroundTab = newTab(background.id);
    const foregroundTab = newTab(foreground.id);
    const snapshot = collectWorkspaceSnapshot(
      [backgroundTab, foregroundTab],
      [background, foreground],
      foregroundTab.id,
      foreground.cwd,
      new Map(),
    );

    const restored = hydrateWorkspaceSnapshot(
      snapshot,
      new Map(),
      new Set(),
      new Set([foreground.id]),
    );
    const activeTab = restored?.tabs.find((tab) => tab.id === restored.activeTabId);
    const activeSession = restored?.sessions.find((session) => session.id === activeTab?.focusedId);

    expect(restored?.projectCwd).toBe("~");
    expect(activeSession).toMatchObject({ cwd: "~", blocks: [] });
    expect(restored?.tabs.map((tab) => tab.id)).toContain(backgroundTab.id);
    expect(restored?.sessions.some((session) => session.id === foreground.id)).toBe(false);
  });

  it("keeps No project selected after another restart with project tabs in the background", () => {
    const background = chat("background", "/byshoot");
    const blank = newSession("cursor", "~");
    const blankTab = newTab(blank.id);
    const snapshot = collectWorkspaceSnapshot(
      [newTab(background.id), blankTab],
      [background, blank],
      blankTab.id,
      "~",
      new Map(),
    );

    expect(hydrateWorkspaceSnapshot(snapshot, new Map())).toMatchObject({
      activeTabId: blankTab.id,
      projectCwd: "~",
    });
  });

  it.each([
    { releaseNotes: { version: "" } },
    { releaseNotes: { version: 123 } },
    {
      releaseNotes: { version: "0.1.22" },
      plan: { sessionId: "s", blockId: "b", title: "Plan" },
    },
    { releaseNotes: { version: "0.1.22" }, review: true },
    { releaseNotes: { version: "0.1.22" }, changes: true },
    { releaseNotes: { version: "0.1.22" }, terminal: true },
    {
      releaseNotes: { version: "0.1.22" },
      commit: { sha: "abc", shortSha: "abc", subject: "x" },
    },
  ])("rejects a tab whose release pane is invalid: %j", (descriptor) => {
    const valid = { ...newTab("session-a"), id: "valid-tab" };
    const invalidPaneId = "invalid-release-pane";
    const invalid = {
      kind: "session",
      id: "invalid-tab",
      layout: leaf(invalidPaneId),
      focusedId: invalidPaneId,
      editorPanes: [
        {
          id: invalidPaneId,
          activeFileId: "release-file",
          files: [
            {
              id: "release-file",
              path: "release-notes:0.1.22",
              cwd: "~",
              ...descriptor,
            },
          ],
        },
      ],
      terminalPanes: [],
    };

    const parsed = parseWorkspaceSnapshot({
      tabs: [valid, invalid],
      sessions: [],
      activeTabId: "invalid-tab",
      projectCwd: "~",
    });
    expect(parsed?.tabs.map((tab) => tab.id)).toEqual(["valid-tab"]);

    const workspace = parsed && hydrateWorkspaceSnapshot(parsed, new Map());
    expect(workspace?.sessions.some((session) => session.id === invalidPaneId)).toBe(false);
  });
});

describe("hydrateWorkspaceSnapshot", () => {
  it("reopens splits, file panes, and stored transcripts", () => {
    const left = chat("s1", "/tmp/a");
    const right = chat("s2", "/tmp/a");
    const file = newFileTab("/tmp/a/src/lib.rs", "/tmp/a");
    const tab = {
      ...newTab("s1"),
      id: "t1",
      layout: {
        type: "split" as const,
        id: "split1",
        dir: "right" as const,
        children: [leaf("s1"), leaf("e1")],
        sizes: [0.5, 0.5],
      },
      focusedId: "e1",
      editorPanes: [{ id: "e1", files: [file], activeFileId: file.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [left, right], "t1", "/tmp/a", new Map());
    const loaded = new Map([
      [
        "s1",
        {
          ...left,
          blocks: [...left.blocks, { id: "a1", role: "assistant" as const, text: "stored" }],
        },
      ],
    ]);
    const workspace = hydrateWorkspaceSnapshot(snapshot, loaded);
    expect(workspace?.tabs).toHaveLength(1);
    expect(workspace?.tabs[0]?.layout).toEqual(tab.layout);
    expect(workspace?.tabs[0]?.editorPanes[0]?.files[0]?.path).toBe("/tmp/a/src/lib.rs");
    expect(workspace?.sessions.find((session) => session.id === "s1")?.blocks).toEqual(
      loaded.get("s1")?.blocks,
    );
    expect(workspace?.sessions.find((session) => session.id === "s2")?.blocks).toEqual([]);
  });

  it("marks in-flight chats interrupted and adds a tab if they were parked", () => {
    const open = chat("s1", "/tmp/a");
    const parked = chat("s2", "/tmp/a");
    parked.busy = true;
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [open, parked],
      "t1",
      "/tmp/a",
      new Map(),
    );
    const workspace = hydrateWorkspaceSnapshot(
      snapshot,
      new Map([
        ["s1", open],
        ["s2", parked],
      ]),
      new Set(["s2"]),
    );
    expect(workspace?.tabs).toHaveLength(2);
    const resumed = workspace?.sessions.find((session) => session.id === "s2");
    expect(resumed?.busy).toBe(false);
    expect(resumed?.blocks.some((block) => block.text === INTERRUPT_MESSAGE)).toBe(true);
  });

  it("continues a Codex snapshot with its saved model and settings before discovery", () => {
    const session: Session = {
      ...chat("s1", "/tmp/a"),
      harness: "codex",
      model: "codex:gpt-5.6-sol",
      modelSettings: { reasoningEffort: "high", serviceTier: "priority" },
    };
    const tab = newTab(session.id);
    const snapshot = collectWorkspaceSnapshot([tab], [session], tab.id, session.cwd, new Map());
    const restored = hydrateWorkspaceSnapshot(snapshot, new Map(), new Set([session.id]))
      ?.sessions[0];
    expect(restored).toBeDefined();
    expect(restored?.model).toBe("codex:gpt-5.6-sol");
    expect(restored?.modelSettings).toEqual(session.modelSettings);
    expect(canAutoContinue(restored!)).toBe(true);
    const continued = appendUser(restored!, CONTINUE_PROMPT);
    expect(continued.blocks.at(-1)?.turnModel).toEqual({
      harness: "codex",
      id: "codex:gpt-5.6-sol",
      name: "GPT-5.6-Sol",
    });
  });

  it("keeps terminal-only tabs", () => {
    const term = newTerminalFile("/tmp/a");
    const tab = {
      kind: "session" as const,
      id: "t1",
      layout: leaf("p1"),
      focusedId: "p1",
      editorPanes: [],
      terminalPanes: [{ id: "p1", files: [term], activeFileId: term.id }],
    };
    const snapshot = collectWorkspaceSnapshot([tab], [], "t1", "/tmp/a", new Map());
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(workspace?.tabs[0]?.terminalPanes[0]?.files[0]?.terminal).toBe(true);
  });

  it("restores a project terminal dock", () => {
    const term = { ...newTerminalFile("/tmp/a"), foreground: "vite" };
    const dock = {
      ...createProjectTerminal("/tmp/a", term),
      side: "left" as const,
      size: 300,
      open: false,
    };
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [dock],
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(workspace?.projectTerminals).toEqual([
      expect.objectContaining({
        projectPath: "/tmp/a",
        side: "left",
        size: 300,
        open: false,
      }),
    ]);
    expect(workspace?.projectTerminals?.[0]?.pane.files[0]?.terminal).toBe(true);
    expect(workspace?.projectTerminals?.[0]?.pane.files[0]?.foreground).toBeUndefined();
  });

  it("restores the last dock side", () => {
    const term = newTerminalFile("/tmp/a", "zsh");
    const snapshot = collectWorkspaceSnapshot(
      [{ ...newTab("s1"), id: "t1" }],
      [],
      "t1",
      "/tmp/a",
      new Map(),
      [createProjectTerminal("/tmp/a", term)],
      "left",
    );
    const workspace = hydrateWorkspaceSnapshot(snapshot, new Map());
    expect(workspace?.lastDockSide).toBe("left");
  });
});

describe("worktree tab cleanup", () => {
  it("drops tabs the caller leaves out, with sessions only they showed", () => {
    const main = chat("main", "/repo");
    const feature = { ...chat("feature", "/repo"), worktreeCwd: "/trees/a" };
    const mainTab = { ...newTab("main"), id: "tab-main" };
    const featureTab = { ...newTab("feature"), id: "tab-feature" };
    const snapshot = collectWorkspaceSnapshot(
      [mainTab, featureTab],
      [main, feature],
      "tab-feature",
      "/repo",
      new Map(),
      [],
      undefined,
      (tab) => tab.id !== "tab-feature",
    );
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual(["tab-main"]);
    expect(snapshot.sessions.map((stub) => stub.id)).toEqual(["main"]);
  });
});
