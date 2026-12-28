import { bykitLaunchChanged } from "../../core/bykitLaunch";
import { missingAntigravityUsage } from "./antigravityUsage";
import {
  assertProviderOperation,
  observeProviderProcess,
  beginProviderOperation,
  finishProviderOperation,
  cancelQueuedOperation,
  ownsOperation,
  type HarnessOperationContext,
  captureByteTurnWriter,
  retireProviderEpoch,
} from "../turnWriter";

import { killChild } from "../../core/child";
import { markAgentStartup } from "../../core/agentStartup";
import { withSlowStartupNotice } from "../../core/providerStartupStatus";
import { t } from "../../../../shared/i18n/core";
import {
  preserveProviderFailure,
  createProviderRetirementLedger,
  settleProviderRetirements,
} from "../../core/providerRetirement";
import { findModel, nativeModelId } from "../../../../features/sessions/model/models";
import { additionalDirsFor } from "../../core/additionalDirs";
import { spawnChild, unwatchChild, watchChild } from "../../core/child";
import { pushExitStderrTail, redactExitStderrLine } from "../../core/exitDiagnostics";
import type { HarnessEvent, SendTurnInput } from "../../core/types";
import {
  antigravityLaunchModel,
  antigravityStreamArgs,
  antigravityStreamUserLine,
  beginStreamTurn,
  createStreamState,
  handleStreamLine,
  streamModeRefusal,
  type StreamState,
} from "./antigravityStreamProtocol";
import { antigravitySkillDir } from "./antigravitySkills";

/**
 * The stream-json transport: one `agy` process per Bycoda session, one NDJSON
 * line on stdin per turn, `result` ends the turn. Cancel kills the process; the
 * conversation id is kept so the next turn resumes it with `--conversation`.
 * See antigravityStreamProtocol.ts for what agy was observed to do.
 */

type Turn = {
  resolve: () => void;
  reject: (error: Error) => void;
  onAccepted?: () => void;
};

import { createChildProcessHandle, type ChildProcessHandle } from "../../core/child";

const retirements = createProviderRetirementLedger("antigravity.stream", killChild);

type Live = {
  operation?: object;
  predecessor?: Promise<void>;
  handle: ChildProcessHandle;
  sessionId: string;
  /** Logical child locator; physical ownership belongs to handle. */
  childKey: string;
  cwd: string;
  accountId: string;
  /** Everything fixed at spawn; a turn that wants different values recycles. */
  launchKey: string;
  state: StreamState;
  onEvent: (event: HarnessEvent) => void;
  turn?: Turn;
  initialized: boolean;
  /** Spawned with `--conversation`; a failed start then drops the binding. */
  resumed: boolean;
  retired: boolean;
  ready: { resolve: () => void; reject: (error: Error) => void };
  stderr: string[];
};

type Resume = { conversationId: string; cwd: string; accountId: string };

const READY_TIMEOUT_MS = 60_000;

const liveBySession = new Map<string, Live>();
const resumeBySession = new Map<string, Resume>();
// Cancel, stop and forget bump the epoch: a send already waiting at that moment
// is dropped, one that arrives later captures the new epoch and runs.
const epochBySession = new Map<string, number>();
const turnsBySession = new Map<string, Promise<void>>();
let childSeq = 0;

const epochOf = (sessionId: string) => epochBySession.get(sessionId) ?? 0;
const bumpEpoch = (sessionId: string) => epochBySession.set(sessionId, epochOf(sessionId) + 1);

export async function sendAntigravityStreamTurn(
  input: SendTurnInput,
  binary: { path: string },
): Promise<void> {
  assertProviderOperation(input.operationContext);

  input = { ...input };

  try {
    const refusal = streamModeRefusal(input.runtimeMode, input.intent);
    if (refusal) throw new Error(refusal);
    const line = antigravityStreamUserLine(input.text, input.attachments);
    if (!line) return;

    const epoch = epochOf(input.sessionId);
    const cancelled = () => epochOf(input.sessionId) !== epoch;
    const original = liveBySession.get(input.sessionId);
    if (original) observeProviderProcess(input, original.handle);
    // Turns serialize per session: a queued send must not run against a process
    // the previous turn is still using.
    const run = (turnsBySession.get(input.sessionId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => runTurn(input, binary.path, line, cancelled));
    turnsBySession.set(input.sessionId, run);
    try {
      await run;
    } finally {
      if (turnsBySession.get(input.sessionId) === run) {
        turnsBySession.delete(input.sessionId);
      }
    }
  } finally {
    finishProviderOperation(input.operationContext);
  }
}

async function runTurn(
  input: SendTurnInput,
  path: string,
  line: string,
  cancelled: () => boolean,
): Promise<void> {
  if (cancelled()) return;
  const live = await withSlowStartupNotice(input.onEvent, "Antigravity", () =>
    ensureLive(input, path, cancelled),
  );
  if (!live || cancelled()) return;
  await input.beforePrompt?.();
  if (cancelled()) return;
  // It can exit during that wait, when no turn is there to report it.
  if (live.retired) throw new Error(lastStderr(live) ?? "Antigravity exited unexpectedly.");
  observeProviderProcess(input, live.handle);
  beginProviderOperation(input.operationContext, live.handle);
  const writer = await captureByteTurnWriter(
    live.handle,
    input.nativeControlTurn,
    input.operationContext,
  )();
  live.onEvent = input.onEvent;
  beginStreamTurn(live.state);
  const startedAt = Date.now();
  await new Promise<void>((resolve, reject) => {
    live.turn = { resolve, reject, onAccepted: input.onAccepted };
    writer(line).catch((error: unknown) =>
      finishTurn(live, error instanceof Error ? error : new Error(String(error))),
    );
  });
  if (live.state.success && live.state.conversationId) {
    const local = await missingAntigravityUsage(
      {
        id: live.state.conversationId,
        accountId: live.accountId,
        startedAt,
        endedAt: Date.now(),
        prompts: 1,
      },
      () => live.state.metrics,
      () => live.retired || cancelled(),
    );
    if (local) input.onEvent({ type: "turn.metrics", ...local });
  }
}

/** The `--model` value for a one-shot text prompt given the bare native model ID. */
export function antigravityTextLaunchModel(
  nativeId: string,
  settings?: Readonly<Record<string, string>>,
): string {
  return antigravityLaunchModel(findModel(`antigravity:${nativeId}`), nativeId, settings);
}

function launchFor(input: SendTurnInput, skillDir: string | undefined) {
  const model = antigravityLaunchModel(
    findModel(input.model),
    nativeModelId(input.model),
    input.modelSettings,
  );
  return {
    model: model || undefined,
    addDirs: [...additionalDirsFor(input.sessionId), ...(skillDir ? [skillDir] : [])],
    runtimeMode: input.runtimeMode,
  };
}

async function ensureLive(
  input: SendTurnInput,
  path: string,
  cancelled: () => boolean,
): Promise<Live | undefined> {
  assertProviderOperation(input.operationContext);

  const sessionId = input.sessionId;
  const launch = launchFor(input, await antigravitySkillDir(input));
  // Keyed on the flags, not the mode: two modes that launch alike share one.
  const accountId = input.providerAccountId ?? "default";
  const launchKey = JSON.stringify([input.cwd, accountId, antigravityStreamArgs(launch)]);
  const existing = liveBySession.get(sessionId);
  if (existing?.launchKey === launchKey && !bykitLaunchChanged(existing.handle)) {
    observeProviderProcess(input, existing.handle);
    return existing;
  }
  if (cancelled()) return undefined;
  const originalCohort = retirements.cohort(sessionId);

  const originalResume = resumeBySession.get(sessionId);
  let resume = originalResume;
  if (resume && (resume.cwd !== input.cwd || resume.accountId !== accountId)) resume = undefined;
  const args = antigravityStreamArgs({
    ...launch,
    conversationId: resume?.conversationId,
  });
  const childKey = `${sessionId}#${childSeq++}`;
  const handle = retirements.admitPending(
    createChildProcessHandle(childKey, input.nativeControlTurn),
    input.sessionId,
  );
  observeProviderProcess(input, handle, "starting");
  if (originalResume && !resume && resumeBySession.get(sessionId) === originalResume)
    resumeBySession.delete(sessionId);
  let ready!: Live["ready"];
  const readiness = new Promise<void>((resolve, reject) => {
    ready = { resolve, reject };
  });
  // Nothing awaits this until the spawn returns; an early rejection must not
  // surface as an unhandled one.
  readiness.catch(() => undefined);
  const live: Live = {
    operation: input.operationContext?.operation,
    handle,
    sessionId,
    childKey,
    cwd: input.cwd,
    accountId,
    launchKey,
    state: createStreamState(),
    onEvent: input.onEvent,
    initialized: false,
    resumed: resume != null,
    retired: false,
    ready,
    stderr: [],
  };
  liveBySession.set(sessionId, live);
  const stopping = settleProviderRetirements([
    ...(existing ? [teardown(existing)] : []),
    originalCohort.retire(),
  ]);
  live.predecessor = stopping;
  watchChild(
    handle,
    (text) => onLine(live, text),
    (code) => onExit(live, code),
    (text) => {
      pushExitStderrTail(live.stderr, text);
      console.debug("[bycoda] antigravity stderr", redactExitStderrLine(text));
    },
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await stopping;
    if (cancelled() || live.retired) throw new Error("Antigravity stream startup cancelled");
    await spawnChild(
      handle,
      path,
      args,
      input.cwd,
      input.providerAccountId ? { provider: "antigravity", id: accountId } : undefined,
      "antigravity",
      undefined,
      undefined,
      undefined,
      input.nativeOutputSessionId,
    );
    await Promise.race([
      readiness,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Antigravity did not start in time.")),
          READY_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    const wasRetired = live.retired;
    const cleanup = teardown(live);
    if (wasRetired && cancelled()) {
      await cleanup;
      return undefined;
    }
    return preserveProviderFailure(error, cleanup);
  } finally {
    clearTimeout(timer);
  }
  if (cancelled() || live.retired) {
    await teardown(live);
    return undefined;
  }
  if (resume && live.state.conversationId !== resume.conversationId) {
    // agy only warns about an unknown id and quietly opens a new conversation.
    resumeBySession.delete(sessionId);
    input.onEvent({
      type: "status",
      text: t("Antigravity could not restore the previous conversation. Starting a new one."),
    });
  }
  if (live.state.conversationId) {
    input.onEvent({
      type: "session.providerBound",
      providerSessionId: live.state.conversationId,
    });
  }
  input.onEvent({ type: "session.started" });
  return live;
}

function onLine(live: Live, line: string): void {
  if (live.retired) return;
  const outcome = handleStreamLine(live.state, line);
  if (outcome.initialized) {
    live.initialized = true;
    markAgentStartup(live.sessionId, "initialized");
    live.ready.resolve();
  }
  if (outcome.userAccepted) {
    // Only now does the conversation certainly exist, so only now is it
    // something a later process can resume.
    const conversationId = live.state.conversationId;
    if (conversationId) {
      resumeBySession.set(live.sessionId, {
        conversationId,
        cwd: live.cwd,
        accountId: live.accountId,
      });
    }
    const accepted = live.turn?.onAccepted;
    if (live.turn) live.turn.onAccepted = undefined;
    accepted?.();
  }
  if (!live.turn) {
    // A result before init is a launch that agy refused (bad model, no login).
    if (outcome.result && !live.initialized) {
      live.ready.reject(new Error(startFailure(live, outcome.result.error)));
    }
    return;
  }
  for (const event of outcome.events) live.onEvent(event);
  if (!outcome.result) return;
  if (!outcome.result.ok) {
    live.onEvent({
      type: "session.error",
      message: outcome.result.error ?? t("Antigravity turn failed."),
    });
  }
  finishTurn(live);
}

function onExit(live: Live, code: number | null): void {
  unwatchChild(live.handle);
  if (liveBySession.get(live.sessionId) === live) {
    liveBySession.delete(live.sessionId);
  }
  const wasRetired = live.retired;
  live.retired = true;
  if (!live.initialized) {
    live.ready.reject(new Error(startFailure(live, `Antigravity exited (code ${code ?? "?"}).`)));
  }
  if (live.turn) {
    const tail = lastStderr(live);
    finishTurn(
      live,
      new Error(`Antigravity exited unexpectedly (code ${code ?? "?"}).${tail ? ` ${tail}` : ""}`),
    );
  }
  if (!wasRetired) live.onEvent({ type: "session.ended", code });
}

function lastStderr(live: Live): string | undefined {
  return live.stderr[live.stderr.length - 1];
}

/** Why the process never became ready, with the resume binding it cost. */
function startFailure(live: Live, reason?: string): string {
  const detail = reason ?? lastStderr(live) ?? "Antigravity failed to start.";
  if (!live.resumed) return detail;
  // The id may be gone from agy's store; keeping it would fail every retry.
  if (resumeBySession.get(live.sessionId)?.cwd === live.cwd) {
    resumeBySession.delete(live.sessionId);
  }
  return `${detail}\n\nThe previous Antigravity conversation could not be resumed; your next message starts a new one.`;
}

function finishTurn(live: Live, error?: Error): void {
  const turn = live.turn;
  if (!turn) return;
  live.turn = undefined;
  if (error) turn.reject(error);
  else turn.resolve();
}

/** Retire exactly this generation: no later output, no session.ended. */
async function teardown(live: Live): Promise<void> {
  if (liveBySession.get(live.sessionId) === live) {
    liveBySession.delete(live.sessionId);
  }
  live.retired = true;
  unwatchChild(live.handle);
  live.ready.reject(new Error("Antigravity session stopped."));
  // A cancelled turn settles quietly; the caller already knows.
  finishTurn(live);
  await settleProviderRetirements([
    retirements.retire([live.handle]),
    ...(live.predecessor ? [live.predecessor] : []),
  ]);
}

export async function cancelAntigravityStreamTurn(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  if (cancelQueuedOperation(context)) return;

  const original = liveBySession.get(sessionId);
  // A captured cancellation must not affect a newer operation.
  if (!ownsOperation(context, original?.handle, original?.operation)) return;
  bumpEpoch(sessionId);
  const live = liveBySession.get(sessionId);
  // An idle process stays warm. One mid-turn (or mid-start) cannot be asked to
  // stop, so it is killed and the next turn resumes the conversation.
  if (live && (live.turn || !live.initialized)) await teardown(live);
}

export async function stopAntigravityStreamSession(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  if (cancelQueuedOperation(context)) return;

  const original = liveBySession.get(sessionId);
  if (!ownsOperation(context, original?.handle, original?.operation)) return;
  bumpEpoch(sessionId);
  const live = liveBySession.get(sessionId);
  await settleProviderRetirements([
    ...(live ? [teardown(live)] : []),
    ...(context ? [] : [retirements.retireOwner(sessionId)]),
  ]);
}

export async function forgetAntigravityStreamSession(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  // Delete/switch must end the process: a context that no longer owns it falls
  // back to a by-session stop instead of returning with the process alive.
  resumeBySession.delete(sessionId);
  const queuedOnly = cancelQueuedOperation(context);
  const original = liveBySession.get(sessionId);
  const owned =
    !queuedOnly && (!original || ownsOperation(context, original.handle, original.operation));
  await stopAntigravityStreamSession(sessionId, owned ? context : undefined);
  retireProviderEpoch(epochBySession, turnsBySession, sessionId);
}

export function bindAntigravityStreamSession(
  threadId: string,
  conversationId: string,
  cwd: string,
  accountId = "default",
): void {
  const id = conversationId.trim();
  if (!threadId || !id || !cwd.trim()) return;
  resumeBySession.set(threadId, { conversationId: id, cwd, accountId });
}
