import {
  resolveSubagents,
  subagentTier,
  subagentCatalogModels,
  automaticSubagentEmptyReason,
} from "../../src/shared/model/automaticSubagents";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  HostModelCatalog,
  HostSession,
  RemoteProvider,
} from "../../src/features/connections/model/protocol";
import {
  localSessionLinkFields,
  type LocalSessionLocator,
} from "../../src/features/sessions/model/localSessionReference";
import type { Session, SessionMessageAuthor } from "../../src/features/sessions/model/session";
import { isSameProject, resolveCanonicalProjectId } from "../domains/projects/work-visibility";
import { isProjectlessScope } from "../sessions/projectless-scope";
import { isSessionNotFound } from "../sessions/session-authority";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import type { AgentModel } from "../../src/features/sessions/model/models";
import { CLAUDE_SUBAGENT_SETTINGS } from "../../src/features/sessions/model/claudeSubagents";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  AUTOMATIC_SUBAGENTS,
  DELEGATION_LIMITS,
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
  DELEGATION_PROVIDER_HISTORY_KEY,
  EFFORT_LEVELS,
  decodeAdvisor,
  decodeDelegationParent,
  decodeSubagents,
  nativeAdvisor,
  delegateRefKey,
  type DelegateModelRef,
  type DelegationKind,
  type DelegationParent,
} from "../../src/shared/model/host-contracts/delegation";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  cancelSessionRun,
  errorMessage,
  launchSessionRun,
  sessionRunState,
  type SessionRunEngine,
  type SessionRunState,
} from "../sessions/sessionRuns";
import { isStoppedConversation } from "../sessions/queue-ready";
import { isProfileProvider } from "../providers/provider-accounts";
import { currentModel } from "../../src/shared/model/currentTarget";
import { lastTurnReply } from "../sessions/turn-reply";
import type { HostEngine } from "../engine";
import type { HostStore } from "../store";
import { DelegationStore, type DelegationRecord } from "./store";
import { advisorBrief, subagentBrief, replyBrief } from "./prompts";
import { modelEffortSetting } from "../../src/features/sessions/model/models";
import { logWaitMaxTimeoutSeconds } from "../execution/runtime-log-wait";
import { childModelSettings } from "./child-settings";
import { chatOnlyAvailable } from "./child-native";
import { delegationBudgetScope, delegationWorkRoot } from "./work-root";
import { cancelSessionWorkOccurrence } from "../work/session-adapter";
import { refuseSingleSlotChild } from "./capacity";
import type { AgentRole } from "./tools";
import { mcpDelegation, type McpDelegation } from "../mcp/hub/approval-policy";
import {
  AgentCommunication,
  delegationErrorCause,
  delegationReplyCommandId,
} from "./communication";
import {
  agentMessageDelivery,
  inspectAgentSession,
  type WaitedCompletionNotice,
} from "./message-delivery";
import {
  QUOTA_WAIT_MS,
  limitedDelegates,
  usageLimitMessage,
  type DelegationQuota,
} from "./usage-limits";
import { KnownSignIns } from "./known-sign-ins";
import { timeAgentStartupWait } from "../../src/integrations/harness/core/agentStartup";

/** The Host catalog plus the providers the owner turned off, which are never offered or resolved. */
export type DelegationCatalog = HostModelCatalog & { disabledProviders?: readonly string[] };

export type DelegationDependencies = {
  engine: SessionRunEngine & Pick<HostEngine, "commandDelivery"> & { store: HostStore };
  /** Folder that holds Host feature state. */
  directory: string;
  featureSession: (
    sessionId: string,
  ) => Promise<Pick<HostSession, "projectId" | "session" | "runId">>;
  /**
   * Every known model list. Waits only for a provider in `waitFor` that has no list yet, so one
   * slow provider never delays an agent that runs on another.
   */
  models: (projectId: string, waitFor: readonly RemoteProvider[]) => Promise<DelegationCatalog>;
  providers: readonly RemoteProvider[];
  defaultAccounts?: () => Promise<Partial<Record<RemoteProvider, string>>>;
  /**
   * The account a saved helper means now: its own while the owner keeps it, else the one that
   * stands for it in this conversation and project. Undefined has no single answer, so the
   * helper is refused until the owner picks an account.
   */
  currentAccount?: (input: {
    provider: RemoteProvider;
    accountId?: string;
    projectId: string;
    chat: { harness: string; providerAccountId?: string };
  }) => Promise<string | undefined>;
  authStatus: (
    provider: RemoteProvider,
    accountId?: string,
  ) => Promise<"signedIn" | "signedOut" | "unknown">;
  /** Rejects an account this Host does not have, before a run is recorded or started on it. */
  assertAccount?: (provider: RemoteProvider, accountId: string) => Promise<unknown>;
  /** Provider quota samples. Without them no account counts as at its limit. */
  quota?: DelegationQuota;
  /** Length of one agents.wait second in milliseconds (deadline and re-read intervals). Tests shorten it. */
  waitSecondMs?: number;
  enqueueParent?: (
    sessionId: string,
    id: string,
    text: string,
    author?: SessionMessageAuthor,
  ) => Promise<void>;
  removeParentCompletions?: (
    sessionId: string,
    notices: readonly WaitedCompletionNotice[],
  ) => Promise<void>;
};

export type AgentQuotaCapabilities = {
  subagents: boolean;
  advisor: boolean;
  subagentsExhausted: boolean;
  advisorExhausted: boolean;
};

/** Returns false for agent tools whose configured targets are all at their usage limit. */
export function quotaAllowsAgentAction(
  action: string,
  caps: AgentQuotaCapabilities | undefined,
): boolean {
  if (!caps) return true;
  const anyExhausted = caps.subagentsExhausted || caps.advisorExhausted;
  if (action === "agents.delegate")
    return !caps.subagentsExhausted && (!anyExhausted || caps.subagents);
  if (action === "agents.consult") return !caps.advisorExhausted && (!anyExhausted || caps.advisor);
  if (action === "agents.options") return !anyExhausted || caps.subagents || caps.advisor;
  return true;
}

export type AgentsCaller = { sessionId: string; projectId: string };
type Locate = (sessionId: string) => Promise<LocalSessionLocator | undefined>;
type RunStatus = "queued" | "running" | "needsInput" | "succeeded" | "failed" | "cancelled";

/**
 * The child's parent link for its next turn: the round advances and the previous
 * round's outcome fields are cleared. An unreadable link is kept as it was.
 */
function nextRoundParent(link: string, round: number): string {
  const parent = decodeDelegationParent(link);
  if (!parent) return link;
  const next: DelegationParent = { ...parent, round };
  delete next.childRunId;
  delete next.status;
  delete next.error;
  delete next.finishedAt;
  return JSON.stringify(next);
}

const KIND_LABEL: Record<DelegationKind, string> = { subagent: "Subagent", advisor: "Advisor" };
/** A committed store change re-reads waiting children at most this often. */
const WAIT_CHANGE_RECHECK_MS = 1000;
/** Re-reads children this often even without a change signal (missed-wakeup safety net). */
const WAIT_SAFETY_RECHECK_MS = 5000;

/** First retry delay for a queued launch whose start threw; it doubles per attempt. */
const RESUME_RETRY_MS = 30_000;
/** Start attempts after which a queued launch that keeps failing is closed as failed. */
const RESUME_ATTEMPTS = 5;
/** Longest `agents.options` waits for the account state of a provider the owner did not name. */
const OTHER_PROVIDER_WAIT_MS = 1_000;
const noWait = () => 0;

/** Subagents one caller may run at once: fewer for a subagent's own (grandchildren). */
const subagentLimit = (depth: 0 | 1) =>
  depth === 1 ? DELEGATION_LIMITS.runningNestedSubagents : DELEGATION_LIMITS.runningSubagents;

/**
 * Trust boundary for `agents.*`. Models come from the caller's own settings and
 * the Host catalog; the store, not a model setting, decides recursion and limits.
 */
export class ConversationDelegation {
  readonly store: DelegationStore;
  readonly communication: AgentCommunication;
  /** One queue per parent: another conversation's provider can be slow or hang. */
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly signIns: KnownSignIns;
  private readonly continuations = new Map<string, Promise<void>>();
  /** Failed queued-launch starts since this Host started; a restart grants a fresh budget. */
  private readonly resumeFailures = new Map<string, { attempts: number; retryAt: number }>();

  constructor(private readonly deps: DelegationDependencies) {
    this.store = new DelegationStore(deps.directory);
    this.signIns = new KnownSignIns((provider, account) =>
      deps.authStatus(provider as RemoteProvider, account),
    );
    this.communication = new AgentCommunication({
      directory: deps.directory,
      records: this.store,
      removeParentCompletions: deps.removeParentCompletions,
      inspect: (id) => inspectAgentSession(deps, id),
      status: async (record) => {
        const current = await this.follow(record);
        return { record: current, status: (await this.statusOf(current)).status };
      },
      result: (record) => this.describe(record, async () => undefined),
      sessionVersion: (sessionId) => deps.engine.store.versions.session(sessionId, false),
      deliver: agentMessageDelivery(deps, async (message) => {
        const target = message.target!;
        let blockId: string | undefined;
        const result = await this.replyOne(
          { requestId: message.commandId, runId: target.runId, message: message.text },
          {
            sessionId: target.parentSessionId,
            projectId: (await deps.featureSession(target.parentSessionId)).projectId,
          },
          async () => undefined,
          message.text,
          undefined,
          (id) => (blockId = id),
        );
        if ("waiting" in result) return "waiting";
        return blockId ? { delivery: "started" as const, blockId } : "started";
      }),
    });
  }

  async call(
    action: string,
    args: Record<string, unknown>,
    caller: AgentsCaller,
    locate: Locate,
  ): Promise<unknown> {
    if (action === "agents.list") return this.communication.list(caller);
    if (action === "agents.send") return this.communication.send(args, caller);
    if (action === "agents.options") return await this.options(caller);
    if (action === "agents.delegate") return await this.start("subagent", args, caller, locate);
    if (action === "agents.consult") return await this.start("advisor", args, caller, locate);
    if (action === "agents.reply") return await this.reply(args, caller, locate);
    if (action === "agents.wait") return await this.wait(args, caller, locate);
    if (action === "agents.cancel") return await this.cancel(args, caller, locate);
    throw new Error("Unsupported agents tool.");
  }

  /**
   * Starts queued background children (`notifyOnCompletion`) once capacity clears. A start that
   * throws (for example, session creation failed) is retried only after a backoff, not on every
   * store change, and after RESUME_ATTEMPTS the row is closed as failed. Returns the delay until
   * the next due retry, if any.
   */
  async resumePending(now = monotonicNow()): Promise<number | undefined> {
    let next: number | undefined;
    for (const record of await this.store.list()) {
      if (
        !record.notifyOnCompletion ||
        !record.pending ||
        record.childSessionId ||
        record.communicationClosed ||
        record.finishedAt !== undefined
      )
        continue;
      // A stopped or interrupted parent starts nothing on its own; the owner's next turn does.
      const parent = await this.deps.engine.store
        .session(record.parentSessionId)
        .catch(() => undefined);
      if (parent && isStoppedConversation(parent.status, parent.session)) continue;
      const failure = this.resumeFailures.get(record.runId);
      if (failure && failure.retryAt > now) {
        next = Math.min(next ?? Infinity, failure.retryAt - now);
        continue;
      }
      try {
        await this.start(
          record.kind,
          record.pending.args,
          {
            sessionId: record.parentSessionId,
            projectId: (await this.deps.featureSession(record.parentSessionId)).projectId,
          },
          async () => undefined,
        );
        this.resumeFailures.delete(record.runId);
      } catch (error) {
        const failed = {
          status: "failed" as const,
          error: `The queued ${record.kind} could not start: ${errorMessage(error)}`,
        };
        if ((error as { closedQueued?: true } | undefined)?.closedQueued) {
          // The start already closed the row for good. Nobody was there to hear why, so the
          // row records it and the parent's completion notice reports it.
          console.warn(
            `Queued ${record.kind} was closed unstarted: ${delegationErrorCause(error)}`,
          );
          this.resumeFailures.delete(record.runId);
          await this.store.patch(record.runId, failed);
          continue;
        }
        const attempts = (failure?.attempts ?? 0) + 1;
        console.warn(
          `Queued ${record.kind} could not start (attempt ${attempts} of ${RESUME_ATTEMPTS}): ${delegationErrorCause(error)}`,
        );
        if (attempts < RESUME_ATTEMPTS) {
          const delay = RESUME_RETRY_MS * 2 ** (attempts - 1);
          this.resumeFailures.set(record.runId, { attempts, retryAt: now + delay });
          next = Math.min(next ?? Infinity, delay);
          continue;
        }
        this.resumeFailures.delete(record.runId);
        // Serialized and re-read: an agents.wait may have started the row meanwhile.
        await this.serial(record.parentSessionId, async () => {
          const current = await this.store.find(record.runId);
          if (current?.pending && !current.childSessionId && current.finishedAt === undefined)
            await this.cancelPending(current, failed);
        });
      }
    }
    return next;
  }

  /**
   * Whether a notice queued for this parent still has something to wait for: only its own
   * turn. A child that still runs does not hold a sibling's notice.
   */
  async noticeHeld(parentSessionId: string): Promise<boolean> {
    return (await inspectAgentSession(this.deps, parentSessionId)).status === "running";
  }

  /** Internal task recovery entry. A model-facing agents call cannot invoke this path. */
  async consultTaskRepair(
    taskId: string,
    args: Record<string, unknown>,
    caller: AgentsCaller,
    locate: Locate,
  ): Promise<unknown> {
    const row = await this.deps.engine.store.db
      .prepare("SELECT value FROM tasks WHERE id=?")
      .get(taskId);
    const task = row ? JSON.parse(String(row.value)) : undefined;
    if (
      !task ||
      !(await isSameProject(this.deps.engine.store, task.projectId, caller.projectId)) ||
      task.repairAdvisor?.sessionId !== caller.sessionId ||
      task.repairAdvisor?.requestId !== args.requestId ||
      !(task.status === "queued" || (task.status === "review" && task.conflictRecovery))
    )
      throw new Error("Task repair advisor identity is no longer current.");
    return this.start("advisor", args, caller, locate, true);
  }

  /**
   * Stops every running child of a parent that was stopped or deleted, background ones that
   * report back included, and closes their notices: a result of theirs never wakes the parent.
   */
  async cancelChildren(parentSessionId: string): Promise<void> {
    const stopped = (record: DelegationRecord) => record.parentSessionId === parentSessionId;
    for (const record of await this.store.list())
      if (stopped(record)) await this.store.patch(record.runId, { communicationClosed: true });
    const records = (await this.refresh((await this.store.list()).filter(stopped))).filter(
      (record) => record.finishedAt === undefined,
    );
    await Promise.all(
      records.map(async (record) => {
        if (!record.childSessionId) {
          await this.cancelPending(record);
          return;
        }
        await cancelSessionRun(this.deps.engine, {
          sessionId: record.childSessionId,
          runId: record.childRunId,
        }).catch((error) => console.warn("Subagent cancel failed:", errorMessage(error)));
      }),
    );
  }

  /** Shared discovery and execution boundary for Host delegation children. */
  async isChild(sessionId: string, session?: Session): Promise<boolean> {
    return (
      (await this.store.isChild(sessionId)) ||
      !!decodeDelegationParent(
        (session ?? (await this.deps.featureSession(sessionId)).session).modelSettings[
          DELEGATION_PARENT_KEY
        ],
      )
    );
  }

  /**
   * The one reading of a session's delegation for MCP scoping and approvals: its run record in
   * the store first, the session's parent marker only for a child the store does not list.
   * `settings` saves the session read when the caller already holds them.
   */
  async mcpDelegation(
    sessionId: string,
    settings?: Readonly<Record<string, string>>,
  ): Promise<McpDelegation | undefined> {
    const record = (await this.store.list()).find((entry) => entry.childSessionId === sessionId);
    const own =
      settings ??
      (await this.deps.featureSession(sessionId).catch(() => undefined))?.session.modelSettings;
    return mcpDelegation(
      own,
      record && {
        kind: record.kind,
        parentSessionId: record.parentSessionId,
        chatOnly: !!record.chatOnly || record.modelSettings?.[DELEGATION_CHAT_ONLY_KEY] === "on",
      },
    );
  }

  /** Resolve the role used to scope discovery and dispatch. */
  async agentRole(sessionId: string): Promise<AgentRole> {
    const link = await this.link(sessionId);
    if (!link) return "owner";
    if (link.kind === "advisor") return "advisor";
    return (await this.link(link.parentSessionId)) ? "leaf" : "subagent";
  }

  /** The run that started a session, from the store or else its parent link; none for an owner conversation. */
  private async link(
    sessionId: string,
    session?: Session,
  ): Promise<{ parentSessionId: string; kind: DelegationKind } | undefined> {
    const record = (await this.store.list()).find((entry) => entry.childSessionId === sessionId);
    if (record) return { parentSessionId: record.parentSessionId, kind: record.kind };
    const own =
      session ?? (await this.deps.featureSession(sessionId).catch(() => undefined))?.session;
    const parent = decodeDelegationParent(own?.modelSettings[DELEGATION_PARENT_KEY]);
    return parent ? { parentSessionId: parent.parentSessionId, kind: parent.kind } : undefined;
  }

  /**
   * Depth 0 is the owner's conversation, 1 its subagent. Owner decision 2026-11-17: a subagent may
   * start subagents, a grandchild is the deepest level, and advisors never start runs.
   */
  private async caller(caller: AgentsCaller, taskRepair = false) {
    const own = await this.deps.featureSession(caller.sessionId);
    if (!(await isSameProject(this.deps.engine.store, own.projectId, caller.projectId)))
      throw new Error("Conversation belongs to another project.");
    const link = taskRepair ? undefined : await this.link(caller.sessionId, own.session);
    if (!link) return { ...own, depth: 0 as const };
    if (await this.link(link.parentSessionId))
      throw new Error("A subagent's subagent cannot start agents runs.");
    if (link.kind === "advisor") throw new Error("An advisor cannot start agents runs.");
    return { ...own, depth: 1 as const };
  }

  /** The account `ref` runs on now; the original profile stays unnamed, as recorded refs name it. */
  private async onCurrentAccount<T extends DelegateModelRef>(
    ref: T,
    session: Session,
    projectId: string,
  ): Promise<T> {
    if (!this.deps.currentAccount || !isProfileProvider(ref.harness)) return ref;
    const id = await this.deps.currentAccount({
      provider: ref.harness,
      accountId: ref.providerAccountId,
      projectId,
      chat: { harness: session.harness, providerAccountId: session.providerAccountId },
    });
    return !id || id === (ref.providerAccountId ?? "default")
      ? ref
      : { ...ref, providerAccountId: id };
  }

  /**
   * A saved helper as it runs now. A model the owner turned off or the provider dropped becomes
   * the current one of its family, and a removed account the one that stands for it. What has no
   * replacement stays as saved, so `resolve` and `verifyAccount` report it.
   */
  private async currentRef<T extends DelegateModelRef>(
    ref: T,
    session: Session,
    catalog: DelegationCatalog,
    projectId: string,
  ): Promise<T> {
    const model =
      this.resolve(ref, catalog) || catalog.disabledProviders?.includes(ref.harness)
        ? undefined
        : currentModel(ref.harness, ref.model, catalog.models[ref.harness] ?? []);
    return await this.onCurrentAccount(
      model ? { ...ref, model: model.id } : ref,
      session,
      projectId,
    );
  }

  /** The providers its own settings name, for one kind or both; Automatic names only its own. */
  private namedProviders(session: Session, kind?: DelegationKind): RemoteProvider[] {
    const { [CROSS_SUBAGENTS_KEY]: subagents, [CROSS_ADVISOR_KEY]: advisor } =
      session.modelSettings;
    const named = [
      ...(kind === "advisor"
        ? []
        : subagents === AUTOMATIC_SUBAGENTS
          ? [session.harness]
          : decodeSubagents(subagents).map((ref) => ref.harness)),
      kind === "subagent" ? undefined : decodeAdvisor(advisor)?.harness,
    ];
    return this.deps.providers.filter((provider) => named.includes(provider));
  }

  /** `waitMs` is how long to wait for a provider's sign-in and quota; 0 takes what is known. */
  private async selected(
    session: Session,
    catalog: DelegationCatalog,
    projectId: string,
    waitMs: (harness: string) => number,
  ) {
    const providers = this.deps.providers.filter(
      (provider) => !catalog.disabledProviders?.includes(provider),
    );
    const signedOutAccounts = new Set<string>();
    const defaultAccounts =
      session.modelSettings[CROSS_SUBAGENTS_KEY] === AUTOMATIC_SUBAGENTS
        ? ((await this.deps.defaultAccounts?.()) ?? {})
        : {};
    if (session.modelSettings[CROSS_SUBAGENTS_KEY] === AUTOMATIC_SUBAGENTS) {
      await Promise.all(
        providers.map(async (provider) => {
          if (provider !== session.harness && isProfileProvider(provider)) {
            const current = await this.deps.currentAccount?.({
              provider,
              projectId,
              chat: { harness: session.harness, providerAccountId: session.providerAccountId },
            });
            if (current) defaultAccounts[provider] = current;
          }
          const account =
            provider === session.harness
              ? (session.providerAccountId ?? "default")
              : (defaultAccounts[provider] ?? "default");
          if ((await this.signIns.read(provider, account, waitMs(provider))) === "signedOut")
            signedOutAccounts.add(`${provider}:${account}`);
        }),
      );
    }
    const input = {
      harness: session.harness,
      providerAccountId: session.providerAccountId,
      models: subagentCatalogModels(catalog.models),
      providers,
      signedOutAccounts,
      defaultAccounts,
    };
    // Several saved versions can mean the same current model; an agent sees it once. The saved
    // key keeps working, because an agent may name the model it read earlier.
    const byKey = new Map<string, DelegateModelRef>();
    const savedAs = new Map<string, string>();
    for (const saved of resolveSubagents(session.modelSettings[CROSS_SUBAGENTS_KEY], input)) {
      const ref = await this.currentRef(saved, session, catalog, projectId);
      const key = delegateRefKey(ref);
      if (!byKey.has(key)) byKey.set(key, ref);
      savedAs.set(delegateRefKey(saved), key);
    }
    const allowed = [...byKey.values()];
    // Claude Code's own advisor answers a Claude conversation's same-account pick in its turn.
    // An advisor on a provider turned off stays listed; `resolve` reports it unavailable.
    const savedAdvisor = nativeAdvisor(
      session.harness,
      session.modelSettings,
      session.providerAccountId,
    )
      ? undefined
      : decodeAdvisor(session.modelSettings[CROSS_ADVISOR_KEY]);
    const allowedAdvisor =
      savedAdvisor && (await this.currentRef(savedAdvisor, session, catalog, projectId));
    // A spent account is not offered; the owner's selection itself stays unchanged.
    const limitedSubagents = await limitedDelegates(this.deps.quota, allowed, waitMs);
    const [limitedAdvisor] = await limitedDelegates(
      this.deps.quota,
      allowedAdvisor ? [allowedAdvisor] : [],
      waitMs,
    );
    const spent = new Set(limitedSubagents.map((entry) => delegateRefKey(entry.ref)));
    const subagents = allowed.filter((ref) => !spent.has(delegateRefKey(ref)));
    return {
      subagents,
      savedAs,
      limitedSubagents,
      limitedAdvisor,
      ...(session.modelSettings[CROSS_SUBAGENTS_KEY] === AUTOMATIC_SUBAGENTS && !subagents.length
        ? {
            automatic: {
              reason: allowed.length
                ? "all accounts at their usage limit"
                : automaticSubagentEmptyReason(input),
            },
          }
        : {}),
      advisor: limitedAdvisor ? undefined : allowedAdvisor,
    };
  }

  private resolve(ref: DelegateModelRef, catalog: DelegationCatalog): AgentModel | undefined {
    if (
      !this.deps.providers.includes(ref.harness) ||
      catalog.disabledProviders?.includes(ref.harness)
    )
      return undefined;
    const model = catalog.models[ref.harness]?.find((candidate) => candidate.id === ref.model);
    if (model) return model;
    // Native Claude family aliases are selectable settings, even when the catalog
    // lists only versioned models. Preserve their provider-defined moving target.
    if (ref.harness === "claude") {
      const option = CLAUDE_SUBAGENT_SETTINGS.find(
        (setting) => setting.id === "subagentModel",
      )?.options.find(
        (candidate) => candidate.value === ref.model && candidate.value !== "default",
      );
      if (option) return { id: option.value, harness: "claude", name: option.label };
    }
    return undefined;
  }

  async delegateModelCount(caller: AgentsCaller) {
    const own = await this.caller(caller);
    const catalog = await this.deps.models(caller.projectId, []);
    const { subagents } = await this.selected(own.session, catalog, caller.projectId, noWait);
    // The agent reads this once, and lists that still load only add models to choose from.
    return this.stillLoading(own.session, catalog)
      ? Math.max(2, subagents.length)
      : subagents.length;
  }

  /** Automatic can still gain models from a provider that has not listed its own yet. */
  private stillLoading(session: Session, catalog: DelegationCatalog) {
    return (
      session.modelSettings[CROSS_SUBAGENTS_KEY] === AUTOMATIC_SUBAGENTS &&
      !!catalog.pending?.some(
        (provider) =>
          this.deps.providers.includes(provider) &&
          !catalog.disabledProviders?.includes(provider) &&
          !catalog.models[provider]?.length,
      )
    );
  }

  /** Whether any selected subagent or advisor currently has usable quota, and whether any configured targets are exhausted. */
  async availableCapabilities(caller: AgentsCaller): Promise<AgentQuotaCapabilities> {
    const own = await this.caller(caller);
    return await this.availableCapabilitiesForSession(own.session, caller.projectId);
  }

  /**
   * Same capability check when the caller already holds the session snapshot. Every turn start and
   * tool list asks this, so it answers from what is known and waits for no provider; the agents
   * action itself checks the chosen model again.
   */
  async availableCapabilitiesForSession(
    session: Session,
    projectId: string,
  ): Promise<AgentQuotaCapabilities> {
    const catalog = await timeAgentStartupWait(session.id, "modelListMs", () =>
      this.deps.models(projectId, []),
    );
    const { subagents, limitedSubagents, advisor, limitedAdvisor } = await timeAgentStartupWait(
      session.id,
      "helperAccountsMs",
      () => this.selected(session, catalog, projectId, noWait),
    );
    const hasSubagents = subagents.length > 0 || this.stillLoading(session, catalog);
    const native = nativeAdvisor(session.harness, session.modelSettings, session.providerAccountId);
    let hasAdvisor = Boolean(advisor);
    let nativeAdvisorExhausted = false;
    if (!hasAdvisor && native) {
      const nativeRef: DelegateModelRef = {
        harness: "claude",
        model: native.model,
        ...(session.providerAccountId ? { providerAccountId: session.providerAccountId } : {}),
      };
      const [limitedNative] = await limitedDelegates(this.deps.quota, [nativeRef], noWait);
      hasAdvisor = !limitedNative;
      nativeAdvisorExhausted = Boolean(limitedNative);
    }
    return {
      subagents: hasSubagents,
      advisor: hasAdvisor,
      subagentsExhausted: !hasSubagents && limitedSubagents.length > 0,
      advisorExhausted: !hasAdvisor && (Boolean(limitedAdvisor) || nativeAdvisorExhausted),
    };
  }

  /** Returns the refusal message if `ref`'s account has reached its usage limit. */
  async checkAccountQuota(ref: DelegateModelRef): Promise<string | undefined> {
    const [limited] = await limitedDelegates(this.deps.quota, [ref]);
    return limited ? usageLimitMessage(limited) : undefined;
  }

  private async options(caller: AgentsCaller) {
    const own = await this.caller(caller);
    const named = this.namedProviders(own.session);
    const catalog = await this.deps.models(caller.projectId, named);
    const { subagents, advisor, automatic } = await this.selected(
      own.session,
      catalog,
      caller.projectId,
      (harness) =>
        named.some((provider) => provider === harness) ? QUOTA_WAIT_MS : OTHER_PROVIDER_WAIT_MS,
    );
    const running = await this.runningCounts(caller.sessionId);
    const describe = (ref: DelegateModelRef) => {
      const model = this.resolve(ref, catalog);
      const effort = model && modelEffortSetting(model);
      return {
        ref: delegateRefKey(ref),
        harness: ref.harness,
        model: ref.model,
        label: model?.name ?? ref.model,
        available: model !== undefined,
        filesFalse: {
          available: model !== undefined && chatOnlyAvailable({ ...ref, model: model.id }),
          repositoryReadIsolation: false,
        },
        effortLevels: effort?.options.map((option) => option.value) ?? [],
        ...(effort ? { defaultEffort: effort.value } : {}),
      };
    };
    return {
      subagents: subagents.map((ref) => ({ ...describe(ref), tier: subagentTier(ref.model) })),
      ...(automatic ? { automatic } : {}),
      ...(own.session.modelSettings[CROSS_SUBAGENT_MAX_EFFORT_KEY]
        ? { maxEffort: own.session.modelSettings[CROSS_SUBAGENT_MAX_EFFORT_KEY] }
        : {}),
      ...(advisor ? { advisor: describe(advisor) } : {}),
      running: { subagents: running.subagent, advisors: running.advisor },
      notifyOnCompletionAvailable: !(await delegationWorkRoot(
        this.deps.engine.store,
        caller.sessionId,
        own.runId,
      )),
      limits: {
        runningSubagents: subagentLimit(own.depth),
        runningAdvisors: DELEGATION_LIMITS.runningAdvisors,
      },
    };
  }

  private async start(
    kind: DelegationKind,
    args: Record<string, unknown>,
    caller: AgentsCaller,
    locate: Locate,
    taskRepair = false,
  ) {
    const own = await this.caller(caller, taskRepair);
    if (own.depth === 1 && kind === "advisor")
      throw new Error("A subagent cannot consult an advisor.");
    if (
      kind === "advisor" &&
      nativeAdvisor(own.session.harness, own.session.modelSettings, own.session.providerAccountId)
    )
      throw new Error(
        "This conversation's advisor is Claude Code's built-in advisor tool; ask it inside your own turn. agents.consult is not used.",
      );
    if (args.notifyOnCompletion !== undefined && typeof args.notifyOnCompletion !== "boolean")
      throw new Error("notifyOnCompletion must be a boolean.");
    if (
      args.effort !== undefined &&
      (typeof args.effort !== "string" || !EFFORT_LEVELS.includes(args.effort))
    )
      throw new Error("Unknown effort level.");
    const requestKey = `agents:${caller.sessionId}:${String(args.requestId)}`;
    const payloadHash = createHash("sha256")
      .update(
        JSON.stringify([
          kind,
          args.model,
          args.title,
          args.prompt,
          args.question,
          args.context,
          ...(args.effort === undefined ? [] : [args.effort]),
          ...(args.notifyOnCompletion === undefined ? [] : [args.notifyOnCompletion]),
          ...(args.files === undefined ? [] : [{ files: args.files }]),
        ]),
      )
      .digest("hex");
    // Only the provider that will run this child is worth waiting for, and outside the queue, so a
    // sibling on another provider starts meanwhile.
    const asked =
      kind === "subagent" && typeof args.model === "string" ? args.model.split(":")[0] : undefined;
    const target = this.deps.providers.filter((provider) => provider === asked);
    const waitFor = target.length ? target : this.namedProviders(own.session, kind);
    await this.deps.models(caller.projectId, waitFor);
    return await this.serial(caller.sessionId, async () => {
      const existing = await this.store.findByRequestKey(requestKey);
      if (existing) {
        if (existing.requestKey !== requestKey || existing.payloadHash !== payloadHash)
          throw new Error("requestId was already used with a different payload.");
        if (existing.childSessionId || existing.finishedAt !== undefined)
          return await this.describe(existing, locate);
      }
      const configuration = [
        own.session.cwd,
        own.session.harness,
        own.session.model,
        own.session.providerAccountId,
        own.session.runtimeMode,
        own.session.worktreeCwd,
        own.session.modelSettings,
      ];
      const callerFingerprint = JSON.stringify([
        own.runId ?? own.session.blocks[executionUserIndex(own.session.blocks)]?.id,
        ...configuration,
      ]);
      // A background launch outlives the turn that queued it, like its running siblings: each
      // of their notices opens a new parent turn. Only the caller's configuration, the part
      // of the stored fingerprint after the turn, still binds it.
      const sameCaller = (stored: string) =>
        stored === callerFingerprint ||
        (args.notifyOnCompletion === true &&
          stored.endsWith(JSON.stringify(configuration).replace("[", ",")));
      if (existing?.pending && !sameCaller(existing.pending.callerFingerprint))
        await this.closeQueued(
          existing,
          "Queued delegation caller configuration changed. Submit a new request.",
        );
      const catalog = await this.deps.models(caller.projectId, []);
      /** The refusal, or that the provider's list is still on its way: some take over a minute. */
      const refusal = (harnesses: readonly string[], message: string) => {
        const loading = catalog.pending?.find(
          (provider) => harnesses.includes(provider) && !catalog.models[provider]?.length,
        );
        return new Error(
          loading
            ? `The model list of ${loading} is still loading. Try again in a minute.`
            : message,
        );
      };
      const { subagents, savedAs, advisor, limitedSubagents, limitedAdvisor } = await this.selected(
        own.session,
        catalog,
        caller.projectId,
        (harness) => (waitFor.some((provider) => provider === harness) ? QUOTA_WAIT_MS : 0),
      );
      const wanted =
        kind === "subagent" && typeof args.model === "string"
          ? (savedAs.get(args.model) ?? args.model)
          : args.model;
      const candidates = kind === "advisor" ? (advisor ? [advisor] : []) : subagents;
      // The Host refuses a spent account instead of switching: the agent must not substitute one.
      const limited =
        kind === "advisor" ? (limitedAdvisor ? [limitedAdvisor] : []) : limitedSubagents;
      const queuedLimit = existing?.pending
        ? limited.find((entry) => delegateRefKey(entry.ref) === delegateRefKey(existing.model))
        : undefined;
      if (queuedLimit) await this.closeQueued(existing!, usageLimitMessage(queuedLimit));
      const requestedLimit =
        wanted === undefined
          ? undefined
          : limited.find((entry) => delegateRefKey(entry.ref) === wanted);
      if (requestedLimit) throw new Error(usageLimitMessage(requestedLimit));
      if (!candidates.length) {
        if (limited.length) throw new Error(usageLimitMessage(limited[0]!));
        throw refusal(waitFor, `No ${kind} model is selected for this conversation.`);
      }
      let ref = existing?.pending ? existing.model : candidates[0]!;
      if (
        existing?.pending &&
        !candidates.some((candidate) => delegateRefKey(candidate) === delegateRefKey(ref))
      )
        await this.closeQueued(
          existing,
          "Queued delegation model selection changed. Submit a new request.",
        );
      if (kind === "subagent" && (candidates.length > 1 || args.model !== undefined)) {
        const choices = `Use one of: ${candidates.map(delegateRefKey).join(", ")}.`;
        if (typeof args.model !== "string")
          throw new Error(
            `Field model is required when more than one subagent model is selected. ${choices}`,
          );
        const match = candidates.find((candidate) => delegateRefKey(candidate) === wanted);
        if (!match)
          throw refusal(
            target,
            `Field model is not one of the selected subagent models. ${choices}`,
          );
        ref = match;
      }
      const model = this.resolve(ref, catalog);
      if (!model)
        throw refusal([ref.harness], "The selected model is unavailable. Choose another model.");
      await this.verifyAccount(ref, own.session, caller.projectId);
      if (args.files !== undefined && typeof args.files !== "boolean")
        throw new Error("Field files must be a boolean.");
      const chatOnly = args.files === false;
      if (chatOnly && !chatOnlyAvailable({ ...ref, model: model.id }))
        throw new Error(
          "files:false is unavailable for this model; check agents.options before choosing a model.",
        );
      const runId = existing?.runId ?? randomUUID();
      const rootWorkId =
        existing?.rootWorkId ??
        (await delegationWorkRoot(this.deps.engine.store, caller.sessionId, own.runId));
      if (rootWorkId && args.notifyOnCompletion === true)
        throw new Error(
          "Unattended Work parents must wait for child results; background completion is for interactive conversations.",
        );
      if (
        existing?.pending &&
        existing.rootWorkId !==
          (await delegationWorkRoot(this.deps.engine.store, caller.sessionId, own.runId))
      )
        await this.closeQueued(
          existing,
          "Queued delegation caller work root changed. Submit a new request.",
        );
      const budgetScope =
        existing?.budgetScope ??
        (await delegationBudgetScope(this.deps.engine.store, caller.sessionId, own.runId));
      const label = `${KIND_LABEL[kind]} · ${model.name}`;
      const title = String(args.title ?? args.question ?? "").slice(
        0,
        DELEGATION_LIMITS.titleChars,
      );
      const parent: DelegationParent = {
        parentSessionId: caller.sessionId,
        runId,
        kind,
        model: model.id,
        startedAt: existing?.startedAt ?? Date.now(),
        round: 1,
      };
      const baseSettings =
        existing?.modelSettings ??
        childModelSettings(
          model,
          kind === "advisor" ? own.session.modelSettings : {},
          args.effort as string | undefined,
          kind === "subagent"
            ? own.session.modelSettings[CROSS_SUBAGENT_MAX_EFFORT_KEY]
            : undefined,
        );
      // A subagent inherits the owner's selection and ceiling, so its own runs and its native
      // subagents stay inside them. A grandchild gets explicit Off: nothing runs below it.
      const lineage: Record<string, string> =
        kind !== "subagent"
          ? {}
          : own.depth === 1
            ? { [CROSS_SUBAGENTS_KEY]: "[]" }
            : Object.fromEntries(
                [CROSS_SUBAGENTS_KEY, CROSS_SUBAGENT_MAX_EFFORT_KEY].flatMap((key) =>
                  own.session.modelSettings[key] ? [[key, own.session.modelSettings[key]!]] : [],
                ),
              );
      const modelSettings = existing?.modelSettings ?? {
        ...baseSettings,
        ...lineage,
        ...(chatOnly ? { [DELEGATION_CHAT_ONLY_KEY]: "on" } : {}),
        ...(ref.harness === "codex" || ref.harness === "claude"
          ? { [DELEGATION_PROVIDER_HISTORY_KEY]: "ephemeral" }
          : ref.harness === "pi" || ref.harness === "omp"
            ? { [DELEGATION_PROVIDER_HISTORY_KEY]: "directory" }
            : ref.harness === "opencode" && !chatOnly
              ? { [DELEGATION_PROVIDER_HISTORY_KEY]: "archive" }
              : {}),
      };
      if (!existing)
        await this.store.add({
          runId,
          kind,
          parentSessionId: caller.sessionId,
          childSessionId: "",
          groupId: own.runId ?? own.session.blocks[executionUserIndex(own.session.blocks)]?.id,
          model: ref,
          title,
          requestKey,
          payloadHash,
          modelSettings,
          pending: { args: structuredClone(args), callerFingerprint },
          startedAt: parent.startedAt,
          ...(args.notifyOnCompletion === true ? { notifyOnCompletion: true } : {}),
          ...(chatOnly ? { chatOnly: true as const } : {}),
          ...(rootWorkId ? { rootWorkId } : {}),
          ...(budgetScope ? { budgetScope } : {}),
        });
      const pending = (await this.store.find(runId))!;
      if (await refuseSingleSlotChild(this.deps.engine.store, pending)) {
        await this.store.patch(runId, {
          finishedAt: Date.now(),
          status: "failed",
          error:
            "Delegation cannot run while this turn holds the only Work slot. Complete the work in this turn without delegation, or increase Work concurrency.",
        });
        return await this.describe((await this.store.find(runId))!, locate);
      }
      const running = await this.runningCounts(caller.sessionId, runId);
      if (
        (kind === "subagent" && running.subagent >= subagentLimit(own.depth)) ||
        (kind === "advisor" && running.advisor >= DELEGATION_LIMITS.runningAdvisors)
      )
        return await this.describe(pending, locate);
      const childProjectId = isProjectlessScope(caller.projectId)
        ? caller.projectId
        : await resolveCanonicalProjectId(this.deps.engine.store, caller.projectId);
      const started = await launchSessionRun(this.deps.engine.store, this.deps.engine, {
        ...(rootWorkId
          ? {
              work: { kind: `delegation.${kind}` as const, id: runId, occurrence: requestKey },
              workRootWorkId: rootWorkId,
              workBudgetScope: { ...budgetScope, role: kind === "advisor" ? "advisor" : "worker" },
            }
          : {}),
        requestId: `agents_${createHash("sha256").update(requestKey).digest("hex").slice(0, 40)}`,
        projectId: childProjectId,
        harness: ref.harness,
        ...(ref.providerAccountId ? { providerAccountId: ref.providerAccountId } : {}),
        model: model.id,
        modelSettings: { ...modelSettings, [DELEGATION_PARENT_KEY]: JSON.stringify(parent) },
        runtimeMode: chatOnly ? "supervised" : own.session.runtimeMode,
        ...(chatOnly ? { scratchCwd: await this.store.scratchDir(runId) } : {}),
        // The model shows beside the row; the task names the run.
        title: title.trim() || label,
        prompt:
          kind === "subagent"
            ? subagentBrief(`${String(args.title)}\n\n${String(args.prompt)}`)
            : advisorBrief(String(args.question), args.context as string | undefined),
        ...(kind === "advisor" ? { intent: "plan" as const } : {}),
        workspaceMode: "current",
        ...(own.session.worktreeCwd ? { worktreeCwd: own.session.worktreeCwd } : {}),
      });
      if (started.deferred) return await this.describe(pending, locate);
      if (!started.sessionId)
        throw new Error(started.error ?? `The ${kind} could not start. Try again later.`);
      const record: DelegationRecord = {
        runId,
        kind,
        parentSessionId: caller.sessionId,
        childSessionId: started.sessionId,
        ...(chatOnly ? { chatOnly: true as const } : {}),
        ...(rootWorkId ? { rootWorkId } : {}),
        ...(budgetScope ? { budgetScope } : {}),
        ...(started.runId ? { childRunId: started.runId } : {}),
        model: ref,
        title,
        requestKey,
        payloadHash,
        modelSettings,
        startedAt: parent.startedAt,
        ...(started.error
          ? { error: started.error, finishedAt: Date.now(), status: "failed" as const }
          : {}),
      };
      await this.store.patch(runId, record);
      return await this.describe(record, locate);
    });
  }

  /** `ref` already names its current account: one that is still missing or signed out is refused. */
  private async verifyAccount(ref: DelegateModelRef, session: Session, projectId: string) {
    const account = ref.providerAccountId;
    if (!account && isProfileProvider(ref.harness) && this.deps.currentAccount) {
      const current = await this.deps.currentAccount({
        provider: ref.harness,
        projectId,
        chat: { harness: session.harness, providerAccountId: session.providerAccountId },
      });
      // Without a name the run uses the original sign-in, so that must be the owner's account.
      if (current !== "default")
        throw new Error(
          `It is not clear which ${ref.harness} account ${ref.model} should use. Ask the owner to choose its account in the conversation's helper settings.`,
        );
    }
    if (account && account !== "default" && this.deps.assertAccount)
      await this.deps.assertAccount(ref.harness, account).catch((cause: unknown) => {
        throw new Error(
          `The selected ${ref.harness} account (${account}) is not available on this Host. Choose another account.`,
          { cause },
        );
      });
    if (ref.harness === "claude" || ref.harness === "codex") {
      const status = await this.signIns.check(ref.harness, ref.providerAccountId, QUOTA_WAIT_MS);
      if (status === "signedOut")
        throw new Error(
          `The selected ${ref.harness} account (${ref.providerAccountId ?? "default"}) is signed out or its sign-in expired. Sign in again before delegating.`,
        );
    }
  }

  private async reply(
    args: Record<string, unknown>,
    caller: AgentsCaller,
    locate: Locate,
    brief?: string,
  ) {
    if (args.notifyOnCompletion !== undefined && typeof args.notifyOnCompletion !== "boolean")
      throw new Error("notifyOnCompletion must be a boolean.");
    if (
      args.effort !== undefined &&
      (typeof args.effort !== "string" || !EFFORT_LEVELS.includes(args.effort))
    )
      throw new Error("Unknown effort level.");
    if (args.runIds === undefined) {
      if (args.runId === undefined) throw new Error("Pass exactly one of runId or runIds.");
      return await this.replyOne(args, caller, locate, brief);
    }
    if (args.runId !== undefined) throw new Error("Pass exactly one of runId or runIds.");
    const ids = args.runIds;
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 20 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || id.length < 1 || id.length > 200)
    )
      throw new Error("runIds must be 1 to 20 unique run IDs.");
    if (typeof args.requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(args.requestId))
      throw new Error("Invalid requestId.");
    const replies: unknown[] = [];
    // One failing child must not hide the others' results; each keeps its own idempotency key.
    for (const runId of ids as string[]) {
      try {
        replies.push(
          await this.replyOne({ ...args, runId, runIds: undefined }, caller, locate, brief, [
            args.requestId,
            runId,
          ]),
        );
      } catch (error) {
        replies.push({ runId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { replies };
  }

  private async replyOne(
    args: Record<string, unknown>,
    caller: AgentsCaller,
    locate: Locate,
    brief?: string,
    keyParts?: [string, string],
    /** Learns the user block id of the turn this reply opened, when the Host chose it. */
    sent?: (blockId: string) => void,
  ) {
    const own = await this.caller(caller);
    if (typeof args.requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(args.requestId))
      throw new Error("Invalid requestId.");
    if (
      typeof args.message !== "string" ||
      args.message.length < 1 ||
      args.message.length > (brief ? 20_000 : DELEGATION_LIMITS.promptChars)
    )
      throw new Error("Invalid message length.");
    if (typeof args.runId !== "string" || args.runId.length < 1 || args.runId.length > 200)
      throw new Error("Invalid runId.");
    if (args.notifyOnCompletion !== undefined && typeof args.notifyOnCompletion !== "boolean")
      throw new Error("notifyOnCompletion must be a boolean.");
    const notifyOnCompletion = args.notifyOnCompletion;
    if (
      args.effort !== undefined &&
      (typeof args.effort !== "string" || !EFFORT_LEVELS.includes(args.effort))
    )
      throw new Error("Unknown effort level.");
    const requestedEffort = args.effort;
    const requestKey = `agents:${caller.sessionId}:${keyParts ? keyParts.join(":") : args.requestId}`;
    const payloadHash = createHash("sha256")
      .update(
        JSON.stringify([
          "reply",
          args.runId,
          args.message,
          ...(notifyOnCompletion === undefined ? [] : [{ notifyOnCompletion }]),
          ...(requestedEffort === undefined ? [] : [{ effort: requestedEffort }]),
        ]),
      )
      .digest("hex");
    const replyTo = await this.store.find(args.runId);
    if (replyTo) await this.deps.models(caller.projectId, [replyTo.model.harness]);
    return await this.serial(caller.sessionId, async () => {
      let record = await this.follow(await this.owned(args.runId, caller));
      const existing = await this.store.findByRequestKey(requestKey);
      if (existing) {
        const receipt = existing.replies?.find((reply) => reply.requestKey === requestKey);
        if (existing.runId !== record.runId || receipt?.payloadHash !== payloadHash)
          throw new Error("requestId was already used with a different payload.");
        return await this.describe(existing, locate);
      }
      if (requestedEffort !== undefined && record.kind === "advisor")
        throw new Error(
          "Advisors match the parent's effort and do not accept an explicit effort override.",
        );
      const status = await this.statusOf(record);
      if (brief && (status.status === "running" || status.status === "needsInput"))
        return { waiting: true };
      if (status.status === "running") throw new Error("Run is running. Wait or cancel it first.");
      if (status.status === "needsInput")
        throw new Error("Answer the approval in the child's own session first.");
      const rootWorkId =
        record.rootWorkId ??
        (await delegationWorkRoot(this.deps.engine.store, caller.sessionId, own.runId));
      if (rootWorkId && notifyOnCompletion === true)
        throw new Error(
          "Unattended Work parents must wait for child results; background completion is for interactive conversations.",
        );
      const catalog = await this.deps.models(caller.projectId, []);
      // The recorded model or account can be gone since the run; the child then continues on the
      // current one, with a handoff when its account changed.
      const target = await this.currentRef(record.model, own.session, catalog, caller.projectId);
      await this.verifyAccount(target, own.session, caller.projectId);
      if (!brief) {
        const [spent] = await limitedDelegates(this.deps.quota, [target]);
        if (spent) throw new Error(usageLimitMessage(spent));
      }
      const running = await this.runningCounts(caller.sessionId);
      const limit =
        record.kind === "subagent" ? subagentLimit(own.depth) : DELEGATION_LIMITS.runningAdvisors;
      if (brief && running[record.kind] >= limit) return { waiting: true };
      if (running[record.kind] >= limit)
        throw new Error("Running " + record.kind + " limit reached. Wait or cancel first.");
      // Concurrent waits must not mistake this assistant's send for an owner follow-up.
      let settled!: () => void;
      this.continuations.set(
        record.runId,
        new Promise<void>((resolve) => {
          settled = resolve;
        }),
      );
      try {
        const child = await this.deps.engine.store.session(record.childSessionId);
        if (
          (record.chatOnly || record.modelSettings?.[DELEGATION_CHAT_ONLY_KEY] === "on") &&
          child.session.cwd !== (await this.store.scratchDir(record.runId))
        )
          throw new Error(
            "Chat-only child no longer uses its scratch folder; cannot resume safely.",
          );
        const model = this.resolve(target, catalog);
        const previousSettings = record.modelSettings ?? child.session.modelSettings;
        const ceiling = own.session.modelSettings[CROSS_SUBAGENT_MAX_EFFORT_KEY];
        if (record.kind === "subagent" && (ceiling || requestedEffort !== undefined) && !model)
          throw new Error(
            ceiling
              ? "Cannot enforce the subagent ceiling while the model is unavailable."
              : "Cannot change effort while the model is unavailable.",
          );
        const effort = model && modelEffortSetting(model);
        const clamped =
          record.kind === "subagent" && model && (ceiling || requestedEffort !== undefined)
            ? childModelSettings(model, previousSettings, requestedEffort, ceiling)
            : undefined;
        const restoredSettings =
          clamped && effort && clamped[effort.id] !== undefined
            ? { ...previousSettings, [effort.id]: clamped[effort.id]! }
            : previousSettings;
        // Restore the recorded model/account if the owner changed this child's settings.
        // The child's parent link moves to its next round.
        const parentLink = nextRoundParent(
          child.session.modelSettings[DELEGATION_PARENT_KEY]!,
          (record.replies?.length ?? 0) + 2,
        );
        const configure = (revision: number | undefined) =>
          this.deps.engine.command({
            type: "configure",
            commandId: `agents_${createHash("sha256").update(requestKey).digest("hex")}:configure`,
            sessionId: record.childSessionId,
            expectedRevision: revision,
            harness: target.harness,
            model: target.model,
            providerAccountId: target.providerAccountId ?? null,
            modelSettings: { ...restoredSettings, [DELEGATION_PARENT_KEY]: parentLink },
            runtimeMode: child.session.runtimeMode,
          });
        try {
          try {
            await configure(child.revision);
          } catch (error) {
            // The child changed under us (owner edit, finishing turn): retry once on the fresh revision.
            if (!(error instanceof Error) || !/conversation changed/i.test(error.message))
              throw error;
            await configure((await this.deps.engine.store.session(record.childSessionId)).revision);
          }
        } catch (error) {
          // Nothing reached the child yet, so the message is undelivered, not "unknown".
          if (error instanceof Error) Object.assign(error, { notOffered: true });
          throw error;
        }
        if (rootWorkId) {
          const childProjectId = isProjectlessScope(caller.projectId)
            ? caller.projectId
            : await resolveCanonicalProjectId(this.deps.engine.store, caller.projectId);
          const started = await launchSessionRun(this.deps.engine.store, this.deps.engine, {
            work: {
              kind: `delegation.${record.kind}` as const,
              id: record.runId,
              occurrence: requestKey,
            },
            workRootWorkId: rootWorkId,
            workBudgetScope: {
              ...record.budgetScope,
              role: record.kind === "advisor" ? "advisor" : "worker",
            },
            resumeSessionId: record.childSessionId,
            projectId: childProjectId,
            harness: record.model.harness,
            model: record.model.model,
            ...(record.model.providerAccountId
              ? { providerAccountId: record.model.providerAccountId }
              : {}),
            modelSettings: { ...restoredSettings, [DELEGATION_PARENT_KEY]: parentLink },
            runtimeMode: child.session.runtimeMode,
            title: record.title,
            prompt: brief ?? replyBrief(args.message as string),
            ...(record.kind === "advisor" ? { intent: "plan" as const } : {}),
          });
          if (brief && started.deferred) return { waiting: true };
          if (started.deferred || !started.runId)
            throw new Error(
              started.error ??
                "Delegation reply is waiting for Work admission. Retry with the same requestId.",
            );
        } else {
          // The engine names the send's user block after its command id.
          const commandId = delegationReplyCommandId(requestKey);
          await this.deps.engine.command({
            type: "send",
            commandId,
            sessionId: record.childSessionId,
            text: brief ?? replyBrief(args.message as string),
            ...(record.kind === "advisor" ? { intent: "plan" as const } : {}),
          });
          sent?.(commandId);
        }
        // A Work-admitted continuation's block id belongs to Work; without proof it stays unjoined.
        const latest = await this.deps.engine.store.session(record.childSessionId);
        await this.store.patch(record.runId, {
          childRunId: latest.runId,
          finishedAt: undefined,
          status: undefined,
          error: undefined,
          ownerFollowUp: undefined,
          communicationClosed: undefined,
          ...(notifyOnCompletion !== undefined ? { notifyOnCompletion } : {}),
          ...(requestedEffort !== undefined ? { modelSettings: restoredSettings } : {}),
          replies: [...(record.replies ?? []), { requestKey, payloadHash }],
        });
      } finally {
        this.continuations.delete(record.runId);
        settled();
      }
      record = (await this.store.find(record.runId))!;
      return await this.describe(record, locate);
    });
  }

  private async wait(args: Record<string, unknown>, caller: AgentsCaller, locate: Locate) {
    const own = await this.deps.featureSession(caller.sessionId);
    if (!(await isSameProject(this.deps.engine.store, own.projectId, caller.projectId)))
      throw new Error("Conversation belongs to another project.");
    if ((args.runId !== undefined) === (args.runIds !== undefined))
      throw new Error("Pass exactly one of runId or runIds.");
    const ids = args.runIds === undefined ? [args.runId] : args.runIds;
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 16 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || id.length < 1 || id.length > 200)
    )
      throw new Error("Expected 1 to 16 unique run IDs.");
    const maximum = logWaitMaxTimeoutSeconds(own.session.harness);
    const requested = args.timeoutSeconds ?? maximum;
    if (typeof requested !== "number" || !Number.isInteger(requested) || requested < 1)
      throw new Error("timeoutSeconds must be a positive integer.");
    // A value above the caller's provider deadline is shortened, never an error:
    // the published schema allows the longest deadline for every provider.
    const seconds = Math.min(requested, maximum);
    let records = await Promise.all(ids.map((id) => this.owned(id, caller)));
    for (const record of records) {
      if (!record.childSessionId && record.finishedAt === undefined && record.pending) {
        // Reenter through current caller validation; never retain an old async callback.
        await this.start(record.kind, record.pending.args, caller, locate);
      }
    }
    records = await Promise.all(ids.map((id) => this.owned(id, caller)));
    const secondMs = this.deps.waitSecondMs ?? 1000;
    const changeRecheckMs = (WAIT_CHANGE_RECHECK_MS / 1000) * secondMs;
    const safetyRecheckMs = (WAIT_SAFETY_RECHECK_MS / 1000) * secondMs;
    const started = monotonicNow();
    // Children report progress through committed session writes, so the store's change
    // signal wakes this wait. Reads run only after a change (throttled) or on a slow safety tick.
    const changes = this.deps.engine.store.changes;
    let readVersion = changes.version;
    let readAt: number | undefined;
    let statuses: { status: RunStatus }[] = [];
    for (;;) {
      const changed = changes.version !== readVersion;
      const age = readAt === undefined ? Infinity : elapsedSince(readAt);
      if (readAt === undefined || (changed && age >= changeRecheckMs) || age >= safetyRecheckMs) {
        readVersion = changes.version;
        readAt = monotonicNow();
        records = await Promise.all(records.map((record) => this.follow(record)));
        statuses = await Promise.all(records.map((record) => this.statusOf(record)));
      }
      const remaining = seconds * secondMs - elapsedSince(started);
      if (statuses.every((status) => status.status !== "running") || remaining <= 0) break;
      const sinceRead = elapsedSince(readAt);
      if (changes.version !== readVersion) {
        // A change is already known, so only the throttle stands before the next read: sleep
        // exactly that long. More changes meanwhile would not move the read, so they do not wake it.
        await delay(Math.max(0, Math.min(remaining, changeRecheckMs - sinceRead)));
      } else {
        // Nothing new: the next change, or the safety recheck, ends the sleep.
        const sleepMs = Math.min(remaining, safetyRecheckMs - sinceRead);
        await changes.wait(Date.now() + sleepMs, () => false, readVersion);
      }
    }
    records = await Promise.all(records.map((record) => this.follow(record)));
    const runs = await Promise.all(records.map((record) => this.describeCurrent(record, locate)));
    const result = args.runIds === undefined ? runs[0] : { runs };
    const received = records.filter(
      (record, index) =>
        record.childRunId && record.finishedAt !== undefined && !runs[index]?.resultUnavailable,
    );
    if (received.length) {
      await this.communication.receiveWaitResults(caller.sessionId, received).catch((error) => {
        console.warn(`Unable to record agents.wait results (${delegationErrorCause(error)})`);
      });
    }
    return result;
  }

  private async cancel(args: Record<string, unknown>, caller: AgentsCaller, locate: Locate) {
    if (args.runIds === undefined) {
      if (args.runId === undefined) throw new Error("Pass exactly one of runId or runIds.");
      return await this.cancelOne(args.runId, caller, locate);
    }
    if (args.runId !== undefined) throw new Error("Pass exactly one of runId or runIds.");
    const ids = args.runIds;
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 20 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || id.length < 1 || id.length > 200)
    )
      throw new Error("runIds must be 1 to 20 unique run IDs.");
    const runs: unknown[] = [];
    // One failing child must not hide the others' results.
    for (const runId of ids as string[]) {
      try {
        runs.push(await this.cancelOne(runId, caller, locate));
      } catch (error) {
        runs.push({ runId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { runs };
  }

  private async cancelOne(runId: unknown, caller: AgentsCaller, locate: Locate) {
    const owned = await this.owned(runId, caller);
    // The parent chose to cancel this one: its end is not news that wakes the parent.
    if (owned.notifyOnCompletion)
      await this.store.patch(owned.runId, { notifyOnCompletion: false });
    const record = await this.follow(owned);
    if (!record.childSessionId) {
      await this.cancelPending(record);
      return await this.describe((await this.store.find(record.runId))!, locate);
    }
    const status = await this.statusOf(record);
    if (status.status === "running" || status.status === "needsInput") {
      await cancelSessionRun(this.deps.engine, {
        sessionId: record.childSessionId,
        runId: record.childRunId,
      });
    }
    return await this.describe(await this.owned(runId, caller), locate);
  }

  /**
   * Closes a queued launch that can never run as requested and refuses the call. The error
   * is flagged so background recovery, which has no caller to refuse, records why instead.
   */
  private async closeQueued(record: DelegationRecord, message: string): Promise<never> {
    await this.cancelPending(record);
    throw Object.assign(new Error(message), { closedQueued: true as const });
  }

  private async cancelPending(
    record: DelegationRecord,
    outcome: Pick<DelegationRecord, "status" | "error"> = { status: "cancelled" },
  ) {
    if (record.rootWorkId)
      await cancelSessionWorkOccurrence(this.deps.engine.store, {
        kind: `delegation.${record.kind}` as const,
        id: record.runId,
        occurrence: record.requestKey,
      });
    await this.store.patch(record.runId, { finishedAt: Date.now(), ...outcome });
  }

  private async owned(runId: unknown, caller: AgentsCaller): Promise<DelegationRecord> {
    const record = await this.store.find(String(runId));
    if (!record || record.parentSessionId !== caller.sessionId)
      throw new Error("Run not found in this conversation.");
    return record;
  }

  /** An owner follow-up turn moved the child to a new run: wait on that latest run. */
  private async follow(record: DelegationRecord): Promise<DelegationRecord> {
    const continuation = this.continuations.get(record.runId);
    if (continuation) {
      await continuation;
      record = (await this.store.find(record.runId)) ?? record;
    }
    // A queued launch has no child session yet; there is nothing to follow.
    if (!record.childSessionId) return record;
    let childRunId: string | undefined;
    try {
      // Only the turn id is compared, so read it from the state row, not the transcript.
      childRunId = await this.deps.engine.store.sessionRunId(record.childSessionId);
    } catch (error) {
      // A transient read error must not be mistaken for a vanished child: look again later.
      if (!isSessionNotFound(error)) throw error;
      return record;
    }
    if (!childRunId || childRunId === record.childRunId) return record;
    await this.store.patch(record.runId, {
      childRunId,
      ownerFollowUp: true,
      finishedAt: undefined,
      status: undefined,
      error: undefined,
    });
    return (await this.store.find(record.runId)) ?? record;
  }

  /** Checks an unfinished row against its child session and records a finished run once. */
  private async stateOf(record: DelegationRecord): Promise<SessionRunState> {
    // Without a turn id the child has not been seen running yet; it is not finished.
    const state: SessionRunState = record.childRunId
      ? await sessionRunState(
          this.deps.engine.store,
          {
            sessionId: record.childSessionId,
            runId: record.childRunId,
            startedAt: record.startedAt,
          },
          0,
          Date.now(),
        )
      : { state: "running", needsInput: false };
    if (state.state === "finished") {
      const patch = {
        finishedAt: Date.now(),
        status: state.status,
        ...(state.error ? { error: state.error } : {}),
      };
      Object.assign(record, patch);
      await this.store.patch(record.runId, patch);
    }
    return state;
  }

  private async refresh(records: DelegationRecord[]): Promise<DelegationRecord[]> {
    for (let i = 0; i < records.length; i++) {
      const record = (records[i] = await this.follow(records[i]!));
      if (record.finishedAt === undefined) await this.stateOf(record);
    }
    return records;
  }

  private async runningCounts(parentSessionId: string, exceptRunId?: string) {
    // Only this parent's rows are refreshed; other conversations' records stay untouched.
    const own = (await this.store.list()).filter(
      (record) => record.parentSessionId === parentSessionId,
    );
    const records = (await this.refresh(own)).filter(
      (record) =>
        !!record.childSessionId && record.runId !== exceptRunId && record.finishedAt === undefined,
    );
    return {
      subagent: records.filter((record) => record.kind === "subagent").length,
      advisor: records.filter((record) => record.kind === "advisor").length,
    };
  }

  private async statusOf(record: DelegationRecord): Promise<{ status: RunStatus; error?: string }> {
    if (record.finishedAt !== undefined) {
      const status = record.status ?? (record.error ? "failed" : "succeeded");
      return { status, ...(record.error ? { error: record.error } : {}) };
    }
    if (!record.childSessionId) return { status: "queued" };
    const state = await this.stateOf(record);
    if (state.state === "finished")
      return { status: state.status, ...(state.error ? { error: state.error } : {}) };
    return { status: state.state === "running" && state.needsInput ? "needsInput" : "running" };
  }

  private async describe(record: DelegationRecord, locate: Locate) {
    return await this.describeCurrent(await this.follow(record), locate);
  }

  private async describeCurrent(record: DelegationRecord, locate: Locate) {
    const status = await this.statusOf(record);
    // Only a succeeded run reports a reply, so any other state never loads the transcript. A
    // cold transcript is parsed off the writer queue (signalled read) and abandoned if slow.
    let resultUnavailable = false;
    const child =
      status.status === "succeeded"
        ? await this.deps.engine.store
            .session(record.childSessionId, AbortSignal.timeout(30_000))
            .catch(() => {
              resultUnavailable = true;
              return undefined;
            })
        : undefined;
    const reply = child ? lastTurnReply(child.session.blocks, { includePlan: true }) : "";
    const result = reply ? truncateGraphemes(reply, DELEGATION_LIMITS.resultGraphemes) : undefined;
    const locator = await locate(record.childSessionId).catch(() => undefined);
    return {
      runId: record.runId,
      sessionId: record.childSessionId,
      ...(locator
        ? { markdownReference: localSessionLinkFields(locator, record.title).markdownReference }
        : {}),
      model: { harness: record.model.harness, model: record.model.model },
      status: status.status,
      ...(record.ownerFollowUp ? { ownerFollowUp: true } : {}),
      ...(result === undefined ? {} : { result, truncated: result !== reply }),
      // The run succeeded but its transcript could not be read: not the same as an empty reply.
      ...(resultUnavailable ? { resultUnavailable: true } : {}),
      ...(status.error ? { error: truncateGraphemes(status.error, 2000) } : {}),
    };
  }

  private serial<T>(parentSessionId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(parentSessionId) ?? Promise.resolve()).then(work);
    const tail = next
      .catch(() => undefined)
      .finally(() => {
        if (this.chains.get(parentSessionId) === tail) this.chains.delete(parentSessionId);
      });
    this.chains.set(parentSessionId, tail);
    return next;
  }
}
