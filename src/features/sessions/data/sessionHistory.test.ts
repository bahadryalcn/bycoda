import { describe, expect, it } from "vitest";
import {
  historyWithLiveSessions,
  filterSessionsByArchive,
  filterSessionsByQuery,
  mergeHistorySummary,
  mergeProjectHistorySummary,
  replaceProjectHistory,
} from "./sessionHistory";
import { newSession, type Session } from "../model/session";
import type { SessionSummary } from "./sessionStore";
import type { OrchestrationRun } from "../../orchestration/model/orchestration";

function summary(id: string, cwd: string, updatedAt = 1): SessionSummary {
  return {
    id,
    cwd,
    harness: "cursor",
    model: "gpt-5",
    runtimeMode: "supervised",
    title: `cursor · ${id}`,
    createdAt: updatedAt,
    updatedAt,
    additions: 0,
    deletions: 0,
  };
}

describe("historyWithLiveSessions", () => {
  it("lists a blank open conversation only while its composer holds unsent text", () => {
    const session: Session = { ...newSession("codex", "/tmp/draft"), id: "typed" };
    expect(historyWithLiveSessions([], [session], session.cwd)).toEqual([]);
    const rows = historyWithLiveSessions(
      [],
      [session],
      session.cwd,
      undefined,
      [],
      new Set(["typed"]),
    );
    expect(rows.map((row) => row.id)).toEqual(["typed"]);
  });
  it("removes a legacy interruption warning once the loaded transcript proves owner Stop", () => {
    const session: Session = {
      ...newSession("codex", "/tmp/stopped"),
      id: "stopped",
      busy: true,
      blocks: [
        { id: "u", role: "user", text: "Work" },
        { id: "stop", role: "system", notice: "interrupt", text: "Stopped by you." },
      ],
    };
    const stored = { ...summary(session.id, session.cwd), interrupted: true };
    expect(historyWithLiveSessions([stored], [session], session.cwd)[0].interrupted).toBe(false);
    expect(session.blocks.at(-1)?.text).toBe("Stopped by you.");
  });
  it("retains a stored interruption during hydration and clears it after a newer turn", () => {
    const session: Session = {
      ...newSession("codex", "/tmp/interrupted"),
      id: "cut",
      busy: true,
      historyPartial: true,
      blocks: [{ id: "u", role: "user", text: "Continue" }],
    };
    const stored = { ...summary(session.id, session.cwd), interrupted: true };
    expect(historyWithLiveSessions([stored], [session], session.cwd)[0].interrupted).toBe(true);
    expect(
      historyWithLiveSessions([stored], [{ ...session, historyPartial: false }], session.cwd)[0]
        .interrupted,
    ).toBe(false);
  });
  it("refreshes provider history for an existing row before the next persistence completes", () => {
    const session: Session = {
      ...newSession("codex", "/tmp/provider-history"),
      id: "history",
      busy: true,
      blocks: [
        {
          id: "u1",
          role: "user",
          text: "First",
          turnModel: { harness: "claude", id: "opus", name: "Opus" },
        },
        {
          id: "u2",
          role: "user",
          text: "Next",
          turnModel: { harness: "codex", id: "gpt", name: "GPT" },
        },
      ],
    };
    const stored = {
      ...summary(session.id, session.cwd),
      providerHistory: { providers: ["claude"] as const, activeHarness: "claude" as const },
    };
    const rows = historyWithLiveSessions(
      [{ ...stored, providerHistory: { ...stored.providerHistory, providers: ["claude"] } }],
      [session],
      session.cwd,
    );
    expect(rows[0].providerHistory).toEqual({
      providers: ["claude", "codex"],
      stages: ["claude", "codex"],
      activeHarness: "codex",
      activeModel: "GPT",
      handedOffFrom: "claude",
    });
    expect(stored.providerHistory.providers).toEqual(["claude"]);
  });
  it("uses turn completion for recency even while persisted history is stale", () => {
    const session: Session = {
      ...newSession("codex", "/tmp/project-a"),
      id: "finished",
      busy: true,
      blocks: [
        { id: "turn", role: "user" as const, text: "Work", startedAt: 100, durationMs: 200 },
      ],
    };
    const history = [
      summary("newer-start", session.cwd, 200),
      summary(session.id, session.cwd, 100),
    ];
    const rows = historyWithLiveSessions(history, [session], session.cwd);
    expect(rows.map((row) => row.id)).toEqual(["finished", "newer-start"]);
    expect(rows[0].lastActivityAt).toBe(300);
    expect(history[1].updatedAt).toBe(100);
    expect(historyWithLiveSessions([], [session], session.cwd)[0].updatedAt).toBe(300);
    session.blocks.push({
      id: "draft",
      role: "user",
      text: "Unsent",
      startedAt: 900,
      durationMs: 0,
      draft: true,
    });
    expect(historyWithLiveSessions(history, [session], session.cwd)[0].lastActivityAt).toBe(300);
    expect(
      historyWithLiveSessions([summary(session.id, session.cwd, 400)], [session], session.cwd)[0]
        .lastActivityAt ?? 400,
    ).toBe(400);
  });

  it("overlays live titles and work-item changes without rewriting persisted metadata", () => {
    const session = {
      ...newSession("codex", "/tmp/project-a"),
      id: "live",
      title: "New live title",
      busy: true,
      linkedWorkItem: {
        kind: "pr" as const,
        repo: "owner/repo",
        number: 4,
        url: "https://example.com/pr/4",
      },
    };
    const stored = { ...summary("live", session.cwd, 100), pinned: true, archived: false };
    const rows = historyWithLiveSessions([stored], [session], session.cwd);
    expect(rows[0]).toMatchObject({
      title: "New live title",
      linkedWorkItem: session.linkedWorkItem,
      updatedAt: 100,
      pinned: true,
      archived: false,
    });
    expect(stored.title).toBe("cursor · live");
  });
  const run: OrchestrationRun = {
    version: 1,
    leadId: "lead",
    cwd: "/tmp/project-a",
    status: "active",
    allowedHarnesses: ["codex"],
    maxWorkers: 2,
    cli: "bycoda",
    continuations: 0,
    requests: {},
    tasks: ["worker-a", "worker-b"].map((id) => ({
      id,
      sessionId: id,
      title: id,
      harness: "codex",
      model: "codex:test",
      prompt: "Task",
      files: [id],
      scopes: [id],
      dependsOn: [],
      status: "running",
      accepted: false,
      result: "",
      delivered: false,
    })),
  };

  it("groups live and already-saved workers under their lead before adoption effects run", () => {
    const sessions = ["lead", "worker-a", "worker-b"].map((id) => ({
      ...newSession("codex", run.cwd),
      id,
      blocks: [{ id: "u", role: "user" as const, text: "Build" }],
      busy: id !== "lead",
    }));
    const rows = historyWithLiveSessions(
      [summary("lead", run.cwd), summary("worker-a", run.cwd), summary("unrelated", run.cwd)],
      sessions,
      run.cwd,
      undefined,
      [run],
    );
    expect(rows.map((row) => row.id).sort()).toEqual(["lead", "unrelated"]);
    expect(rows.find((row) => row.id === "lead")?.orchestration).toMatchObject({
      live: true,
      status: "active",
      tasks: [{ sessionId: "worker-a" }, { sessionId: "worker-b" }],
    });
  });

  it("keeps ownership after restart, cache merges, and replacement runs", () => {
    const history: SessionSummary[] = [
      {
        ...summary("lead", run.cwd),
        orchestration: { status: "paused", tasks: run.tasks },
      },
      summary("worker-a", run.cwd),
      { ...summary("older-worker", run.cwd), orchestrationLeadId: "lead" },
    ];
    const merged = mergeHistorySummary(history, summary("lead", run.cwd, 2));
    const rows = historyWithLiveSessions(merged, [], run.cwd);
    expect(rows.map((row) => row.id)).toEqual(["lead"]);
    expect(rows[0].orchestration?.tasks).toHaveLength(2);
    const replacement = historyWithLiveSessions(merged, [], run.cwd, undefined, [
      { ...run, tasks: [] },
    ]);
    expect(replacement.map((row) => row.id)).toEqual(["lead"]);
    expect(replacement[0].orchestration?.tasks).toEqual([]);
  });

  it("does not inject an internal worker without a loaded run", () => {
    const worker = {
      ...newSession("codex", run.cwd),
      id: "worker",
      orchestrationLeadId: "lead",
      busy: true,
    };
    expect(historyWithLiveSessions([], [worker], run.cwd)).toEqual([]);
  });

  it("drops persisted sessions from other projects", () => {
    const history = [summary("a1", "/tmp/project-a"), summary("b1", "/tmp/project-b")];
    const rows = historyWithLiveSessions(history, [], "/tmp/project-a");
    expect(rows.map((row) => row.id)).toEqual(["a1"]);
  });

  it("does not inject live sessions from other projects", () => {
    const session = newSession("cursor", "/tmp/project-b");
    session.blocks = [{ id: "u1", role: "user", text: "hello" }];
    session.busy = true;

    const rows = historyWithLiveSessions([], [session], "/tmp/project-a");
    expect(rows).toEqual([]);
  });

  it("merges multiple new live sessions with stored history in recency order without duplicates", () => {
    const cwd = "/tmp/project-a";
    const stored = [summary("stored-old", cwd, 100), summary("stored-mid", cwd, 300)];
    const liveA: Session = {
      ...newSession("codex", cwd),
      id: "live-newest",
      busy: true,
      blocks: [{ id: "u1", role: "user", text: "A", startedAt: 400, durationMs: 50 }],
    };
    const liveB: Session = {
      ...newSession("codex", cwd),
      id: "live-older",
      busy: true,
      blocks: [{ id: "u2", role: "user", text: "B", startedAt: 150, durationMs: 50 }],
    };
    const duplicateLive: Session = {
      ...liveA,
      title: "Updated live title",
    };

    const rows = historyWithLiveSessions(stored, [liveB, liveA, duplicateLive], cwd);
    expect(rows.map((row) => row.id)).toEqual([
      "live-newest",
      "stored-mid",
      "live-older",
      "stored-old",
    ]);
    expect(rows[0].title).toBe("Updated live title");
  });

  it("includes live sessions for the active project", () => {
    const session = newSession("cursor", "/tmp/project-a");
    session.blocks = [{ id: "u1", role: "user", text: "hello" }];
    session.busy = true;

    const rows = historyWithLiveSessions([], [session], "/tmp/project-a");
    expect(rows.map((row) => row.id)).toEqual([session.id]);
    expect(rows[0]?.repo).toBe("project-a");
  });

  it("marks drafts appended to started threads and clears stale draft status when sent", () => {
    const session = newSession("cursor", "/tmp/project-a");
    session.id = "draft-session";
    session.busy = true;
    session.blocks = [
      { id: "sent", role: "user", text: "Start here" },
      { id: "reply", role: "assistant", text: "Done" },
      { id: "draft", role: "user", text: "Explore this", draft: true },
    ];

    const draftRows = historyWithLiveSessions([], [session], "/tmp/project-a");
    expect(draftRows[0]?.draft).toBe(true);

    session.blocks = [
      { id: "sent", role: "user", text: "Start here" },
      { id: "reply", role: "assistant", text: "Done" },
      { id: "follow-up", role: "user", text: "Explore this" },
    ];
    session.busy = true;
    const sentRows = historyWithLiveSessions(
      [{ ...draftRows[0], draft: true }],
      [session],
      "/tmp/project-a",
    );
    expect(sentRows[0]?.draft).toBeUndefined();
  });

  it("overlays an automation origin onto an already-saved session", () => {
    const session = newSession("cursor", "/tmp/project-a");
    session.id = "auto-session";
    session.blocks = [{ id: "u1", role: "user", text: "review PRs" }];
    session.automationId = "automation-1";
    session.busy = true;

    const rows = historyWithLiveSessions(
      [summary("auto-session", "/tmp/project-a")],
      [session],
      "/tmp/project-a",
    );
    expect(rows[0]?.automationId).toBe("automation-1");
  });

  it("stamps composer git onto a live session that is not persisted yet", () => {
    const session = newSession("cursor", "/tmp/bycoda");
    session.blocks = [{ id: "u1", role: "user", text: "hello" }];
    session.busy = true;

    const rows = historyWithLiveSessions([], [session], "/tmp/bycoda", {
      repo: "bycoda",
      branch: "main",
    });
    expect(rows[0]).toMatchObject({
      id: session.id,
      repo: "bycoda",
      branch: "main",
    });
  });

  it("copies origin repo from sibling history and prefers the live branch", () => {
    const history = [
      {
        ...summary("a1", "/tmp/agent-terminal"),
        repo: "bycoda",
        branch: "main",
      },
    ];
    const session = newSession("cursor", "/tmp/agent-terminal");
    session.blocks = [{ id: "u1", role: "user", text: "hello" }];
    session.busy = true;

    const rows = historyWithLiveSessions(history, [session], "/tmp/agent-terminal", {
      repo: "agent-terminal",
      branch: "fix-gutter",
    });
    const live = rows.find((row) => row.id === session.id);
    expect(live).toMatchObject({
      repo: "bycoda",
      branch: "fix-gutter",
    });
  });

  it("keeps a session's own branch instead of the project overlay", () => {
    const session = newSession("cursor", "/tmp/agent-terminal");
    session.blocks = [{ id: "u1", role: "user", text: "hello" }];
    session.busy = true;
    session.branch = "feat/picker";

    const rows = historyWithLiveSessions([], [session], "/tmp/agent-terminal", {
      repo: "bycoda",
      branch: "main",
    });
    expect(rows[0]).toMatchObject({
      id: session.id,
      repo: "bycoda",
      branch: "feat/picker",
    });
  });

  it("matches project paths with trailing slashes", () => {
    const history = [summary("a1", "/tmp/project-a/")];

    const rows = historyWithLiveSessions(history, [], "/tmp/project-a");
    expect(rows.map((row) => row.id)).toEqual(["a1"]);
  });
});

describe("filterSessionsByArchive", () => {
  it("hides archived sessions by default", () => {
    const rows = [
      summary("a1", "/tmp/project-a"),
      { ...summary("a2", "/tmp/project-a"), archived: true },
    ];
    expect(filterSessionsByArchive(rows, false).map((row) => row.id)).toEqual(["a1"]);
  });

  it("shows only archived sessions when filtered", () => {
    const rows = [
      summary("a1", "/tmp/project-a"),
      { ...summary("a2", "/tmp/project-a"), archived: true },
    ];
    expect(filterSessionsByArchive(rows, true).map((row) => row.id)).toEqual(["a2"]);
  });
});

describe("filterSessionsByQuery", () => {
  it("returns all rows when the query is empty", () => {
    const rows = [summary("a1", "/tmp/project-a"), summary("a2", "/tmp/project-a")];
    expect(filterSessionsByQuery(rows, "  ").map((row) => row.id)).toEqual(["a1", "a2"]);
  });

  it("matches conversation titles", () => {
    const rows = [
      {
        ...summary("a1", "/tmp/project-a"),
        title: "cursor · Fix sidebar search",
      },
      {
        ...summary("a2", "/tmp/project-a"),
        title: "cursor · Archive sessions",
      },
    ];
    expect(filterSessionsByQuery(rows, "sidebar").map((row) => row.id)).toEqual(["a1"]);
  });

  it("matches model and branch labels", () => {
    const rows = [
      { ...summary("a1", "/tmp/project-a"), model: "gpt-5", branch: "main" },
      {
        ...summary("a2", "/tmp/project-a"),
        model: "opus",
        branch: "fix-gutter",
      },
    ];
    expect(filterSessionsByQuery(rows, "opus").map((row) => row.id)).toEqual(["a2"]);
    expect(filterSessionsByQuery(rows, "gutter").map((row) => row.id)).toEqual(["a2"]);
  });
});

describe("replaceProjectHistory", () => {
  it("swaps one project's rows and keeps the others cached", () => {
    const current = [summary("a1", "/tmp/project-a", 3), summary("b1", "/tmp/project-b", 2)];
    const next = replaceProjectHistory(current, "/tmp/project-a", [
      summary("a2", "/tmp/project-a", 5),
    ]);
    expect(next.map((row) => row.id).sort()).toEqual(["a2", "b1"]);
  });

  it("clears a project that came back empty without touching the rest", () => {
    const current = [summary("a1", "/tmp/project-a", 3), summary("b1", "/tmp/project-b", 2)];
    const next = replaceProjectHistory(current, "/tmp/project-a", []);
    expect(next.map((row) => row.id)).toEqual(["b1"]);
  });

  it("returns the same array when the project slice is unchanged and reuses equal rows on partial updates", () => {
    const a1 = {
      ...summary("a1", "/tmp/project-a", 5),
      providerHistory: { providers: ["codex" as const], activeHarness: "codex" as const },
    };
    const a2 = summary("a2", "/tmp/project-a", 3);
    const b1 = summary("b1", "/tmp/project-b", 2);
    const current = [a1, a2, b1];

    const unchanged = replaceProjectHistory(current, "/tmp/project-a", [
      { ...a1, providerHistory: { providers: ["codex"], activeHarness: "codex" } },
      { ...a2 },
    ]);
    expect(unchanged).toBe(current);

    const updated = replaceProjectHistory(current, "/tmp/project-a", [
      { ...a1, providerHistory: { providers: ["codex"], activeHarness: "codex" } },
      { ...a2, title: "Updated title" },
    ]);
    expect(updated).not.toBe(current);
    expect(updated.find((row) => row.id === "a1")).toBe(a1);
    expect(updated.find((row) => row.id === "a2")?.title).toBe("Updated title");
    expect(updated.find((row) => row.id === "b1")).toBe(b1);

    const nestedChanged = replaceProjectHistory(current, "/tmp/project-a", [
      { ...a1, providerHistory: { providers: ["claude"], activeHarness: "claude" } },
      { ...a2 },
    ]);
    expect(nestedChanged).not.toBe(current);
    expect(nestedChanged.find((row) => row.id === "a1")?.providerHistory?.activeHarness).toBe(
      "claude",
    );
  });
});

describe("mergeProjectHistorySummary", () => {
  it("merges into its own project and leaves other projects cached", () => {
    const current = [summary("a1", "/tmp/project-a", 1), summary("b1", "/tmp/project-b", 2)];
    const next = mergeProjectHistorySummary(current, summary("a1", "/tmp/project-a", 9));
    expect(next.map((row) => row.id).sort()).toEqual(["a1", "b1"]);
    expect(next.find((row) => row.id === "a1")?.updatedAt).toBe(9);
  });

  it("does not leave a duplicate behind when a session changes project", () => {
    const current = [summary("a1", "/tmp/project-a", 1), summary("b1", "/tmp/project-b", 2)];
    const next = mergeProjectHistorySummary(current, summary("a1", "/tmp/project-b", 9));
    expect(next.map((row) => row.id).sort()).toEqual(["a1", "b1"]);
    expect(next.find((row) => row.id === "a1")?.cwd).toBe("/tmp/project-b");
  });
});

describe("pinned sessions", () => {
  it("keeps pinned sessions above newer unpinned ones", () => {
    const current = [
      summary("new", "/tmp/project-a", 20),
      { ...summary("pin", "/tmp/project-a", 5), pinned: true },
    ];
    const next = mergeHistorySummary(current, summary("new", "/tmp/project-a", 30));
    expect(next.map((row) => row.id)).toEqual(["pin", "new"]);
  });

  it("preserves automation origin when an incoming summary omits it", () => {
    const current = [{ ...summary("auto", "/tmp/project-a", 5), automationId: "automation-1" }];
    const next = mergeHistorySummary(current, summary("auto", "/tmp/project-a", 9));
    expect(next[0]?.automationId).toBe("automation-1");
  });

  it("preserves pin when an incoming summary omits it", () => {
    const current = [{ ...summary("pin", "/tmp/project-a", 5), pinned: true }];
    const next = mergeHistorySummary(current, summary("pin", "/tmp/project-a", 9));
    expect(next[0]).toMatchObject({ id: "pin", pinned: true, updatedAt: 9 });
  });

  it("returns an unpinned session to recency order", () => {
    const current = [
      { ...summary("pin", "/tmp/project-a", 5), pinned: true },
      summary("new", "/tmp/project-a", 20),
    ];
    const next = mergeHistorySummary(current, {
      ...summary("pin", "/tmp/project-a", 5),
      pinned: false,
    });
    expect(next.map((row) => row.id)).toEqual(["new", "pin"]);
    expect(next.find((row) => row.id === "pin")?.pinned).toBe(false);
  });

  it("sorts pinned history to the top even without a live inject", () => {
    const history = [
      summary("new", "/tmp/project-a", 20),
      { ...summary("pin", "/tmp/project-a", 5), pinned: true },
    ];
    const rows = historyWithLiveSessions(history, [], "/tmp/project-a");
    expect(rows.map((row) => row.id)).toEqual(["pin", "new"]);
  });

  it("updates each stored row after an unsaved session is merged in ahead of it", () => {
    const cwd = "/tmp/index-project";
    const stored = (id: string) => ({
      ...summary(id, cwd),
      providerHistory: { providers: ["claude" as const], activeHarness: "claude" as const },
    });
    const second: Session = {
      ...newSession("codex", cwd),
      id: "second",
      busy: true,
      blocks: [
        {
          id: "u1",
          role: "user",
          text: "Hi",
          turnModel: { harness: "codex", id: "gpt", name: "GPT" },
        },
      ],
    };
    const unsaved: Session = { ...newSession("claude", cwd), id: "unsaved", busy: true };
    const rows = historyWithLiveSessions(
      [stored("first"), stored("second")],
      [unsaved, second],
      cwd,
    );
    expect(rows.find((row) => row.id === "first")?.providerHistory?.activeHarness).toBe("claude");
    expect(rows.find((row) => row.id === "second")?.providerHistory).toEqual({
      providers: ["codex"],
      activeHarness: "codex",
      activeModel: "GPT",
    });
    expect(rows.find((row) => row.id === "unsaved")).toBeDefined();
  });
});
