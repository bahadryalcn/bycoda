import { errorText } from "../../../shared/lib/errors";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { WORK_REQUEST_USED } from "../../../shared/model/host-contracts/work-draft";
import type { Session } from "../../sessions";
import {
  cleanReceipts,
  readReceipt,
  receiptKey,
  removeReceipt,
  saveReceipt,
  watchChatDeletion,
} from "./sessionTaskReceipts";
import { newTaskDraft, taskMachines, type TaskDraft } from "./taskClient";
import { composeWork } from "./workComposeClient";
import { newComposerDraft } from "./workComposerDraft";

const TITLE_LENGTH = 80;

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

export type SessionTaskResult =
  | {
      /** `existing`: an earlier send with no known result had made it. Nothing new was created. */
      kind: "created" | "existing";
      title: string;
      machineId: string;
      taskId: string;
    }
  /**
   * Nothing was created. `deleted`: the earlier send made a task that is gone. `unknown`: that
   * send may have made one, and this can no longer be checked.
   */
  | { kind: "ask"; reason: "deleted" | "unknown" };

type Options = {
  /** The chat's id before its first message, when it had another one. */
  earlierId?: string;
  /** The owner's answer to `ask` or `existing`. Only this replaces an id that may be in use. */
  createNew?: boolean;
};

/** The same request sent again while it is running gets the same result. */
const running = new Map<string, Promise<SessionTaskResult>>();

async function create(
  session: TaskSession,
  request: string,
  { earlierId, createNew }: Options,
): Promise<SessionTaskResult> {
  cleanReceipts();
  let key = await receiptKey(session.id, request);
  let saved = readReceipt(key);
  if (!saved && earlierId && earlierId !== session.id) {
    const earlier = await receiptKey(earlierId, request);
    saved = readReceipt(earlier);
    if (saved) key = earlier;
  }
  if (createNew) saved = undefined;
  if (saved?.kind === "unknown") return { kind: "ask", reason: "unknown" };

  const draft = newComposerDraft(sessionTaskDraft(session, request), { when: "later" });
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
  try {
    const work = await composeWork(
      await taskMachines(),
      draft,
      // A retry keeps the time of the first send.
      saved
        ? undefined
        : (sentTo, environmentId) => {
            target = sentTo;
            saveReceipt(key, { id: creation.id, target, environmentId });
          },
    );
    removeReceipt(key);
    const [machineId] = JSON.parse(target) as [string];
    return {
      kind: work.recovered ? "existing" : "created",
      title: draft.title,
      machineId,
      taskId: work.id,
    };
  } catch (error) {
    // The lookup did not find the task, and the Host says the id was used. Nothing was written.
    const text = errorText(error);
    if (saved && text.includes(WORK_REQUEST_USED.gone)) return { kind: "ask", reason: "deleted" };
    if (saved && text.includes(WORK_REQUEST_USED.different))
      return { kind: "ask", reason: "unknown" };
    throw error;
  }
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
  const key = JSON.stringify([session.id, request]);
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
