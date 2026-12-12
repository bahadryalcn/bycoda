import { describe, expect, it, vi } from "vitest";
import { AppRequestUnknownError } from "../control/appRequest";
import {
  createVoiceWorkspaceActions,
  type VoiceSessionDeleteDeps,
} from "./useVoiceWorkspaceActions";
import type {
  VoiceWorkspaceActionsDeps,
  VoiceWorkspaceSession,
} from "../../../features/voice/model/voiceWorkspaceActions";
import { voiceProjectNames } from "../../../features/voice/model/voiceProjectNames";
import { projectNameTaken } from "../../../features/voice/model/voiceProjectConflict";

const entry = (
  id: string,
  cwd = "/project",
  extra: Partial<VoiceWorkspaceSession> = {},
): VoiceWorkspaceSession => ({ id, cwd, title: id, harness: "codex", model: "model", ...extra });
function setup(overrides: Partial<VoiceWorkspaceActionsDeps & VoiceSessionDeleteDeps> = {}) {
  const deps: VoiceWorkspaceActionsDeps & VoiceSessionDeleteDeps = {
    getProjects: () => [{ path: "/project" }, { path: "/other" }],
    getSessions: () => [entry("first"), entry("second", "/other")],
    getActiveSessionId: () => "first",
    getProjectPath: () => "/project",
    ...overrides,
  };
  return { deps, ...createVoiceWorkspaceActions(() => deps) };
}
const args = { sessionId: "first", projectPath: "/project", requestId: "request-1" };

describe("voice workspace owner actions", () => {
  it("creates a new project once per request and reports it as completed when listed", async () => {
    const listed = [{ path: "/project" }];
    const onCreateProject = vi.fn(async () => {
      listed.push({ path: "/work/snake-game" });
      return "/work/snake-game";
    });
    const { execute } = setup({ getProjects: () => listed, onCreateProject });
    const request = { name: "Snake Game", requestId: "create-1" };
    expect(await execute("workspace.projects.create", request, "room-1")).toMatchObject({
      status: "completed",
      projectPath: "/work/snake-game",
    });
    expect(onCreateProject).toHaveBeenCalledWith({
      name: "Snake Game",
      workspaceRequestId: "room-1",
    });
    // A repeated request returns the original receipt instead of creating a second folder.
    await execute("workspace.projects.create", request, "room-1");
    expect(onCreateProject).toHaveBeenCalledTimes(1);
    expect(await execute("workspace.projects.create", { ...request, name: "Other" })).toMatchObject(
      { status: "rejected" },
    );
    expect(
      await execute("workspace.projects.create", { name: "x", requestId: "create-2" }),
    ).toMatchObject({ status: "completed" });
  });
  it("returns a taken project name as choices and lets the corrected retry reuse the ID", async () => {
    const onCreateProject = vi.fn(async ({ name }: { name: string }) => {
      if (name === "mini golf")
        throw projectNameTaken(name, "/work/mini-golf", ["/project", "/work/mini-golf"]);
      return "/work/mini-golf-2";
    });
    const { execute } = setup({ onCreateProject });
    expect(
      await execute("workspace.projects.create", { name: "mini golf", requestId: "golf-1" }),
    ).toMatchObject({
      status: "rejected",
      reason: "name-taken",
      existingProjectPath: "/work/mini-golf",
      options: ["continue-existing-project", "create-with-another-name"],
    });
    expect(
      await execute("workspace.projects.create", { name: "mini golf 2", requestId: "golf-1" }),
    ).toMatchObject({ status: "accepted", projectPath: "/work/mini-golf-2" });
  });
  it("gives every rejection a recovery hint", async () => {
    const { execute } = setup();
    expect(await execute("workspace.projects.select", { projectPath: "/missing" })).toMatchObject({
      status: "rejected",
      next: expect.stringContaining("ask only if a necessary choice remains"),
    });
  });
  it("lists a visible project's run actions without running anything", async () => {
    const listProjectActions = vi.fn(async () => ({
      actions: [
        { name: "dev", command: "pnpm run dev", devServer: true, source: "saved" as const },
      ],
    }));
    const { execute } = setup({ listProjectActions });
    expect(
      await execute("workspace.projects.actions.list", { projectPath: "/project" }),
    ).toMatchObject({ status: "completed", projectPath: "/project", actions: [{ name: "dev" }] });
    // Hidden or locked projects are never read.
    expect(
      await execute("workspace.projects.actions.list", { projectPath: "/hidden" }),
    ).toMatchObject({ status: "rejected" });
    expect(listProjectActions).toHaveBeenCalledTimes(1);
  });
  it("reports project creation as unavailable without a window owner", async () => {
    const { execute } = setup();
    expect(
      await execute("workspace.projects.create", { name: "snake", requestId: "r" }),
    ).toMatchObject({ status: "rejected" });
  });
  it("passes the native pending owner identity through session open", async () => {
    const onOpen = vi.fn(async () => {});
    const { execute } = setup({ onOpen });
    await execute("workspace.sessions.open", args, "native-pending");
    expect(onOpen).toHaveBeenCalledWith("first", "native-pending");
    await execute("workspace.sessions.open", args, "native-pending");
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
  it("resolves the display/folder aliases but creates only at the exact listed cwd, preserving ambiguity and access", async () => {
    const path = "G:/Projects/work/upstream",
      onCreate = vi.fn(async () => "exact-session");
    const { deps, execute } = setup({
      getProjects: () => voiceProjectNames([{ path, name: "bycoda" }]),
      onCreate,
    });
    const resolved = await execute("workspace.projects.resolve", { query: "bycoda" });
    expect(resolved).toMatchObject({
      ambiguous: false,
      projects: [{ path, name: "bycoda", folderName: "upstream" }],
    });
    expect(
      await execute("workspace.sessions.create", { projectPath: "bycoda", requestId: "bad-alias" }),
    ).toMatchObject({ status: "rejected" });
    expect(onCreate).not.toHaveBeenCalled();
    expect(
      await execute("workspace.sessions.create", {
        projectPath: path,
        requestId: "original-create",
      }),
    ).toMatchObject({ sessionId: "exact-session", projectPath: path, submitted: false });
    expect(onCreate).toHaveBeenCalledWith({
      projectPath: path,
      requestId: "original-create",
      prompt: "",
      submit: false,
    });
    deps.getProjects = () =>
      voiceProjectNames([
        { path, name: "bycoda" },
        { path: "remote://other/work/upstream", name: "bycoda" },
      ]);
    expect(await execute("workspace.projects.resolve", { query: "bycoda" })).toMatchObject({
      ambiguous: true,
      total: 2,
    });
    deps.getProjects = () => [];
    expect(await execute("workspace.projects.resolve", { query: "bycoda" })).toMatchObject({
      projects: [],
      total: 0,
    });
    expect(
      await execute("workspace.sessions.create", { projectPath: path, requestId: "after-lock" }),
    ).toMatchObject({ status: "rejected" });
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
  it("merges stored and loaded metadata without exposing hidden workers or another project's sessions", async () => {
    const { execute } = setup({
      listSessions: async () => [
        entry("first", "/project", { busy: false }),
        entry("stored"),
        entry("hidden", "/project", { inboxAsk: {} }),
        entry("foreign", "/other"),
      ],
      getSessions: () => [
        entry("first", "/project", { busy: true }),
        entry("worker", "/project", { orchestrationLeadId: "first" }),
      ],
    });
    const result = await execute("workspace.sessions.list", { projectPath: "/project", limit: 1 });
    expect(result).toMatchObject({
      status: "completed",
      total: 2,
      nextOffset: 1,
      coverage: "stored-and-loaded",
      sessions: [{ id: "first", busy: true }],
    });
    expect(result.sessions).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "hidden" })]),
    );
  });

  it("does not label a loaded-only list as complete stored history", async () => {
    const result = await setup().execute("workspace.sessions.list", { projectPath: "/project" });
    expect(result.coverage).toBe("loaded-only");
  });

  it("searches stored history with paging and returns exact lifecycle identity and archive/loading metadata", async () => {
    const onOpen = vi.fn();
    const { execute } = setup({
      listSessions: async () => [
        entry("history", "/project", { title: "DİRİM release", archived: true, updatedAt: 10 }),
        entry("history-two", "/project", {
          title: "Dirim old review",
          archived: true,
          updatedAt: 9,
        }),
        entry("foreign", "/other", { title: "Dirim private", archived: true }),
      ],
      getSessions: () => [entry("first", "/project", { busy: true, title: "Current work" })],
      onOpen,
    });
    expect(
      await execute("workspace.sessions.list", {
        projectPath: "/project",
        query: "dirim",
        state: "archived",
        limit: 1,
      }),
    ).toMatchObject({
      total: 2,
      nextOffset: 1,
      coverage: "stored-and-loaded",
      sessions: [
        {
          id: "history",
          projectPath: "/project",
          archived: true,
          loaded: false,
          active: false,
          updatedAt: 10,
        },
      ],
    });
    expect(
      await execute("workspace.sessions.list", {
        projectPath: "/project",
        query: "dirim",
        state: "archived",
        limit: 1,
        offset: 1,
      }),
    ).toMatchObject({
      nextOffset: null,
      sessions: [{ id: "history-two" }],
    });
    expect(
      await execute("workspace.sessions.list", { projectPath: "/project", state: "running" }),
    ).toMatchObject({
      total: 1,
      sessions: [{ id: "first", loaded: true, active: true, busy: true }],
    });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("rejects malformed history filters before reading or changing sessions", async () => {
    const listSessions = vi.fn(async () => []);
    const { execute } = setup({ listSessions });
    for (const filter of [
      { state: ["all"] },
      { state: "unknown" },
      { query: " " },
      { query: "x".repeat(201) },
    ])
      expect(
        await execute("workspace.sessions.list", { projectPath: "/project", ...filter }),
      ).toMatchObject({ status: "rejected" });
    expect(listSessions).not.toHaveBeenCalled();
  });

  it("refuses a target in a different project without invoking its callback", async () => {
    const onDelete = vi.fn();
    const { execute } = setup({ onDelete });
    expect(
      await execute("workspace.sessions.delete", { ...args, sessionId: "second" }),
    ).toMatchObject({ status: "rejected" });
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("rechecks access after loading a stored session before any effect", async () => {
    const onStop = vi.fn();
    const { deps, execute } = setup({ getSessions: () => [], onStop });
    deps.resolveSession = async () => {
      deps.getProjects = () => [];
      return entry("first");
    };
    expect(await execute("workspace.sessions.stop", args)).toMatchObject({
      status: "rejected",
      error: expect.stringContaining("locked"),
    });
    expect(onStop).not.toHaveBeenCalled();
  });

  it("does not retarget a delayed action when the active session changes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const { deps, execute } = setup({ getSessions: () => [], onSubmit });
    deps.resolveSession = async () => {
      deps.getActiveSessionId = () => "second";
      return entry("first");
    };
    expect(
      await execute("workspace.sessions.submit", { ...args, text: "my exact request" }),
    ).toMatchObject({
      status: "accepted",
      sessionId: "first",
      verification: expect.stringContaining("can still be refused"),
    });
    expect(onSubmit).toHaveBeenCalledWith("first", "my exact request", args.requestId);
  });

  it("retries only an uncertain request, under its own id, and a refused retry stays uncertain", async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new AppRequestUnknownError());
    const { execute } = setup({ onSubmit });
    const send = (requestId: string, text = "continue") =>
      execute("workspace.sessions.submit", { ...args, requestId, text });
    expect(await send("r1")).toMatchObject({ status: "uncertain" });
    onSubmit.mockRejectedValueOnce(new Error("Session is busy"));
    expect(await send("r1")).toMatchObject({ status: "uncertain" });
    expect(await send("r1", "other")).toMatchObject({ status: "rejected" });
    onSubmit.mockResolvedValue(true);
    expect(await send("r1")).toMatchObject({ status: "accepted" });
    expect(await send("r1")).toMatchObject({ status: "accepted" });
    expect(await send("r2")).toMatchObject({ status: "accepted" });
    expect(onSubmit.mock.calls.map(([, , requestId]) => requestId)).toEqual([
      "r1",
      "r1",
      "r1",
      "r2",
    ]);
  });

  it("reports work that may have been sent as uncertain, and a refusal with its reason", async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new AppRequestUnknownError());
    const { execute } = setup({ onSubmit });
    expect(await execute("workspace.sessions.submit", { ...args, text: "one" })).toMatchObject({
      status: "uncertain",
      error: expect.stringContaining("outcome is unknown"),
    });
    onSubmit.mockRejectedValueOnce(new Error("Session is busy"));
    expect(
      await execute("workspace.sessions.submit", { ...args, requestId: "again", text: "one" }),
    ).toMatchObject({ status: "rejected", error: "Session is busy" });
  });

  it("coalesces identical in-flight retries and rejects request ID reuse with another payload", async () => {
    let finish!: (value: boolean) => void;
    const onSubmit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const { execute } = setup({ onSubmit });
    const first = execute("workspace.sessions.submit", { ...args, text: "one" });
    const duplicate = execute("workspace.sessions.submit", { text: "one", ...args });
    await Promise.resolve();
    await Promise.resolve();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(await execute("workspace.sessions.submit", { ...args, text: "two" })).toMatchObject({
      status: "rejected",
      error: expect.stringContaining("different input"),
    });
    finish(true);
    expect(await first).toEqual(await duplicate);
  });

  it("reports a fire-and-forget close as accepted, never completed", async () => {
    const onClose = vi.fn();
    expect(await setup({ onClose }).execute("workspace.sessions.close", args)).toMatchObject({
      status: "accepted",
    });
    expect(onClose).toHaveBeenCalledWith("first");
  });

  it("honors existing owner deletion cancellation", async () => {
    const onDelete = vi.fn().mockResolvedValue(false);
    expect(await setup({ onDelete }).execute("workspace.sessions.delete", args)).toMatchObject({
      status: "cancelled",
    });
    expect(onDelete).toHaveBeenCalledWith("first");
  });

  it("deletes without the owner flow only under Full access", async () => {
    const onDelete = vi.fn().mockResolvedValue(true);
    const onDeleteNow = vi.fn().mockResolvedValue(true);
    const fullAccessSpy = vi.fn(async (_projectPath?: string) => true);
    const full = await setup({ onDelete, onDeleteNow, fullAccess: fullAccessSpy }).execute(
      "workspace.sessions.delete",
      args,
    );
    expect(full).toMatchObject({ status: "completed", confirmation: "not_required_full_access" });
    expect(fullAccessSpy).toHaveBeenCalledWith("/project");
    expect(onDeleteNow).toHaveBeenCalledWith("first");
    expect(onDelete).not.toHaveBeenCalled();
    for (const fullAccess of [async () => false, async () => Promise.reject(new Error("x"))]) {
      onDeleteNow.mockClear();
      await setup({ onDelete, onDeleteNow, fullAccess }).execute("workspace.sessions.delete", {
        ...args,
        requestId: `request-${onDelete.mock.calls.length}`,
      });
      expect(onDeleteNow).not.toHaveBeenCalled();
    }
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it("evicts settled receipts instead of refusing every action after 500 requests", async () => {
    const onStop = vi.fn(async () => undefined);
    const { execute } = setup({ onStop });
    for (let index = 0; index < 600; index++) {
      const result = await execute("workspace.sessions.stop", {
        ...args,
        requestId: `request-${index}`,
      });
      expect(result).toMatchObject({ status: "accepted" });
    }
    expect(onStop).toHaveBeenCalledTimes(600);
  });

  it("refuses unavailable callbacks and sessions unready for submission", async () => {
    expect(await setup().execute("workspace.sessions.stop", args)).toMatchObject({
      status: "rejected",
      error: expect.stringContaining("not available"),
    });
    const onSubmit = vi.fn();
    expect(
      await setup({
        onSubmit,
        getSessions: () => [entry("first", "/project", { historyLoading: true })],
      }).execute("workspace.sessions.submit", { ...args, text: "work" }),
    ).toMatchObject({ status: "rejected" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("creates a draft by default and preserves explicit work separately", async () => {
    const onCreate = vi.fn().mockResolvedValue("created");
    const { execute } = setup({ onCreate });
    expect(
      await execute("workspace.sessions.create", {
        projectPath: "/project",
        requestId: "new",
        prompt: "unsent text",
      }),
    ).toMatchObject({ status: "accepted", sessionId: "created", submitted: false });
    expect(onCreate).toHaveBeenCalledWith({
      projectPath: "/project",
      requestId: "new",
      prompt: "unsent text",
      submit: false,
    });
  });

  it("asks the Host to follow a submitted session once, never a draft, and survives a follow failure", async () => {
    const onCreate = vi.fn().mockResolvedValue("created");
    const onFollowCreated = vi.fn().mockResolvedValue(undefined);
    const { execute } = setup({ onCreate, onFollowCreated });
    await execute("workspace.sessions.create", {
      projectPath: "/project",
      requestId: "draft",
      prompt: "unsent text",
    });
    expect(onFollowCreated).not.toHaveBeenCalled();
    expect(
      await execute("workspace.sessions.create", {
        projectPath: "/project",
        requestId: "work",
        prompt: "Build it",
        submit: true,
      }),
    ).toMatchObject({ status: "accepted", sessionId: "created", submitted: true });
    expect(onFollowCreated).toHaveBeenCalledExactlyOnceWith({
      sessionId: "created",
      projectPath: "/project",
      prompt: "Build it",
    });
    onFollowCreated.mockRejectedValueOnce(new Error("host offline"));
    expect(
      await execute("workspace.sessions.create", {
        projectPath: "/project",
        requestId: "work-2",
        prompt: "More",
        submit: true,
      }),
    ).toMatchObject({ status: "accepted", submitted: true });
  });

  it("rejects malformed actions before calling owner callbacks", async () => {
    const onArchive = vi.fn();
    const { execute } = setup({ onArchive });
    expect(
      await execute("workspace.sessions.archive", { ...args, archived: true, confirmed: true }),
    ).toMatchObject({ status: "rejected" });
    expect(await execute("workspace.sessions.archive", { ...args, archived: "yes" })).toMatchObject(
      { status: "rejected" },
    );
    expect(
      await execute("workspace.sessions.archive", { sessionId: "first", archived: true }),
    ).toMatchObject({ status: "rejected" });
    expect(onArchive).not.toHaveBeenCalled();
  });
});
