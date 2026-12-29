import { errorText } from "../../../shared/lib/errors";
import { t } from "../../../shared/i18n";
import { stopStreaming } from "../../../integrations/harness/core/apply";
import { forgetHarnessSession } from "../../../integrations/harness/core/registry";
import { cancelHandoff, isPreparingHandoff, sessionChildHarnesses } from "./handoff";
import { flushSessionCheckpoint } from "./checkpoint";
import { releaseSessionQuestionDrafts } from "./questionDrafts";
import { isFilesystemTab, type WorkspaceTab } from "../../workspace/model/layout";
import { orchestrator } from "../../orchestration/model/orchestration";
import { newSession, type HarnessId, type RuntimeMode, type Session } from "./session";
import { deleteSession, setSessionArchived } from "../data/sessionStore";
import {
  removeSessionFromWorkspace,
  type SessionWorkspaceRemoval,
} from "./sessionWorkspaceLifecycle";
import type { WorkspaceTabCloseScope } from "../../workspace/model/workspaceTabGroups";
import type { SessionDeletionStage } from "./sessionDeletionStatus";

type Workspace = {
  tabs: WorkspaceTab[];
  sessions: Session[];
  activeTabId: string;
  dirtyFiles: ReadonlySet<string>;
};

type ReplacementSeed = {
  harness?: HarnessId;
  cwd: string;
  model?: string;
  runtimeMode?: RuntimeMode;
  modelSettings?: Record<string, string>;
};

type WorkspaceChange =
  | { type: "stopped"; session: Session }
  | { type: "orchestrationReleased"; leadId: string }
  | {
      type: "removed";
      mode: SessionRemovalMode;
      removal: SessionWorkspaceRemoval;
      session?: Session;
    };

type SessionRemovalMode = "archive" | "delete";

export type SessionRemovalWarning = {
  kind: "provider-cleanup";
  detail: string;
};

type SessionRemovalOptions = {
  mode: SessionRemovalMode;
  scope?: WorkspaceTabCloseScope;
  /** When given, the tab that takes over also has to share the closing
   * tab's worktree. */
  worktreeOf?: (tab: WorkspaceTab) => string | null;
  replacement: ReplacementSeed;
  /** Checkout the blank replacement of a removed session starts in, when it
   * should not fall back to the project folder. */
  worktreeFor?: (removed: Session) => { worktreeCwd: string; branch?: string } | undefined;
  workspace: {
    snapshot(): Workspace;
    apply(change: WorkspaceChange): void;
  };
  /** A plain yes approves closing tabs only. Stopping work needs the exact reviewed run. */
  confirm(tabs: WorkspaceTab[], mode: SessionRemovalMode): Promise<boolean | { stopRunId: string }>;
  stop(sessionId: string, review: { stopRunId?: string }): Promise<unknown>;
  onProgress?: (stage: SessionDeletionStage) => void;
  /** Cleanup trouble that did not stop the removal (e.g. a provider process that may still run). */
  onWarning?: (warning: SessionRemovalWarning) => void;
};

/**
 * Own the two-phase session-removal transaction. Callers supply state and I/O
 * adapters once; the returned interface exposes only the domain operation.
 */
export function createSessionRemover(options: SessionRemovalOptions): {
  remove(sessionId: string): Promise<boolean>;
} {
  const scope = options.scope ?? "project";
  const createReplacement = (latest: Session | undefined): Session => {
    const seed = latest ?? options.replacement;
    return {
      ...newSession(
        seed.harness ?? "cursor",
        seed.cwd,
        seed.model,
        seed.runtimeMode,
        seed.modelSettings,
      ),
      ...(latest ? options.worktreeFor?.(latest) : undefined),
    };
  };

  return {
    remove: (sessionId) => removeSession(sessionId, scope, createReplacement, options),
  };
}

/** Closing one chat never authorizes stopping the other members of a run. */
export function hasRunningOrchestration(sessionId: string): boolean {
  const run = orchestrator.forSession(sessionId);
  return Boolean(
    run?.status === "active" ||
    run?.status === "paused" ||
    run?.tasks.some((task) => task.status === "running" || task.status === "cancelling"),
  );
}

/** Run the same lifecycle for archive and delete, reading state after each wait. */
async function removeSession(
  sessionId: string,
  scope: WorkspaceTabCloseScope,
  createReplacement: (seed: Session | undefined) => Session,
  options: SessionRemovalOptions,
): Promise<boolean> {
  const initial = options.workspace.snapshot();
  const plan = removeSessionFromWorkspace({
    ...initial,
    sessionId,
    scope,
    worktreeOf: options.worktreeOf,
    createReplacement,
  });
  const confirmation = await options.confirm(plan.closedTabs, options.mode);
  if (!confirmation) return false;

  options.onProgress?.("stopping");
  if (hasRunningOrchestration(sessionId)) throw new Error(t("Wait for the current run to finish."));
  await options.stop(sessionId, confirmation === true ? {} : confirmation);
  const latest = options.workspace.snapshot().sessions.find((session) => session.id === sessionId);
  let stopped = latest;
  // An accepted Host Stop may still be pending. The Host's snapshot owns the tab's busy state.
  const hostStop = confirmation !== true;
  if (latest && !hostStop) {
    stopped = latest.busy ? stopStreaming(latest) : latest;
    if (isPreparingHandoff(stopped)) {
      stopped = cancelHandoff(stopped);
    }
    if (stopped.queuedMessages?.length) {
      stopped = { ...stopped, queueStatus: "paused" };
    }
    // Cancellation invalidates normal turn completion. Keep a usable stopped
    // session even when the following storage operation fails.
    options.workspace.apply({ type: "stopped", session: stopped });
  }
  const harnesses: HarnessId[] = stopped
    ? sessionChildHarnesses(stopped)
    : [options.replacement.harness ?? "cursor"];
  const releaseProviders = async () => {
    options.onProgress?.("provider");
    const released = await Promise.allSettled(
      harnesses.map((harness) => forgetHarnessSession(harness, sessionId)),
    );
    for (const result of released) {
      // Still delete: a lingering child must not make the conversation undeletable.
      if (result.status === "rejected") warn(options, "provider-cleanup", result.reason);
    }
  };
  // Release desktop owners before deleting, but leave a Host-owned turn alone until the
  // authoritative delete succeeds. Both paths finish cleanup before worktree removal.
  if (options.mode === "delete" && !hostStop) await releaseProviders();

  if (stopped) {
    options.onProgress?.("checkpoint");
    await flushSessionCheckpoint(sessionId);
  }
  if (options.mode === "delete") {
    options.onProgress?.("deleting");
    await orchestrator.deleteSession(sessionId, () => deleteSession(sessionId));
    if (hostStop) await releaseProviders();
    options.workspace.apply({
      type: "orchestrationReleased",
      leadId: sessionId,
    });
    releaseSessionQuestionDrafts(sessionId);
  } else {
    await setSessionArchived(sessionId, true);
  }

  const current = options.workspace.snapshot();
  const removedSession = current.sessions.find((session) => session.id === sessionId);
  const confirmed = new Map(plan.closedTabs.map((tab) => [tab.id, tab]));
  const removal = removeSessionFromWorkspace({
    ...current,
    sessionId,
    scope,
    worktreeOf: options.worktreeOf,
    createReplacement,
    canCloseTab: (tab) => {
      const before = confirmed.get(tab.id);
      // File/terminal panes opened or rearranged during a dialog or save were
      // never confirmed. Remove the conversation but keep those surfaces open.
      if (
        !before ||
        before.editorPanes !== tab.editorPanes ||
        before.terminalPanes !== tab.terminalPanes
      )
        return false;
      return !tab.editorPanes.some((pane) =>
        pane.files.some(
          (file) =>
            isFilesystemTab(file) &&
            current.dirtyFiles.has(file.id) &&
            !initial.dirtyFiles.has(file.id),
        ),
      );
    },
  });
  // No await between the final read and commit: unrelated streaming updates,
  // tabs, and focus changes must survive this operation.
  if (options.mode === "archive") {
    for (const harness of harnesses) {
      void forgetHarnessSession(harness, sessionId).catch((error) => {
        console.warn("App operation failed", error);
      });
    }
  }
  options.workspace.apply({
    type: "removed",
    mode: options.mode,
    removal,
    session: removedSession,
  });
  return true;
}

function warn(
  options: SessionRemovalOptions,
  kind: SessionRemovalWarning["kind"],
  error: unknown,
): void {
  console.warn("A provider process could not be confirmed stopped", error);
  options.onWarning?.({ kind, detail: errorText(error) });
}
