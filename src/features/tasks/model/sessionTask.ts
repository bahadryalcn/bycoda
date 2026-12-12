import { errorText } from "../../../shared/lib/errors";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { WORK_REQUEST_USED } from "../../../shared/model/host-contracts/work-draft";
import { classifyCommandFailure } from "../../connections/public/connections";
import type { Session } from "../../sessions";
import type { Attachment } from "../../sessions/public/attachments";
import { withTaskLock, type TaskAttempt } from "./sessionTaskLock";
import {
  cleanReceipts,
  forgetAttempt,
  readFinished,
  readReceipt,
  readRequestState,
  receiptKey,
  requestHash,
  type RequestState,
  saveFinished,
  undoAttempt,
  saveReceipt,
  shareReceipt,
  watchChatDeletion,
} from "./sessionTaskReceipts";
import { newTaskDraft, taskMachines, type TaskDraft } from "./taskClient";
import { composeWork, WorkTargetChangedError } from "./workComposeClient";
import { newComposerDraft } from "./workComposerDraft";

const TITLE_LENGTH = 80;
/** How long a finished attempt waits for its unsent message to be removed. */
const CLEAR_LIMIT_MS = 10_000;

/** The first non-empty line of the request, as the task's title. */
export function taskTitleFromRequest(request: string): string {
  const first = request.split(/\r?\n/).find((line) => line.trim()) ?? "";
  return truncateGraphemes(first.trim(), TITLE_LENGTH);
}

type TaskSession = Pick<
  Session,
  "id" | "cwd" | "harness" | "model" | "modelSettings" | "runtimeMode" | "providerAccountId"
>;

/** The owner's own `/task` words become the task as typed, on the session's agent and settings. */
export function sessionTaskDraft(session: TaskSession, request: string): TaskDraft {
  return {
    ...newTaskDraft(session.cwd, session.harness, session.model),
    ...(session.providerAccountId ? { providerAccountId: session.providerAccountId } : {}),
    modelSettings: session.modelSettings,
    runtimeMode: session.runtimeMode,
    title: taskTitleFromRequest(request),
    prompt: request,
    request,
    origin: { kind: "session", sessionId: session.id },
    maxRunMinutes: 0,
    review: true,
    autoMerge: false,
    continueUntilDone: false,
  };
}

type FoundTask = { title: string; machineId: string; taskId: string };

/** What the owner was shown. Pass it back as `createNew`: it counts only while nothing changed. */
export type TaskAnswer = RequestState;

export type SessionTaskResult =
  | ({ kind: "created" } & FoundTask)
  /** An earlier send or another window had made it. Nothing new was created. */
  | ({ kind: "existing"; answer: TaskAnswer } & FoundTask)
  /** The unsent message to try again is gone: another window sent or deleted it. */
  | { kind: "gone" }
  /**
   * Nothing was created. `deleted`: the earlier send made a task that is gone. `unknown`: that
   * send may have made one, and this can no longer be checked.
   */
  | { kind: "ask"; reason: "deleted" | "unknown"; answer: TaskAnswer };

type Options = {
  attachments?: readonly Attachment[];
  /** The chat's id before its first message, when it had another one. */
  earlierId?: string;
  /** The owner's answer to `ask` or `existing`. Only this replaces an id that may be in use. */
  createNew?: TaskAnswer;
  /** Whether the unsent message to try again is still there. Checked while nothing else runs. */
  stillUnsent?: () => Promise<boolean>;
  /**
   * Clears the unsent messages of this request once its task is known. The saved record goes only
   * after that: if a message stays, its "Try again" must still find the task. Returns nothing when
   * there is no message to clear.
   */
  clearUnsent?: () => Promise<void> | undefined;
};

/** The same request sent again while it is running gets the same result. */
const running = new Map<string, Promise<SessionTaskResult>>();

async function create(
  session: TaskSession,
  request: string,
  options: Options,
): Promise<SessionTaskResult> {
  cleanReceipts();
  const { earlierId } = options;
  const receipt = options.attachments?.length
    ? JSON.stringify([request, options.attachments.map((file) => file.id)])
    : request;
  const keys = [await receiptKey(session.id, receipt)];
  if (earlierId && earlierId !== session.id) keys.push(await receiptKey(earlierId, receipt));
  // Read before the wait: what another window finishes meanwhile answers this send too.
  const before = options.createNew ?? readRequestState(keys);
  // Not per chat, because a tab gets its chat's id during an attempt.
  return withTaskLock(`bycoda.session-task:${requestHash(keys[0])}`, (attempt) =>
    createLocked(session, request, options, keys, before, attempt),
  );
}

async function createLocked(
  session: TaskSession,
  request: string,
  { createNew, clearUnsent, stillUnsent, attachments }: Options,
  keys: readonly string[],
  before: RequestState,
  attempt: TaskAttempt,
): Promise<SessionTaskResult> {
  const title = taskTitleFromRequest(request);
  const ask = (reason: "deleted" | "unknown"): SessionTaskResult => ({
    kind: "ask",
    reason,
    answer: readRequestState(keys),
  });
  const current = readRequestState(keys);
  if (current.finished !== before.finished) {
    const finished = readFinished(keys);
    if (!finished) return ask("unknown");
    const { machineId, taskId } = finished;
    return { kind: "existing", title, machineId, taskId, answer: current };
  }
  if (stillUnsent && !(await stillUnsent())) return { kind: "gone" };

  const key = keys.find((entry) => readReceipt(entry)) ?? keys[0];
  let saved = readReceipt(key);
  const replaced = new Map<string, string>();
  // The chat can be discarded during the lookups below, and its tab must still find this record.
  if (saved && !attempt.over) shareReceipt(key, keys);
  // An answer about an older record says nothing about this one, so its id is used again.
  if (createNew && current.records === before.records) {
    saved = undefined;
    for (const entry of keys) {
      const raw = window.localStorage.getItem(entry);
      if (raw !== null) replaced.set(entry, raw);
    }
  }
  if (saved?.kind === "unknown") return ask("unknown");

  const draft = newComposerDraft(sessionTaskDraft(session, request), { when: "later" });
  if (attachments?.length) draft.attachments = [...attachments];
  const creation = saved
    ? // It may have landed, so `composeWork` looks for its task on the same target first.
      {
        id: saved.receipt.id,
        target: saved.receipt.target,
        attempted: true,
        via: "task" as const,
      }
    : { id: crypto.randomUUID() };
  draft.creation = creation;
  let target = saved?.receipt.target ?? "";
  let work: Awaited<ReturnType<typeof composeWork>>;
  try {
    work = await composeWork(await taskMachines(), draft, (sentTo, environmentId) => {
      if (attempt.over) throw new Error("This task attempt ended before it was sent.");
      // A retry keeps the time of the first send.
      if (saved) return;
      target = sentTo;
      try {
        // Under the tab too: discarding the chat removes the chat's own record.
        for (const entry of keys) saveReceipt(entry, { id: creation.id, target, environmentId });
      } catch (error) {
        // Nothing is sent, so a part of them must not look like a send.
        undoAttempt(keys, creation.id, replaced);
        throw error;
      }
    });
  } catch (error) {
    if (attempt.over) throw error;
    // Nothing was sent: whether the earlier target has the task can't be checked from here.
    if (saved && error instanceof WorkTargetChangedError) return ask("unknown");
    // The lookup did not find the task, and the Host says the id was used. Nothing was written.
    const text = errorText(error);
    if (saved && text.includes(WORK_REQUEST_USED.gone)) return ask("deleted");
    if (saved && text.includes(WORK_REQUEST_USED.different)) return ask("unknown");
    // A retry's failure says nothing about the send before it.
    if (!saved && neverSent(error)) undoAttempt(keys, creation.id, replaced);
    throw error;
  }
  const [machineId, environmentId] = JSON.parse(target) as [string, string];
  const found = { machineId, taskId: work.id };
  try {
    // Too late: the owner was told to try again, and the message and record then find the task.
    if (attempt.over) throw new Error("This task attempt ended before its result arrived.");
    // The message goes first: while it is there, its "Try again" must still find the task.
    const cleared = clearUnsent?.();
    if (cleared) await withTimeout(cleared, CLEAR_LIMIT_MS, "Removing an unsent /task");
    if (!attempt.over) {
      saveFinished(keys, creation.id, { ...found, environmentId });
      forgetAttempt(key, creation.id, replaced);
    }
  } catch (error) {
    console.warn("The record of a created task is kept, so the same request finds it", error);
  }
  return work.recovered
    ? { kind: "existing", title, ...found, answer: readRequestState(keys) }
    : { kind: "created", title, ...found };
}

/**
 * Only a failure before the request left this computer is proof. Over HTTP, a Host's refusal looks
 * the same as a failure after the task was written.
 */
function neverSent(error: unknown): boolean {
  return (
    classifyCommandFailure(error) === "not-sent" && !/Host rejected request/i.test(errorText(error))
  );
}

/**
 * Creates a to-do task from `/task <request>` with the same `WorkDraft` the composer sends. Until
 * its result is known, the same request in the same chat uses the same id, also after a restart.
 * After 24 hours, or when that send's task is gone, the owner decides.
 */
export function createSessionTask(
  session: TaskSession,
  request: string,
  options: Options = {},
): Promise<SessionTaskResult> {
  const key = JSON.stringify([session.id, request, options.attachments?.map((file) => file.id)]);
  const current = running.get(key);
  if (current) return current;
  const chats = [session.id, ...(options.earlierId ? [options.earlierId] : [])];
  const ended = chats.map(watchChatDeletion);
  const attempt = create(session, request, options).finally(() => {
    running.delete(key);
    for (const end of ended) end();
  });
  running.set(key, attempt);
  return attempt;
}
