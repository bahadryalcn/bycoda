import type {
  AssistantMessage,
  AssistantRequest,
  AssistantResponse,
  VoiceTurnContext,
} from "../../../shared/model/host-contracts/assistant";
import type { VoiceWindowRequest } from "../../../shared/model/host-contracts/voice-window";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { pathKey } from "../../../shared/lib/paths";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import {
  askOutput,
  silenceRefusal,
  stopOutput,
} from "../../../shared/model/voice-realtime/talkerCalls";
import {
  TELL_MAX_AGE_MS,
  TalkerWork,
  workStatus,
  type OpenWork,
  type StopResult,
  type WorkResult,
  type WorkStage,
  type WorkState,
} from "../../../shared/model/voice-realtime/talkerWork";
import {
  ASK_ASSISTANT_MAX_REQUEST,
  STAY_SILENT_TOOL,
  STOP_WORK_TOOL,
  VOICE_RELAY_MESSAGE_KEY,
} from "../../../shared/model/voice-realtime/voiceRelay";
import { classifyCommandFailure } from "../../connections/public/connections";
import { voiceErrorReason } from "./voiceAssistantNotices";
import type { VoiceHistoryBinding } from "./voiceHistory";
import type { VoiceAnswerSource } from "./voiceHistoryPrivacy";
import { TalkerReply, type VoiceNotice, type VoiceNotices } from "./voiceTalkerReply";
import {
  listenAsVoiceWindow,
  type VoiceWindowCall,
  type VoiceWindowLoop,
  type VoiceWindowPorts,
} from "./voiceWindowLoop";

/** The turn the voice answers now, with the target captured when its speech began. */
export type TalkerTurn = {
  binding: VoiceHistoryBinding;
  transcript: string;
  /** Typed words, a held talk key and a wake phrase are always meant for the voice. */
  addressed: boolean;
  projectPath?: string;
  /** The Host's own id of the session in view. */
  sessionId?: string;
};
export type DesktopTalkerPorts = {
  turn(): TalkerTurn | undefined;
  dialogue(binding: VoiceHistoryBinding): Promise<VoiceTurnContext["dialogue"]>;
  /** A card or an approval of this window waits for the owner. */
  awaitsOwner(): boolean;
  lastReply(): string | undefined;
  /** Whether the voice scope of now may tell these answers. */
  visible(answers: readonly VoiceAnswerSource[]): Promise<boolean>;
  /** The conversation behind the next reply now also holds the assistant's words. */
  beforeTelling(): Promise<unknown>;
  window: {
    tools: VoiceWindowPorts["tools"];
    /**
     * `said`: what the owner said for this work, the request first and then what they added.
     * `words`: the newest of it.
     */
    run(
      name: string,
      input: Record<string, unknown>,
      call: VoiceWindowCall & { words: string; said: readonly string[] },
    ): ReturnType<VoiceWindowPorts["run"]>;
  };
  leftAlone(transcript: string): void;
  ready(): void;
  changed(state: WorkState | undefined): void;
  timing?(stage: WorkStage, milliseconds: number): void;
};

const DIALOGUE_TURNS = 20;
/** Waiting for one request ends here; the Host keeps its result in the conversation. */
const SEND_LIMIT_MS = 30 * 60_000;
const RESEND_MS = 1_500;
/** Repeated failures this fast mean that the Host cannot be reached at all. */
const QUICK_FAILURE_MS = 5_000;
const QUICK_FAILURES = 20;
/** What the owner added to one request, in their own words; the oldest additions go first. */
const SAID_MAX = 16;
const GAPS = {
  hidden:
    "Its result may tell about a project that this voice conversation cannot show now. It stays in its own conversation. Tell the owner that.",
  no_reply:
    "No answer came back with it. Tell the owner that, and that its conversation may show what happened.",
};
const gapResult = (status: WorkResult["status"], gap: keyof typeof GAPS): WorkResult => ({
  status,
  text: GAPS[gap],
  gap,
});

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function failure(
  error: unknown,
  uncertain = classifyCommandFailure(error) === "uncertain",
): WorkResult {
  return {
    status: uncertain ? "uncertain" : "failed",
    text: voiceErrorReason(error),
    details: uncertain ? { retry: "Read the operation status before retrying." } : {},
  };
}

/** The requests handed to one conversation of the assistant, and this window while they run. */
class Conversation {
  readonly work: TalkerWork;
  private readonly answers = new Map<string, readonly VoiceAnswerSource[]>();
  private readonly said = new Map<string, readonly string[]>();
  private window?: VoiceWindowLoop;
  private asked = "";

  constructor(
    readonly threadId: string,
    public binding: VoiceHistoryBinding,
    private readonly ports: DesktopTalkerPorts,
    private readonly live: () => boolean,
  ) {
    this.work = new TalkerWork({
      now: monotonicNow,
      newTaskId: () => {
        const taskId = `${VOICE_RELAY_MESSAGE_KEY}${newRequestId()}`;
        this.said.set(taskId, [this.asked]);
        if (this.said.size > 32) this.said.delete(this.said.keys().next().value!);
        return taskId;
      },
      send: async (request, task) => {
        try {
          return await this.send(request, task);
        } finally {
          // This task is only counted as ended after its result was taken.
          setTimeout(() => {
            if (!this.work.running) this.stopWindow();
          }, 0);
        }
      },
      steer: async (request) =>
        (
          await this.request({
            op: "threads.steer",
            threadId,
            text: request,
            via: "text",
            idempotencyKey: `${VOICE_RELAY_MESSAGE_KEY}${newRequestId()}`,
          })
        ).work?.status === "steered",
      stop: async () =>
        (await this.request({ op: "threads.stop", threadId })).work?.status === "stopped",
      failure,
      disclose: (taskId, result) => this.disclose(taskId, result),
      ready: () => this.ports.ready(),
      changed: (state) =>
        this.ports.changed(
          state.phase === "working" || state.phase === "waiting_owner" ? state : undefined,
        ),
      timing: this.ports.timing,
    });
  }

  async ask(request: string, words: string) {
    this.asked = words;
    const asked = await this.work.ask(request);
    // The running work took these words, so what it does next is asked for in them too.
    if (asked.status === "steered")
      this.said.set(asked.taskId, [...(this.said.get(asked.taskId) ?? []), words].slice(-SAID_MAX));
    return asked;
  }
  /** This window serves the assistant while its work runs and a voice call is open. */
  listen() {
    if (this.window || !this.live()) return;
    this.window = listenAsVoiceWindow({
      threadId: this.threadId,
      request: (input) => this.request(input),
      ports: {
        tools: this.ports.window.tools,
        run: (name, input, call) => {
          const said = this.said.get(this.work.openWork().pop()?.taskId ?? "") ?? [];
          const words = said[said.length - 1] ?? "";
          return this.ports.window.run(name, input, { ...call, said, words });
        },
      },
      step: (taskId, action) => this.work.step(taskId, action),
      ownerWait: (taskId) => {
        const id = taskId ?? this.work.openWork().pop()?.taskId;
        if (id) this.work.ownerWait(id);
      },
    });
  }
  stopWindow() {
    this.window?.stop();
    this.window = undefined;
  }

  private request(input: AssistantRequest | VoiceWindowRequest): Promise<AssistantResponse> {
    return this.binding.request(input);
  }

  private async send(
    request: string,
    task: { taskId: string; openWork: OpenWork[]; cancelled: AbortSignal },
  ): Promise<WorkResult> {
    const turn = this.ports.turn();
    const [dialogue, projectId, identity] = await Promise.all([
      this.ports.dialogue(this.binding).catch(() => []),
      this.projectId(turn?.projectPath).catch(() => undefined),
      this.request({ op: "threads.sendIdentity" }),
    ]);
    if (task.cancelled.aborted) return { status: "stopped", text: "" };
    this.listen();
    const context: VoiceTurnContext = {
      surface: "desktop",
      dialogue: dialogue.slice(-DIALOGUE_TURNS),
      ...(projectId || turn?.sessionId
        ? {
            bound: {
              ...(projectId ? { projectId } : {}),
              ...(turn?.sessionId ? { sessionId: turn.sessionId } : {}),
            },
          }
        : {}),
      openWork: task.openWork,
    };
    let response: AssistantResponse;
    const startedAt = monotonicNow();
    let quickFailures = 0;
    for (let attempt = 1; ; attempt++) {
      const sentAt = monotonicNow();
      try {
        response = await this.request({
          op: "threads.send",
          via: "text",
          threadId: this.threadId,
          text: request,
          idempotencyKey: task.taskId,
          expectedHostInstance: identity.sendIdentity?.instanceId,
          context,
        });
        break;
      } catch (error) {
        const kind = classifyCommandFailure(error);
        const resent = attempt > 1;
        if (kind !== "uncertain" && !(resent && kind === "not-sent")) return failure(error, resent);
        // The Host itself does not know how this request ended, so asking again cannot tell.
        if (/uncertain outcome/i.test(voiceErrorReason(error))) return failure(error, true);
        quickFailures = elapsedSince(sentAt) < QUICK_FAILURE_MS ? quickFailures + 1 : 0;
        if (quickFailures >= QUICK_FAILURES || elapsedSince(startedAt) > SEND_LIMIT_MS)
          return failure(error, true);
        // The answer was lost, not the request. The same key waits for the one that runs.
        await pause(RESEND_MS);
        // The request may never have arrived, so sending it again could start what was stopped.
        if (task.cancelled.aborted) return this.stoppedResult(request, task.taskId);
      }
    }
    return this.result(task.taskId, response);
  }
  /** How a request with a lost answer ended, read from its receipt without sending it again. */
  private async stoppedResult(request: string, taskId: string): Promise<WorkResult> {
    try {
      const { sendIdentity } = await this.request({ op: "threads.sendIdentity" });
      const response = await this.request({
        op: "threads.sendStatus",
        threadId: this.threadId,
        text: request,
        idempotencyKey: taskId,
        expectedHostInstance: sendIdentity?.instanceId ?? "",
      });
      return response.sendReceipt?.status === "settled"
        ? this.result(taskId, response)
        : { status: "stopped", text: "" };
    } catch (error) {
      return failure(error, true);
    }
  }

  private result(taskId: string, response: AssistantResponse): WorkResult {
    const replies = (response.messages ?? []).filter(
      (message: AssistantMessage) => message.role === "assistant",
    );
    const { work } = response;
    const status = work?.status === "settled" ? workStatus(work.outcome) : "completed";
    if (!replies.length)
      return gapResult(status, this.binding.withheld?.(response) ? "hidden" : "no_reply");
    this.answers.set(
      taskId,
      replies.map(({ projectIds, visibilityProjectIds, unverifiedToolContext }) => ({
        projectIds,
        visibilityProjectIds,
        unverifiedToolContext,
      })),
    );
    if (this.answers.size > 64) this.answers.delete(this.answers.keys().next().value!);
    return { status, text: replies.map((message) => message.text).join("\n\n") };
  }
  private async disclose(taskId: string, result: WorkResult): Promise<WorkResult> {
    const answers = this.answers.get(taskId) ?? [];
    if (this.binding.current?.() === false || !(await this.ports.visible(answers)))
      return gapResult(result.status, "hidden");
    await this.ports.beforeTelling();
    return result;
  }

  private async projectId(path?: string) {
    if (!path) return undefined;
    const { projects } = await this.request({ op: "projects.list" });
    return projects?.find((project) => pathKey(project.path) === pathKey(path))?.id;
  }
}

/**
 * The work of the desktop voice: one assistant conversation per voice scope, kept across provider
 * connections and calls. Speech engines only ask it for results when nobody speaks.
 */
export class DesktopTalkerWork {
  private readonly conversations = new Map<string, Conversation>();
  private live = false;
  constructor(private readonly ports: DesktopTalkerPorts) {}

  /** A voice call starts. Work of an earlier call goes on and is told here when it is recent. */
  begin() {
    this.live = true;
    for (const [threadId, conversation] of this.conversations) {
      conversation.work.forgetBefore(TELL_MAX_AGE_MS);
      if (conversation.work.running) conversation.listen();
      else if (!conversation.work.hasNotice) this.conversations.delete(threadId);
    }
  }
  /** The voice call ended. Its work goes on; this window no longer acts for it. */
  end() {
    this.live = false;
    this.disconnected();
    for (const conversation of this.conversations.values()) conversation.stopWindow();
  }
  /** The provider connection is gone, but the call is not over. */
  disconnected() {
    for (const { work } of this.conversations.values()) work.disconnected();
  }
  /** The owner speaks: nothing waits for a quick answer any longer. */
  release() {
    for (const { work } of this.conversations.values()) work.release();
  }
  get running() {
    return [...this.conversations.values()].some(({ work }) => work.running);
  }
  get awaitsOwner() {
    return (
      this.ports.awaitsOwner() ||
      [...this.conversations.values()].some(({ work }) => work.awaitsOwner)
    );
  }
  /** Text for a new provider connection, so it never asks for running work again. */
  recap() {
    return [...this.conversations.values()]
      .filter(({ binding }) => binding.current?.() !== false)
      .map(({ work }) => work.recap())
      .filter(Boolean)
      .join("\n");
  }

  async stop(options: { quiet?: boolean } = {}): Promise<StopResult> {
    return (await this.stopAll(options)).stopped;
  }
  private async stopAll(options: { quiet?: boolean } = {}) {
    const running = [...this.conversations.values()].filter(({ work }) => work.running);
    const current = running.length ? running : await this.current().then((found) => [found]);
    const results = await Promise.all(
      current.map(async ({ work }) => {
        const stopped = await work.stop(options);
        const id = stopped.status === "stopped" ? stopped.id : undefined;
        return { stopped, telling: id ? telling(work, id) : undefined };
      }),
    );
    // One answer tells one ending. The others come as notices.
    const [first, ...others] = results.filter((result) => result.telling);
    for (const other of others) other.telling!.unheard(false);
    return (
      first ??
      results.find(({ stopped }) => stopped.status !== "idle") ?? {
        stopped: { status: "idle" } as StopResult,
        telling: undefined,
      }
    );
  }
  /** The owner asked for a moment of quiet: the work goes on, and its news waits a little. */
  hold() {
    for (const { work } of this.conversations.values()) work.hold();
  }

  readonly notices: VoiceNotices = {
    pending: () => [...this.conversations.values()].some(({ work }) => work.hasNotice),
    next: async () => {
      for (const { work } of this.conversations.values()) {
        if (!work.hasNotice) continue;
        const notice = await work.nextNotice();
        if (notice)
          return {
            kind: notice.kind,
            text: notice.text,
            ...(notice.result ? { plain: notice.result } : {}),
            telling: telling(work, notice.id),
          } satisfies VoiceNotice;
      }
      return undefined;
    },
  };

  /** One tool call of the voice. */
  async call(name: string, args: Record<string, unknown>): Promise<TalkerReply> {
    if (name === STAY_SILENT_TOOL.name) return this.staySilent();
    try {
      return await (name === STOP_WORK_TOOL.name ? this.stopWork() : this.ask(args.request));
    } catch (error) {
      const { status, text, details } = failure(error);
      return new TalkerReply({ status, error: text, ...details });
    }
  }
  private async ask(words: unknown) {
    const request = typeof words === "string" ? words.trim() : "";
    if (!request) return new TalkerReply({ status: "refused", error: "The request is empty." });
    const conversation = await this.current();
    const asked = await conversation.ask(
      truncateGraphemes(request, ASK_ASSISTANT_MAX_REQUEST),
      this.ports.turn()?.transcript ?? "",
    );
    if (asked.status !== "result") return new TalkerReply(askOutput(asked).payload);
    await this.ports.beforeTelling();
    const { payload, field, text } = askOutput(asked);
    return new TalkerReply(
      { ...payload, ...(field ? { [field]: text } : {}) },
      { telling: telling(conversation.work, asked.id), plain: asked.result },
    );
  }

  private async stopWork() {
    const { stopped, telling } = await this.stopAll();
    if (stopped.status === "stopped") await this.ports.beforeTelling();
    const { payload, field, text } = stopOutput(stopped);
    return new TalkerReply(
      { ...payload, ...(field ? { [field]: text } : {}) },
      {
        ...(telling ? { telling } : {}),
        ...(stopped.status === "stopped" && stopped.result ? { plain: stopped.result } : {}),
      },
    );
  }
  private staySilent() {
    const turn = this.ports.turn();
    const refusal = silenceRefusal({
      addressed: turn?.addressed ?? true,
      awaitsOwner: this.awaitsOwner,
      lastReply: this.ports.lastReply(),
      transcript: turn?.transcript,
    });
    if (refusal) return new TalkerReply({ status: "refused", error: refusal });
    this.ports.leftAlone(turn!.transcript);
    return new TalkerReply({ status: "silent" }, { quiet: true });
  }

  /** The conversation of the scope in which the owner spoke. */
  private async current(): Promise<Conversation> {
    const binding = this.ports.turn()?.binding;
    if (!binding) throw new Error("The spoken request is no longer active.");
    const { thread } = await binding.open();
    let conversation = this.conversations.get(thread.id);
    if (!conversation) {
      conversation = new Conversation(thread.id, binding, this.ports, () => this.live);
      this.conversations.set(thread.id, conversation);
    }
    conversation.binding = binding;
    return conversation;
  }
}

const telling = (work: TalkerWork, id: string) => ({
  heard: () => work.heard(id),
  unheard: (tried?: boolean) => work.unheard(id, tried),
});
