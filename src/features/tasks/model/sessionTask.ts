import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import type { Session } from "../../sessions";
import { newTaskDraft, taskMachines, type TaskDraft } from "./taskClient";
import { composeWork, type ComposedWork } from "./workComposeClient";
import { newComposerDraft, type WorkComposerDraft } from "./workComposerDraft";

const TITLE_LENGTH = 80;

/** The first non-empty line of the request, as the task's title. */
export function taskTitleFromRequest(request: string): string {
  const first = request.split(/\r?\n/).find((line) => line.trim()) ?? "";
  return truncateGraphemes(first.trim(), TITLE_LENGTH);
}

/** The owner's own `/task` words become the task as typed, on the session's agent and settings. */
export function sessionTaskDraft(
  session: Pick<
    Session,
    "id" | "cwd" | "harness" | "model" | "modelSettings" | "runtimeMode" | "providerAccountId"
  >,
  request: string,
): TaskDraft {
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

type SessionWork = ComposedWork & { title: string };

/** One draft per session and request: a repeated or retried send reuses its creation receipt. */
const attempts = new Map<string, { draft?: WorkComposerDraft; saving?: Promise<SessionWork> }>();
const RECEIPT_PREFIX = "bycoda.session-task.creation.v1:";

/** The draft of an attempt with no known result from before a restart, or a new one. */
function attemptDraft(
  storageKey: string,
  session: Parameters<typeof sessionTaskDraft>[0],
  request: string,
): WorkComposerDraft {
  const stored = window.localStorage.getItem(storageKey);
  if (stored) {
    const draft = JSON.parse(stored) as WorkComposerDraft;
    if (!draft.creation?.id) throw new Error("Invalid task creation receipt.");
    // It may have been sent, so `composeWork` looks for its task before it sends again.
    return { ...draft, creation: { ...draft.creation, attempted: true, via: "task" } };
  }
  const draft = newComposerDraft(sessionTaskDraft(session, request), { when: "later" });
  draft.creation = { id: crypto.randomUUID() };
  // Nothing is sent unless its receipt is saved: after a restart, only that finds the task.
  window.localStorage.setItem(storageKey, JSON.stringify(draft));
  return draft;
}

/** Creates a to-do task from `/task <request>` with the same `WorkDraft` the composer sends; the
 * same request sent again yields the same task until its result is known, also after a restart. */
export function createSessionTask(
  session: Parameters<typeof sessionTaskDraft>[0],
  request: string,
): Promise<SessionWork> {
  const key = JSON.stringify([session.id, request]);
  const storageKey = `${RECEIPT_PREFIX}${key}`;
  const attempt = attempts.get(key) ?? {};
  attempts.set(key, attempt);
  const save = async (): Promise<SessionWork> => {
    const draft = (attempt.draft ??= attemptDraft(storageKey, session, request));
    const work = await composeWork(await taskMachines(), draft);
    attempts.delete(key);
    try {
      window.localStorage.removeItem(storageKey);
    } catch (error) {
      console.warn("Could not remove a finished task's creation receipt:", error);
    }
    return { ...work, title: draft.title };
  };
  attempt.saving ??= save().catch((error: unknown) => {
    // The draft and its creation receipt stay, so a retry reconciles instead of duplicating.
    attempt.saving = undefined;
    throw error;
  });
  return attempt.saving;
}
