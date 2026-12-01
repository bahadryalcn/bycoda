import { errorText } from "../../../shared/lib/errors";

/**
 * The first message or draft that a Room or an agent asks for in an unstarted chat. Its pane starts
 * the chat, because only the pane holds the model and workspace choices.
 */
export type FirstRequest = {
  /** Also the first turn's id, so the Host takes it once. */
  commandId: string;
  text: string;
  draft: boolean;
  /** An AI wrote the text. */
  agentText?: true;
  /** The requester's own check. Throws to refuse. */
  admit: () => Promise<void>;
};

/**
 * The pane's side. Undefined means that it cannot take the request now and did nothing. The promise
 * ends when the pane's attempt ends. It does not say what the Host recorded.
 */
export type SubmitFirstRequest = (request: FirstRequest) => Promise<void> | undefined;

export type HandedOverRequest = FirstRequest & {
  /** The pane may have saved or sent it. */
  offered: boolean;
  finished: boolean;
  /** Why it was proven not sent. */
  refusal?: string;
};

/**
 * Requests that a pane has, or may have sent. The outbox takes over after a reload, but it has
 * nothing yet while the pane prepares the workspace or checks budgets.
 */
const requests = new Map<string, HandedOverRequest>();

export const handedOverRequest = (commandId: string) => requests.get(commandId);

/** Forgets a request once the Host's record of it has been read. */
export const confirmFirstRequest = (commandId: string) => requests.delete(commandId);

/** Gives a request to the pane. Undefined means that the pane did not take it. */
export function handOverFirstRequest(
  request: FirstRequest,
  submit: SubmitFirstRequest,
): HandedOverRequest | undefined {
  const entry: HandedOverRequest = { ...request, offered: false, finished: false };
  requests.set(request.commandId, entry);
  const finish = () => {
    entry.finished = true;
    if (!entry.offered) entry.refusal ??= "The chat stopped before it sent the message.";
    if (entry.refusal !== undefined) requests.delete(request.commandId);
  };
  let attempt: Promise<void> | undefined;
  try {
    attempt = submit(request);
  } catch {
    // Nothing is offered before the first awaited check.
  }
  if (!attempt) {
    requests.delete(request.commandId);
    return undefined;
  }
  void attempt.then(finish, finish);
  return entry;
}

/**
 * The pane calls this directly before it saves the create, and again directly before it dispatches
 * it. Throws when the requester lost its authority or the pane moved on. Other turns pass.
 */
export async function admitFirstRequest(
  commandId: string | undefined,
  isCurrent: () => boolean,
): Promise<void> {
  const entry = commandId === undefined ? undefined : requests.get(commandId);
  if (!entry) return;
  try {
    await entry.admit();
    if (!isCurrent()) throw new Error("The chat changed before it sent the message.");
  } catch (cause) {
    // After the save, another window may have sent it, so only an earlier failure is a refusal.
    if (!entry.offered) entry.refusal = errorText(cause);
    throw cause;
  }
  entry.offered = true;
}

/** Records that the Host definitely refused the request. */
export function refuseFirstRequest(commandId: string | undefined, reason: string): void {
  const entry = commandId === undefined ? undefined : requests.get(commandId);
  if (entry) entry.refusal = reason;
}

/**
 * The save of the request's create failed. It is a refusal only if `readPending` shows that the
 * outbox has nothing for this chat: neither this create nor another window's. A failed read
 * proves nothing, so the request stays unknown.
 */
export async function refuseUnsavedFirstRequest(
  commandId: string | undefined,
  reason: string,
  readPending: () => Promise<unknown>,
): Promise<void> {
  const entry = commandId === undefined ? undefined : requests.get(commandId);
  if (!entry) return;
  const saved = await readPending().catch(() => true);
  if (!saved) entry.refusal = reason;
}

/** The mark for the first message of a Room's or an agent's request. The owner's has none. */
export function firstRequestMark(commandId: string | undefined): { appRequest?: true } {
  const entry = commandId === undefined ? undefined : requests.get(commandId);
  return entry?.agentText ? { appRequest: true } : {};
}
