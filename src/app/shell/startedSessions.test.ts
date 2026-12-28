// @vitest-environment jsdom
import { expect, it } from "vitest";
import type { HostSessionSummary } from "../../features/connections/model/protocol";
import { summaryFromSession } from "../../features/sessions/data/sessionHistory";
import { hostRowSummary } from "../../features/sessions/data/sessionStore";
import { withSessionDelegation } from "../../features/sessions/data/storedSessionFields";
import { loadLastModelSettings, saveLastModelSettings } from "../../features/sessions/model/models";
import { liveSessionInfos } from "../../features/sessions/model/recentSessions";
import { newSession, type Session } from "../../features/sessions/model/session";
import { sessionSummariesEqual } from "../model/sidebarEquality";
import { projectSessionCollection, remoteSessionSummary } from "./sidebarSessionCollections";

const hosted: HostSessionSummary = {
  id: "started",
  title: "Check the shop",
  projectId: "project",
  revision: 1,
  status: "idle",
  updatedAt: 2,
  harness: "codex",
  startedBy: "starter",
};

const open: Session = {
  ...newSession("codex", "/repo", "model", "supervised"),
  modelSettings: { startedBy: "starter" },
  blocks: [{ id: "u", role: "user", text: "Check the shop" }],
};

it("carries the starter into every sidebar row model", () => {
  expect(remoteSessionSummary(hosted, "/repo").startedBy).toBe("starter");
  expect(hostRowSummary({ summary: hosted, projectId: "project", cwd: "/repo" }).startedBy).toBe(
    "starter",
  );
  expect(summaryFromSession(open).startedBy).toBe("starter");
  expect(liveSessionInfos([open])[0]!.startedBy).toBe("starter");
  const stored = remoteSessionSummary({ ...hosted, startedBy: undefined }, "/repo");
  expect(withSessionDelegation(stored, open).startedBy).toBe("starter");
});

it("keeps a started session in the lists, unlike a background one", () => {
  expect(projectSessionCollection(true, [hosted], [], "/repo")).toHaveLength(1);
});

it("redraws a row whose starter changed", () => {
  const row = remoteSessionSummary(hosted, "/repo");
  expect(sessionSummariesEqual([row], [{ ...row }])).toBe(true);
  expect(sessionSummariesEqual([row], [{ ...row, startedBy: undefined }])).toBe(false);
});

it("never remembers the starter as a model preference for the next session", () => {
  saveLastModelSettings({ effort: "high", startedBy: "starter" });
  expect(loadLastModelSettings()).toEqual({ effort: "high" });
});

it("drops cross-device unsentDraft on both local and remote rows", () => {
  const withUnsentDraft: HostSessionSummary = { ...hosted, unsentDraft: true };
  expect(
    hostRowSummary({ summary: withUnsentDraft, projectId: "project", cwd: "/repo" }).unsentDraft,
  ).toBeUndefined();
  expect(remoteSessionSummary(withUnsentDraft, "remote://mac/repo").unsentDraft).toBeUndefined();
});

it("matches hostRowSummary for main-checkout worktreeCwd, real worktrees, and workedMs", () => {
  const mainCheckout: HostSessionSummary = {
    ...hosted,
    cwd: "G:\\Projects\\my_projects\\bycoda",
    workedMs: 42_000,
    updatedAt: 500,
  };
  const localMain = hostRowSummary({
    summary: mainCheckout,
    projectId: "project",
    cwd: "G:/Projects/my_projects/bycoda",
  });
  const remoteMain = remoteSessionSummary(
    mainCheckout,
    "remote://win/G:/Projects/my_projects/bycoda",
  );
  expect(localMain.worktreeCwd).toBeUndefined();
  expect(remoteMain.worktreeCwd).toBeUndefined();
  expect(remoteMain.workedMs).toBe(42_000);
  expect(remoteMain.lastActivityAt).toBe(500);

  const worktreeSession: HostSessionSummary = {
    ...hosted,
    cwd: "G:\\Projects\\worktrees\\feat-a",
    workedMs: 0,
  };
  const remoteWorktree = remoteSessionSummary(
    worktreeSession,
    "remote://win/G:/Projects/my_projects/bycoda",
  );
  expect(remoteWorktree.worktreeCwd).toBe("remote://win/G:/Projects/worktrees/feat-a");
  expect(remoteWorktree.workedMs).toBe(0);
});
