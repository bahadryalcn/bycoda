import {
  remoteRequest,
  sessionExecutionClientForMachine,
} from "../../../features/connections/model/connections";
import { refreshLocalHostSessions } from "../../../features/connections/model/localHost";
import type { HostSession } from "../../../features/connections/model/protocol";
import { classifyCommandFailure } from "../../../features/connections/model/remoteCommandRetry";
import {
  readDurableRemoteCommand,
  remoteIntentAuthority,
} from "../../../features/connections/model/remoteOutbox";
import { remoteSessionAdditionalDirs } from "../../../features/connections/model/remoteSessionDirs";
import {
  gateSendBudget,
  sendBudgetIdentity,
} from "../../../features/connections/model/sendBudgetGate";
import {
  hostSessionBinding,
  type HostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import { isClearSessionCommand } from "../../../features/sessions/model/newSessionCommand";
import {
  sessionDraftBlock,
  type Block,
  type Session,
} from "../../../features/sessions/model/session";
import { getSession } from "../../../features/sessions/data/sessionStore";
import { sessionsRef, setSessions } from "../../../features/sessions/model/sessionsStore";
import { loadResumeAtReset } from "../../../features/settings/model/settings";
import { blockingUsageBudgets } from "../../../features/usage/public/sendBudgetGate";
import { errorText } from "../../../shared/lib/errors";
import { appRequestCommandId } from "../../../shared/lib/id/appRequestId";
import type { CommandReceipt } from "../../../shared/model/host-contracts/session-commands";

/** The request may have been sent. Nothing may send it again as a new request. */
export class AppRequestUnknownError extends Error {
  constructor(options?: ErrorOptions) {
    super("Submission outcome is unknown; inspect the original request.", options);
    this.name = "AppRequestUnknownError";
  }
}

/** The Host's record of a request. `block` is missing once the message left the conversation. */
export type AppRequestRecord = { receipt: CommandReceipt; block?: Block };

async function startedBinding(session: Session): Promise<HostSessionBinding | undefined> {
  if (!hostSessionBinding(session)?.created) await refreshLocalHostSessions();
  const binding = hostSessionBinding(session);
  return binding?.created ? binding : undefined;
}

function readSession(binding: HostSessionBinding): Promise<HostSession> {
  return remoteRequest<HostSession>(
    binding.machineId,
    "sessions.get",
    { sessionId: binding.sessionId },
    true,
    false,
    binding.environmentId,
  );
}

const clientFor = (binding: HostSessionBinding) =>
  sessionExecutionClientForMachine(binding.machineId, binding.environmentId, true);

/** The Host's current copy of a started chat. A chat without a pane has no other transcript. */
export async function readStartedSession(session: Session): Promise<HostSession | undefined> {
  const binding = await startedBinding(session);
  return binding ? readSession(binding) : undefined;
}

/**
 * The Host's copy of a chat whose id is the request that starts it. A chat found here was already
 * started, so the request must not start or send it again. Throws when the Host cannot say.
 */
export async function readRequestedChat(id: string): Promise<Session | undefined> {
  const session = sessionsRef.current.find((entry) => entry.id === id) ?? (await getSession(id));
  return session ? (await readStartedSession(session))?.session : undefined;
}

async function readRecord(
  binding: HostSessionBinding,
  commandId: string,
): Promise<AppRequestRecord | undefined> {
  const receipt = await clientFor(binding).commandStatus(commandId);
  if (!receipt) return undefined;
  if (receipt.commandId !== commandId || receipt.sessionId !== binding.sessionId)
    throw new AppRequestUnknownError();
  const { session } = await readSession(binding);
  return { receipt, block: session.blocks.find((block) => block.id === commandId) };
}

/** What the Host recorded for a request; undefined only when it has no record. */
export async function readAppRequest(
  session: Session,
  requestId: string,
): Promise<AppRequestRecord | undefined> {
  const binding = await startedBinding(session);
  return binding && readRecord(binding, await appRequestCommandId(binding.sessionId, requestId));
}

export type AppRequestInput = {
  session: Session;
  requestId: string;
  text: string;
  draft?: boolean;
  /** Says whether the Host's own copy of the chat may still take this request. */
  allows: (session: Session) => boolean;
  /** Checked after every wait, and last of all directly before the message leaves. Throws to refuse. */
  admit: () => Promise<void>;
};

/**
 * Sends a message, or saves a draft, for a Room or an agent in a started chat. It goes straight to
 * the Host, because a closed or sleeping chat has no pane. The answer is the Host's own record: a
 * request it already recorded is never sent again. `AppRequestUnknownError` means the request may
 * have been sent; any other error means this call sent nothing.
 */
export async function sendAppRequest(
  input: AppRequestInput,
): Promise<{ alreadyRecorded: boolean; draft: boolean }> {
  const { session, requestId, text, draft = false, allows, admit } = input;
  // The Host runs these instead of recording a message.
  if (isClearSessionCommand(text) || /^\s*\/compact\s*$/i.test(text))
    throw new Error("Chat commands cannot be sent this way.");
  const binding = await startedBinding(session);
  await admit();
  if (!binding) throw new Error("This chat has not started. Send its first message in the app.");
  const commandId = await appRequestCommandId(binding.sessionId, requestId);

  const recorded = await readRecord(binding, commandId).catch((cause: unknown) => {
    // An earlier attempt may have reached the Host, so this is not a refusal.
    throw cause instanceof AppRequestUnknownError ? cause : new AppRequestUnknownError({ cause });
  });
  await admit();
  if (recorded) {
    // Without the message its text cannot be compared, so nothing says it is the same request.
    if (!recorded.block) throw new AppRequestUnknownError();
    if (recorded.block.role !== "user" || recorded.block.text !== text)
      throw new Error("Request ID belongs to a different submission.");
    if (recorded.block.draft && !draft) throw new Error("Request ID belongs to an unsent draft.");
    return { alreadyRecorded: true, draft: !!recorded.block.draft };
  }

  const readFree = async () => {
    const host = await readSession(binding);
    await admit();
    if (host.session.id !== binding.sessionId || !allows(host.session))
      throw new Error("Session is unavailable in this project.");
    if (host.status === "running" || sessionDraftBlock(host.session))
      throw new Error("Session is busy or has an unsent draft.");
    return host;
  };
  let host = await readFree();
  const matching = draft ? [] : blockingUsageBudgets(host.session);
  if (matching.length) {
    const target = host.session;
    const verdict = await gateSendBudget({
      target,
      matching,
      current: () => target,
      isCurrent: () => true,
    });
    if (verdict.kind === "blocked") throw new Error(verdict.reason);
    host = await readFree();
    if (sendBudgetIdentity(host.session) !== sendBudgetIdentity(target))
      throw new Error("Session changed while checking its usage budget.");
  }
  // A composer message that the Host has not confirmed yet goes first.
  const { command: pending } = await readDurableRemoteCommand(
    session.cwd,
    binding.environmentId,
    binding.sessionId,
    session.id,
  );
  if (pending) throw new Error("Session is busy with an earlier message.");
  const contextReplay = draft ? undefined : session.pendingContextReplay;
  const base = {
    ...remoteIntentAuthority(host),
    commandId,
    sessionId: binding.sessionId,
    text,
    attachments: [],
  };
  await admit();
  try {
    const receipt = await clientFor(binding).dispatchCommand(
      draft
        ? { type: "draft", ...base }
        : {
            type: "send",
            ...base,
            intent: "default",
            resumeAtReset: loadResumeAtReset(),
            additionalDirs: remoteSessionAdditionalDirs(session.id, session.cwd),
            ...(contextReplay ? { contextReplay } : {}),
          },
    );
    if (receipt?.commandId !== commandId || receipt.sessionId !== binding.sessionId)
      throw new AppRequestUnknownError();
  } catch (cause) {
    // Only the reply may be lost, or another window sent the same request first.
    const saved = await readRecord(binding, commandId).catch(() => {
      throw new AppRequestUnknownError({ cause });
    });
    if (saved?.block?.role === "user" && saved.block.text === text)
      return { alreadyRecorded: true, draft: !!saved.block.draft };
    if (
      saved ||
      cause instanceof AppRequestUnknownError ||
      classifyCommandFailure(cause) === "uncertain"
    )
      throw new AppRequestUnknownError({ cause });
    throw new Error(`Session could not accept the submission: ${errorText(cause)}`, { cause });
  }
  if (contextReplay)
    setSessions((sessions) =>
      sessions.map((entry) =>
        entry.id === session.id && entry.pendingContextReplay === contextReplay
          ? { ...entry, pendingContextReplay: undefined }
          : entry,
      ),
    );
  return { alreadyRecorded: false, draft };
}
