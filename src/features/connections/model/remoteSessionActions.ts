import type { Attachment, Block, PlanBuildTarget, Session } from "../../sessions";
import type { AgentTextOptions, SaveDraftAction } from "./agentText";
import type { BranchAttempt } from "./branchRequest";
import type { HostSession } from "./protocol";
import type { SubmitFirstRequest } from "./firstRequest";
import type { SessionContext, SessionContextRequest } from "./contextPreview";
import type { ApprovalDecision, UserQuestionReply } from "../../../integrations/harness";
import type {
  SubagentMessageOutcome,
  SubagentMessageRequest,
} from "../../sessions/public/subagentRelay";
import type { ProviderAccountProvider } from "../../providers/model/providerAccounts";

type RemoteActions = {
  buildPlan: (blockId: string, target?: PlanBuildTarget) => void;
  submit: (text: string, attachments: Attachment[], options?: AgentTextOptions) => boolean | void;
  saveDraft: SaveDraftAction;
  /** Starts an unstarted conversation with the message or draft of a Room or an agent. */
  submitRequest?: SubmitFirstRequest;
  removeDraft?: (draftBlockId: string) => boolean;
  selectAccount?: (provider: ProviderAccountProvider, accountId: string) => boolean;
  stop: () => void;
  /** The owner's message, change or rewind in this pane is not settled, so nothing goes before it. */
  ownerActing?: () => boolean;
  rewind: (blockId: string) => Promise<boolean>;
  compact: () => boolean;
  /** Context of one reply for a new conversation, made by the Host that owns this one. */
  sessionContext?: (request: SessionContextRequest) => Promise<SessionContext>;
  /** Prepares a new conversation up to one reply, made by the Host that owns this one. */
  branch?: (turn: readonly Block[]) => BranchAttempt;
  /** Sends the owner's message for a subagent through the Host that owns this conversation. */
  subagentMessage?: (message: SubagentMessageRequest) => Promise<SubagentMessageOutcome>;
  approve: (
    requestId: number,
    decision: ApprovalDecision,
    approvalOccurrenceId?: string,
    allowForSession?: true,
  ) => void;
  sessionApprovalGrantsSupported?: boolean;
  /** Observed Host capability, never an execution grant or provider ACK. */
  approvalOccurrenceSupported?: boolean;
  /** Current source owned by this registration; private observation, never authority. */
  approvalSource?: () => { session: Session; snapshot: HostSession } | undefined;
  answer: (requestId: number, reply: UserQuestionReply) => void;
};

type Registration = { actions: RemoteActions; observation: object };
const actions = new Map<string, Registration>();
const absent = Object.freeze({});
const listeners = new Map<string, Set<() => void>>();
function changed(shellId: string) {
  for (const listener of Array.from(listeners.get(shellId) ?? [])) {
    try {
      listener();
    } catch {
      /* A UI observer cannot change registration ownership. */
    }
  }
}
/** Reactive source observation only; this object is never an execution grant. */
export function remoteSessionActionsObservation(shellId: string): object {
  return currentModule() ? (actions.get(shellId)?.observation ?? absent) : absent;
}
export function subscribeRemoteSessionActions(shellId: string, listener: () => void) {
  const set = listeners.get(shellId) ?? new Set<() => void>();
  listeners.set(shellId, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(shellId);
  };
}
/** Waits for the conversation's pane, which sends its messages; false when it does not open. */
export function waitForRemoteSessionActions(shellId: string, timeoutMs = 10_000): Promise<boolean> {
  if (remoteSessionActions(shellId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (opened: boolean) => {
      clearTimeout(timeout);
      release();
      resolve(opened);
    };
    const release = subscribeRemoteSessionActions(shellId, () => {
      if (remoteSessionActions(shellId)) finish(true);
    });
    const timeout = setTimeout(() => finish(false), timeoutMs);
  });
}
export function publishRemoteSessionActionSource(shellId: string, expected: RemoteActions) {
  const registration = currentModule() ? actions.get(shellId) : undefined;
  if (!registration || registration.actions !== expected) return;
  registration.observation = Object.freeze({});
  changed(shellId);
}
// A capture from a replaced module must not validate an abandoned map. This is
// private local registration identity, never a serialized route or permission.
const keeperKey = Symbol.for("bycoda.remote-session-actions.owner.v1");
const keepers = globalThis as typeof globalThis & { [keeperKey]?: object };
const moduleOwner = {};
keepers[keeperKey] = moduleOwner;
const currentModule = () => keepers[keeperKey] === moduleOwner;

export type CapturedRemoteSessionActions = {
  readonly actions: RemoteActions;
  current(): boolean;
};

export function captureRemoteSessionActions(
  shellId: string,
): CapturedRemoteSessionActions | undefined {
  const registration = currentModule() ? actions.get(shellId) : undefined;
  if (!registration) return undefined;
  return Object.freeze({
    actions: registration.actions,
    current: () => currentModule() && actions.get(shellId) === registration,
  });
}

export function registerRemoteSessionActions(shellId: string, value: RemoteActions) {
  const registration = { actions: value, observation: Object.freeze({}) };
  if (currentModule()) {
    actions.set(shellId, registration);
    changed(shellId);
  }
  return () => {
    if (actions.get(shellId) === registration) {
      actions.delete(shellId);
      changed(shellId);
    }
  };
}

export function buildRemotePlan(shellId: string, blockId: string, target?: PlanBuildTarget) {
  remoteSessionActions(shellId)?.buildPlan(blockId, target);
}

export function remoteSessionActions(shellId: string): RemoteActions | undefined {
  return currentModule() ? actions.get(shellId)?.actions : undefined;
}
