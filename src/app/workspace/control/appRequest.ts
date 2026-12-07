import {
  agentTextMark,
  agentTextUnsupported,
  takesAgentText,
} from "../../../features/connections/model/agentText";
import { loadRemoteCapabilities } from "../../../features/connections/model/connections";
import {
  confirmFirstRequest,
  handedOverRequest,
  handOverFirstRequest,
  type HandedOverRequest,
} from "../../../features/connections/model/firstRequest";
import type { HostSession } from "../../../features/connections/model/protocol";
import { classifyCommandFailure } from "../../../features/connections/model/remoteCommandRetry";
import {
  readDurableRemoteCommand,
  remoteIntentAuthority,
} from "../../../features/connections/model/remoteOutbox";
import { remoteSessionAdditionalDirs } from "../../../features/connections/model/remoteSessionDirs";
import {
  remoteSessionActions,
  waitForRemoteSessionActions,
} from "../../../features/connections/model/remoteSessionActions";
import {
  gateSendBudget,
  sendBudgetIdentity,
} from "../../../features/connections/model/sendBudgetGate";
import {
  hostSessionBinding,
  sessionRunsHere,
} from "../../../features/connections/model/sessionExecutionBinding";
import { remoteSessionProject } from "../../../features/connections/model/sessionMachineTarget";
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
import { HOST_ADDITIONAL_DIRS_CAPABILITY } from "../../../shared/model/host-contracts/session-additional-dirs";
import type { CommandReceipt } from "../../../shared/model/host-contracts/session-commands";
import {
  findStartedChat,
  readStartedChat,
  startedChatClient,
  type StartedChat,
} from "./startedChat";

/** The request may have been sent. Nothing may send it again as a new request. */
export class AppRequestUnknownError extends Error {
  constructor(options?: ErrorOptions) {
    super("Submission outcome is unknown; inspect the original request.", options);
    this.name = "AppRequestUnknownError";
  }
}

/**
 * The request was definitively refused with no side effect (before dispatch, or after the Host
 * explicitly rejected it and confirmed no record was saved).
 */
export class AppRequestRefusedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AppRequestRefusedError";
  }
}

export type AppRequestAdmitPhase = "preflight" | "dispatch";

/** The Host's record of a request. `block` is missing once the message left the conversation. */
export type AppRequestRecord = { receipt: CommandReceipt; block?: Block };

/** Where this computer's Host will keep an unstarted chat, which already has its id. */
function unstartedChat(session: Session): StartedChat | undefined {
  const binding = hostSessionBinding(session);
  if (!binding || binding.created) return undefined;
  const { machineId, environmentId, sessionId, projectId } = binding;
  return {
    machineId,
    environmentId,
    sessionId,
    projectId,
    outboxKey: session.cwd,
    connected: false,
  };
}

/** The Host's current copy of a started chat. A chat without a pane has no other transcript. */
export async function readStartedSession(
  session: Session,
  connected = false,
): Promise<HostSession | undefined> {
  const binding = await findStartedChat(session, connected);
  return binding ? readStartedChat(binding) : undefined;
}

/** Whether the chat's Host has it. Throws when that cannot be found out. */
export async function isStartedChat(session: Session, connected = false): Promise<boolean> {
  return !!(await findStartedChat(session, connected));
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
  binding: StartedChat,
  commandId: string,
): Promise<AppRequestRecord | undefined> {
  const receipt = await startedChatClient(binding).commandStatus(commandId);
  if (!receipt) return undefined;
  if (receipt.commandId !== commandId || receipt.sessionId !== binding.sessionId)
    throw new AppRequestUnknownError();
  const { session } = await readStartedChat(binding);
  return { receipt, block: session.blocks.find((block) => block.id === commandId) };
}

/** What the Host recorded for a request; undefined only when it has no record. */
export async function readAppRequest(
  session: Session,
  requestId: string,
  connected = false,
): Promise<AppRequestRecord | undefined> {
  const binding = await findStartedChat(session, connected);
  return binding && readRecord(binding, await appRequestCommandId(binding.sessionId, requestId));
}

export type AppRequestInput = {
  session: Session;
  requestId: string;
  text: string;
  draft?: boolean;
  /** An AI wrote the text. The caller sets it from where the request came from. */
  agentText?: true;
  /** CI repair instructions that the model reads instead of the text. */
  ciContext?: string;
  /** The app sends it without the owner. A Host that does not know this gets it without the mark. */
  automatic?: true;
  /**
   * Also reaches a chat on a connected computer. Only for the owner's own messages. Their project
   * is checked by its Host id, because a folder has another path on another computer.
   */
  connected?: boolean;
  /** Says whether the Host's own copy of the chat may still take this request. */
  allows: (session: Session) => boolean;
  /** Checked after every wait, and last of all directly before the message leaves. Throws to refuse. */
  admit: (phase?: AppRequestAdmitPhase) => Promise<void>;
  /**
   * Opens or wakes the tab of an unstarted chat of this computer, because only its pane can start
   * it. Without this, an unstarted chat is refused.
   */
  open?: (sessionId: string) => Promise<boolean>;
};

type AppRequestResult = { alreadyRecorded: boolean; draft: boolean };

function recordedResult(
  { block }: AppRequestRecord,
  { text, draft }: Pick<AppRequestInput, "text" | "draft">,
  alreadyRecorded: boolean,
): AppRequestResult {
  // Without the message its text cannot be compared, so nothing says it is the same request.
  if (!block) throw new AppRequestUnknownError();
  if (block.role !== "user" || block.text !== text)
    throw new Error("Request ID belongs to a different submission.");
  if (block.draft && !draft) throw new Error("Request ID belongs to an unsent draft.");
  return { alreadyRecorded, draft: !!block.draft };
}

const CHECK_MS = 500;
/** A pane that just opened still loads its models and the Host's capabilities. */
const READY_CHECKS = 10;
const RECEIPT_CHECKS = 60;
const nextCheck = () => new Promise<void>((resolve) => setTimeout(resolve, CHECK_MS));

/** Waits for the Host's record of a request that a pane or the outbox has. */
async function firstRequestResult(
  input: AppRequestInput,
  binding: StartedChat,
  commandId: string,
  alreadyRecorded: boolean,
  request?: HandedOverRequest,
): Promise<AppRequestResult> {
  for (let check = 0; check < RECEIPT_CHECKS; check += 1) {
    if (check) await nextCheck();
    // Read before the record: once the pane's attempt has ended, it can add no record.
    const refusal = request?.finished ? request.refusal : undefined;
    const record = await readRecord(binding, commandId).catch(() => undefined);
    if (record) {
      confirmFirstRequest(commandId);
      return recordedResult(record, input, alreadyRecorded);
    }
    if (refusal !== undefined)
      throw new AppRequestRefusedError(`Session could not accept the submission: ${refusal}`);
  }
  throw new AppRequestUnknownError();
}

/**
 * Starts a chat with the request. Its pane creates the chat, with the request's fixed id as the id
 * of the first message. An attempt that a pane or the outbox already has is only waited for.
 */
async function sendFirstRequest(
  input: AppRequestInput,
  binding: StartedChat,
  open: NonNullable<AppRequestInput["open"]>,
): Promise<AppRequestResult> {
  const { session, text, draft = false, allows, admit } = input;
  const commandId = await appRequestCommandId(binding.sessionId, input.requestId);
  const requireSame = (firstText: string | undefined, firstDraft: boolean) => {
    if (firstText !== text || firstDraft !== draft)
      throw new Error("Request ID belongs to a different submission.");
  };
  const current = () => sessionsRef.current.find((entry) => entry.id === session.id) ?? session;
  const requireAllowed = () => {
    if (!allows(current())) throw new Error("Session is unavailable in this project.");
  };
  const unknown = (cause: unknown): never => {
    // An earlier attempt may be saved or recorded there, so this is not a refusal.
    throw new AppRequestUnknownError({ cause });
  };

  for (let check = 0; check < READY_CHECKS; check += 1) {
    if (check) await nextCheck();
    // The outbox is read first: a create leaves it only after the Host has the chat.
    const { command: pending } = await readDurableRemoteCommand(
      binding.outboxKey,
      binding.environmentId,
      null,
      session.id,
    ).catch(unknown);
    const started = await findStartedChat(session).catch(unknown);
    const marks =
      !input.agentText ||
      takesAgentText(await loadRemoteCapabilities(binding.environmentId).catch(() => undefined));
    await admit("preflight");
    // Nothing below waits before the handover, except opening the chat, which starts over.
    const earlier = handedOverRequest(commandId);
    if (earlier) {
      requireSame(earlier.text, earlier.draft);
      return firstRequestResult(input, binding, commandId, true, earlier);
    }
    if (started) return sendAppRequest(input);
    if (pending) {
      const first = pending.type === "create" ? pending.firstTurn : undefined;
      if (first?.commandId !== commandId)
        throw new Error("Session is busy with an earlier message.");
      requireSame(first.text, first.type === "draft");
      return firstRequestResult(input, binding, commandId, true);
    }
    requireAllowed();
    if (current().busy || sessionDraftBlock(current()))
      throw new Error("Session is busy or has an unsent draft.");
    if (!marks) throw new Error(agentTextUnsupported());
    const actions = remoteSessionActions(session.id);
    if (!actions) {
      if (!(await open(session.id)) || !(await waitForRemoteSessionActions(session.id)))
        throw new Error("This chat could not be opened. Nothing was sent.");
      continue;
    }
    if (!actions.submitRequest) break;
    const request = handOverFirstRequest(
      {
        commandId,
        text,
        draft,
        ...agentTextMark(input),
        admit: async () => {
          await admit("dispatch");
          requireAllowed();
        },
      },
      actions.submitRequest,
    );
    if (request) return firstRequestResult(input, binding, commandId, false, request);
  }
  throw new Error("This chat cannot take its first message now. Nothing was sent.");
}

/**
 * Sends a message, or saves a draft, for a Room or an agent. In a started chat it goes straight to
 * the Host, because a closed or sleeping chat has no pane. With `open`, the pane of an unstarted
 * chat starts it. The answer is the Host's own record: a request it already recorded is never sent
 * again. `AppRequestUnknownError` means the request may have been sent; any other error means this
 * call sent nothing.
 */
export async function sendAppRequest(input: AppRequestInput): Promise<AppRequestResult> {
  const { session, requestId, text, draft = false, ciContext, allows, admit } = input;
  // The Host runs these instead of recording a message.
  if (isClearSessionCommand(text) || /^\s*\/compact\s*$/i.test(text))
    throw new Error("Chat commands cannot be sent this way.");
  const binding = await findStartedChat(session, input.connected);
  await admit("preflight");
  if (!binding) {
    const unstarted =
      !ciContext && sessionRunsHere(session) && !remoteSessionProject(session)
        ? unstartedChat(session)
        : undefined;
    if (!input.open || !unstarted)
      throw new Error("This chat has not started. Send its first message in the app.");
    return sendFirstRequest(input, unstarted, input.open);
  }
  const commandId = await appRequestCommandId(binding.sessionId, requestId);

  const recorded = await readRecord(binding, commandId).catch((cause: unknown) => {
    // An earlier attempt may have reached the Host, so this is not a refusal.
    throw cause instanceof AppRequestUnknownError ? cause : new AppRequestUnknownError({ cause });
  });
  await admit("preflight");
  if (recorded) return recordedResult(recorded, input, true);

  const readFree = async () => {
    const host = await readStartedChat(binding);
    await admit("preflight");
    if (
      host.session.id !== binding.sessionId ||
      (input.connected && host.projectId !== binding.projectId) ||
      !allows(host.session)
    )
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
    binding.outboxKey,
    binding.environmentId,
    binding.sessionId,
    session.id,
  );
  if (pending) throw new Error("Session is busy with an earlier message.");
  const contextReplay = draft ? undefined : session.pendingContextReplay;
  // This computer's Host has the app's version. A connected one can be older and refuse new fields.
  const capabilities =
    binding.connected || input.agentText
      ? await loadRemoteCapabilities(binding.environmentId)
      : undefined;
  const supports = (capability: string) =>
    !binding.connected || !!capabilities?.includes(capability);
  if (
    (contextReplay && !supports("sessions.contextReplay.v1")) ||
    (ciContext && !supports("sessions.ciContext.v1"))
  )
    throw new Error("Update the Host to preserve this conversation's context before sending.");
  if (input.agentText && !takesAgentText(capabilities)) throw new Error(agentTextUnsupported());
  const base = {
    ...remoteIntentAuthority(host),
    commandId,
    sessionId: binding.sessionId,
    text,
    attachments: [],
    ...agentTextMark(input),
    // The owner's own messages use this path too. Only a Room's or an agent's have the text mark.
    ...(input.agentText ? { appRequest: true as const } : {}),
  };
  await admit("dispatch");
  try {
    const receipt = await startedChatClient(binding).dispatchCommand(
      draft
        ? { type: "draft", ...base }
        : {
            type: "send",
            ...base,
            intent: "default",
            resumeAtReset: loadResumeAtReset(),
            ...(supports(HOST_ADDITIONAL_DIRS_CAPABILITY)
              ? { additionalDirs: remoteSessionAdditionalDirs(session.id, binding.outboxKey) }
              : {}),
            ...(contextReplay ? { contextReplay } : {}),
            ...(ciContext ? { ciContext } : {}),
            ...(input.automatic && supports("sessions.automaticSend.v1")
              ? { automatic: true as const }
              : {}),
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
    throw new AppRequestRefusedError(
      `Session could not accept the submission: ${errorText(cause)}`,
      {
        cause,
      },
    );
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
