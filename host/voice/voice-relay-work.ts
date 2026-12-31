import { randomUUID } from "node:crypto";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type {
  AssistantWorkOutcome,
  VoiceTurnContext,
  VoiceWorkEvent,
} from "../../src/shared/model/host-contracts/assistant";
import {
  TELL_MAX_AGE_MS,
  TalkerWork,
  workStatus,
  type OpenWork,
  type WorkResult,
  type WorkStage,
  type WorkState,
} from "../../src/shared/model/voice-realtime/talkerWork";
import { VOICE_RELAY_MESSAGE_KEY } from "../assistant/repository";
import { HostDomainRefusalError, type HostDomainContext } from "../domains/context";
import {
  assertAssistantThreadScope,
  type AssistantThreadAuthorityResolver,
} from "../sessions/session-authority";
import { withOwnerWait } from "./voice-owner-wait";
import { VoiceToolError, voiceToolErrorDetails } from "./voice-tool-error";

const PRE_EFFECT_SEND_REFUSAL =
  /Configure and enable the assistant|token budget does not allow|Conversation replies are unavailable|Assistant thread scope changed/i;
/** What the assistant reads of the conversation around a request. */
export const RELAY_DIALOGUE_TURNS = 20;
const DIALOGUE_TURN_CHARS = 1_000;
/** Said instead of an answer this phone may not hear now. The work itself is not in doubt. */
export const HIDDEN_REPLY =
  "The answer may be about a project that this phone cannot show now, so it is not read out. Tell the owner plainly that the answer is in the conversation on their computer.";

class UncertainRelayError extends Error {
  readonly code?: string;
  readonly requestId?: string;
  constructor(message: string, details?: { code?: string; requestId?: string }) {
    super(message);
    this.code = details?.code;
    this.requestId = details?.requestId;
  }
}

function isPreEffectSendError(error: unknown): boolean {
  if (error instanceof VoiceToolError) return error.preEffect;
  if (error instanceof HostDomainRefusalError) return true;
  if (error instanceof Error && "preEffect" in error && error.preEffect === true) return true;
  return error instanceof Error && PRE_EFFECT_SEND_REFUSAL.test(error.message);
}

const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export type RelayWorkDependencies = {
  threadBinding: AssistantThreadAuthorityResolver;
  /** The same `assistant.request` operation the phone's own conversation messages use. */
  assistantRequest(raw: unknown, context: HostDomainContext): Promise<unknown>;
  /** The phone's `projects.directory`: replies from projects it cannot see are not spoken. */
  projectDirectory(context: HostDomainContext): Promise<unknown>;
  /** This Host's own answer whether no project is hidden or locked for this device. */
  nothingHidden(context: HostDomainContext): Promise<boolean>;
  /** Progress of running requests in every conversation of this Host. */
  onVoiceWork?(listener: (work: { threadId: string; event: VoiceWorkEvent }) => void): () => void;
  /** Durations only, never content. */
  timing?(stage: WorkStage | "ask" | "reply", milliseconds: number): void;
};

/** Which projects one reply may tell about, as this Host recorded it. */
type ReplySource = {
  /** Every project it can be about; missing when some step of the work could not name them all. */
  projectIds?: string[];
  unproven: boolean;
  /** The projects such a reply is known to touch. */
  known: string[];
};
const ids = (value: unknown) => (Array.isArray(value) ? value.map(String) : undefined);
const replySource = (message: Record<string, unknown> | undefined): ReplySource => ({
  projectIds: ids(message?.projectIds),
  unproven: message?.unverifiedToolContext === true,
  known: ids(message?.visibilityProjectIds) ?? [],
});

/** The provider connection that currently speaks for this work. */
export type RelayTalker = {
  readonly authority: Pick<HostDomainContext, "authorized" | "principalId">;
  dialogue(): VoiceTurnContext["dialogue"];
  revoked(): void;
  ready(): void;
  changed(state: WorkState): void;
};

/** Turns any failure into what the talker may say about it. */
export function relayFailure(error: unknown): WorkResult {
  const uncertain =
    (error instanceof VoiceToolError && !error.preEffect) || error instanceof UncertainRelayError;
  const { error: text, ...details } = voiceToolErrorDetails(error, !uncertain);
  return {
    status: uncertain ? "uncertain" : "failed",
    text,
    details: {
      ...(uncertain ? { retry: "Read the operation status before retrying." } : {}),
      ...details,
    },
  };
}

/**
 * The requests one phone handed to one assistant conversation: same thread scope, device authority
 * and idempotent send as a message typed there. It stays when the provider connection is replaced.
 */
export class RelayWork {
  readonly work: TalkerWork;
  private talker?: RelayTalker;
  /** Aborted only on revocation or Host shutdown, so an admitted send finishes across drops. */
  private readonly abort = new AbortController();
  private readonly sources = new Map<string, ReplySource[]>();
  private readonly unsubscribe?: () => void;
  private usedAt: number;

  constructor(
    readonly threadId: string,
    readonly projectId: string | undefined,
    private readonly dependencies: RelayWorkDependencies,
    private readonly now: () => number,
  ) {
    this.usedAt = now();
    this.work = new TalkerWork({
      now,
      // The voice model worded this text, so it never counts as the owner's own words.
      newTaskId: () => `${VOICE_RELAY_MESSAGE_KEY}${randomUUID()}`,
      send: (request, task) => this.send(request, task),
      steer: (request) => this.steer(request),
      stop: () => this.stop(),
      failure: relayFailure,
      disclose: async (taskId, result) => {
        const visible = await this.visible(this.sources.get(taskId) ?? []);
        return visible ? result : { status: result.status, text: HIDDEN_REPLY, gap: "hidden" };
      },
      ready: () => this.talker?.ready(),
      changed: (state) => this.talker?.changed(state),
      timing: dependencies.timing,
    });
    this.unsubscribe = dependencies.onVoiceWork?.(({ threadId: thread, event }) => {
      // Every ending comes with the send itself, where its disclosure is checked.
      if (thread === threadId && event.type === "step") this.work.step(event.taskId, event.action);
    });
  }

  attach(talker: RelayTalker) {
    this.talker = talker;
    this.usedAt = this.now();
    for (const state of this.work.states()) talker.changed(state);
  }
  detach(talker: RelayTalker) {
    if (this.talker !== talker) return;
    this.talker = undefined;
    this.usedAt = this.now();
    this.work.disconnected();
  }
  /** Nobody speaks for it, nothing runs and nothing is left to tell. A call may still be opening. */
  stale(openingMs: number) {
    if (this.talker || this.work.running || this.now() - this.usedAt <= openingMs) return false;
    this.work.forgetBefore(TELL_MAX_AGE_MS);
    return !this.work.hasNotice;
  }
  dispose(options: { abort?: boolean } = {}) {
    if (options.abort) {
      this.work.cancelUnsent();
      this.abort.abort();
    }
    this.unsubscribe?.();
    this.work.dispose();
  }

  private context(): HostDomainContext {
    const talker = this.talker ?? this.lastTalker;
    if (!talker) throw new Error("The voice call ended.");
    return {
      authorized: talker.authority.authorized,
      principalId: talker.authority.principalId,
      signal: this.abort.signal,
    };
  }
  private lastTalker?: RelayTalker;

  /** The device may still act in this conversation, and the conversation is still the same one. */
  private async admit(): Promise<HostDomainContext> {
    this.lastTalker = this.talker ?? this.lastTalker;
    const context = this.context();
    if (!(await context.authorized())) {
      this.lastTalker?.revoked();
      throw new Error("Device authorization was revoked.");
    }
    const binding = await this.dependencies.threadBinding(this.threadId);
    if (!binding || binding.id !== this.threadId || binding.projectId !== this.projectId)
      throw new Error("Assistant thread scope changed or belongs to another project.");
    if (this.projectId)
      await assertAssistantThreadScope(
        this.dependencies.threadBinding,
        this.threadId,
        this.projectId,
      );
    return context;
  }

  private async send(
    request: string,
    task: { taskId: string; openWork: OpenWork[]; cancelled: AbortSignal },
  ): Promise<WorkResult> {
    const unsent: WorkResult = { status: "stopped", text: "" };
    const dialogue = (this.talker?.dialogue() ?? []).slice(-RELAY_DIALOGUE_TURNS);
    const context = await this.admit();
    if (task.cancelled.aborted) return unsent;
    const identity = record(
      record(await this.dependencies.assistantRequest({ op: "threads.sendIdentity" }, context))
        ?.sendIdentity,
    );
    if (task.cancelled.aborted) return unsent;
    const turn: VoiceTurnContext = {
      surface: "phone",
      dialogue: dialogue.map(({ role, text }) => ({
        role,
        text: truncateGraphemes(text, DIALOGUE_TURN_CHARS),
      })),
      ...(this.projectId ? { bound: { projectId: this.projectId } } : {}),
      openWork: task.openWork,
    };
    let response: Record<string, unknown> | undefined;
    try {
      response = record(
        await withOwnerWait(
          () => this.work.ownerWait(task.taskId),
          () =>
            this.dependencies.assistantRequest(
              {
                op: "threads.send",
                via: "text",
                threadId: this.threadId,
                text: request,
                idempotencyKey: task.taskId,
                ...(typeof identity?.instanceId === "string"
                  ? { expectedHostInstance: identity.instanceId }
                  : {}),
                context: turn,
              },
              context,
            ),
        ),
      );
    } catch (error) {
      if (isPreEffectSendError(error) || error instanceof VoiceToolError) throw error;
      const details = voiceToolErrorDetails(error);
      throw new UncertainRelayError(details.error, details);
    }
    const replies = (Array.isArray(response?.messages) ? response.messages : [])
      .map(record)
      .filter((message) => message?.role === "assistant");
    if (!replies.length) throw new UncertainRelayError("The assistant did not reply.");
    const status = workStatus(record(response?.work)?.outcome as AssistantWorkOutcome | undefined);
    const sources = replies.map(replySource);
    if (!(await this.visible(sources))) return { status, text: HIDDEN_REPLY, gap: "hidden" };
    this.sources.set(task.taskId, sources);
    if (this.sources.size > 64) this.sources.delete(this.sources.keys().next().value!);
    return { status, text: replies.map((message) => String(message?.text ?? "")).join("\n\n") };
  }

  /**
   * The device may hear these replies right now. A reply that cannot name all its projects is told
   * only while nothing is hidden or locked, as on the desktop. What cannot be read counts as no.
   */
  private async visible(sources: readonly ReplySource[]): Promise<boolean> {
    if (sources.every(({ projectIds }) => projectIds && !projectIds.length)) return true;
    if (sources.some(({ projectIds, unproven }) => !projectIds && !unproven)) return false;
    try {
      const context = this.context();
      const directory = record(await this.dependencies.projectDirectory(context));
      if (directory?.privacyReady !== true) return false;
      const shown = new Set(
        (Array.isArray(directory.projects) ? directory.projects : [])
          .map(record)
          .filter((project) => project?.registered === true && typeof project.id === "string")
          .flatMap((project) => [String(project!.id), ...(ids(project!.aliasIds) ?? [])]),
      );
      if (
        sources.some(({ projectIds, known }) => (projectIds ?? known).some((id) => !shown.has(id)))
      )
        return false;
      return (
        sources.every(({ projectIds }) => projectIds) ||
        (await this.dependencies.nothingHidden(context)) === true
      );
    } catch {
      return false;
    }
  }

  private async steer(request: string): Promise<boolean> {
    const context = await this.admit();
    const response = record(
      await this.dependencies.assistantRequest(
        {
          op: "threads.steer",
          via: "text",
          threadId: this.threadId,
          text: request,
          idempotencyKey: `${VOICE_RELAY_MESSAGE_KEY}${randomUUID()}`,
        },
        context,
      ),
    );
    return record(response?.work)?.status === "steered";
  }

  private async stop(): Promise<boolean> {
    const context = await this.admit();
    const response = record(
      await this.dependencies.assistantRequest(
        { op: "threads.stop", threadId: this.threadId },
        context,
      ),
    );
    return record(response?.work)?.status === "stopped";
  }
}
