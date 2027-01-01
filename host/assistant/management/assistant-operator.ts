import { randomUUID } from "node:crypto";
import type { VoiceWorkEvent } from "../../../src/shared/model/host-contracts/assistant";
import { translateInLocale } from "../../../src/shared/i18n/core";
import { resolveLocale } from "../../../src/shared/i18n/languages";

/** The one request a conversation is working on, from its admission to its saved reply. */
export type AssistantOperator = {
  /** The idempotency key of the `threads.send` that started it, so its caller knows it up front. */
  taskId: string;
  /** The owner's stop. Emergency stop, shutdown and disconnects keep their own signals. */
  stop: AbortSignal;
  /** Owner words that arrived since the last call, oldest first. */
  takeSteering(): string[];
  /** Call before accepting a final answer. False means newer owner words arrived first. True ends
   * steering: later words are answered with "nothing was running". */
  settle(): Promise<boolean>;
  step(action: string): void;
};
type Running = AssistantOperator & {
  controller: AbortController;
  steering: string[];
  /** Words can only be promised once a loop that reads them has begun, and until it settles. */
  accepting: "not-yet" | "yes" | "no";
  /** Settles when `accepting` first changes. */
  decided: Promise<void>;
  /** Accepted words by their request key, so that a repeated request adds nothing. */
  words: Map<string, Promise<unknown>>;
  /** Those still being saved. The task may not settle before them. */
  saving: Set<Promise<unknown>>;
  accept(accepting: "yes" | "no"): void;
  finished: Promise<void>;
};
export type VoiceWorkListener = (work: { threadId: string; event: VoiceWorkEvent }) => void;

/** At most one running request per conversation, reachable without the assistant request queue. */
export class AssistantOperators {
  private readonly running = new Map<string, Running>();
  private readonly listeners = new Set<VoiceWorkListener>();
  constructor(private readonly onError: (error: unknown) => void) {}

  subscribe(listener: VoiceWorkListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(threadId: string, event: VoiceWorkEvent) {
    for (const listener of this.listeners)
      try {
        listener({ threadId, event });
      } catch (error) {
        this.onError(error);
      }
  }
  /** Settles when this conversation's running request ends; undefined when nothing runs. */
  finished(threadId: string): Promise<void> | undefined {
    return this.running.get(threadId)?.finished;
  }
  /** Whether this very request is still being worked on. */
  runs(threadId: string, taskId: string): boolean {
    return this.running.get(threadId)?.taskId === taskId;
  }
  async run<T>(
    threadId: string,
    taskId: string,
    work: (operator: AssistantOperator) => Promise<T>,
  ): Promise<T> {
    if (this.running.has(threadId)) throw new Error("This conversation is already working.");
    const controller = new AbortController();
    let finish!: () => void;
    let decide!: () => void;
    const operator: Running = {
      taskId,
      controller,
      stop: controller.signal,
      steering: [],
      accepting: "not-yet",
      decided: new Promise((resolve) => (decide = resolve)),
      words: new Map(),
      saving: new Set(),
      accept: (accepting) => {
        if (operator.accepting !== "no") operator.accepting = accepting;
        decide();
      },
      finished: new Promise((resolve) => (finish = resolve)),
      takeSteering: () => {
        operator.accept("yes");
        return operator.steering.splice(0);
      },
      settle: async () => {
        while (operator.saving.size) await Promise.allSettled(operator.saving);
        if (operator.steering.length) return false;
        operator.accept("no");
        return true;
      },
      step: (action) => this.emit(threadId, { type: "step", taskId, action }),
    };
    this.running.set(threadId, operator);
    try {
      return await work(operator);
    } finally {
      operator.accept("no");
      this.running.delete(threadId);
      finish();
    }
  }
  /**
   * Hands the words to the running task, or answers undefined when nothing runs that could still
   * take them. They reach the task only after `save`, so a caller that saw it fail can try again.
   */
  async steer<T>(
    threadId: string,
    text: string,
    save?: () => Promise<T>,
    key: string = randomUUID(),
  ): Promise<{ taskId: string; saved?: T } | undefined> {
    const operator = this.running.get(threadId);
    await operator?.decided;
    if (operator?.accepting !== "yes") return undefined;
    const { taskId } = operator;
    const same = operator.words.get(key) as Promise<T | undefined> | undefined;
    if (same) return { taskId, saved: await same };
    const work = (async () => {
      const saved = await save?.();
      operator.steering.push(text);
      return saved;
    })();
    operator.words.set(key, work);
    operator.saving.add(work);
    try {
      return { taskId, saved: await work };
    } catch (error) {
      operator.words.delete(key);
      throw error;
    } finally {
      operator.saving.delete(work);
    }
  }
  /** Aborts the running request and waits until its outcome is saved. */
  async stop(threadId: string): Promise<string | undefined> {
    const operator = this.running.get(threadId);
    if (!operator) return undefined;
    operator.accept("no");
    operator.controller.abort();
    await operator.finished;
    return operator.taskId;
  }
}

/** Replies the Host words itself, when no model can or may speak for the result. */
export const HOST_REPLIES = {
  stopped: "Stopped.",
  stoppedUncertain:
    "Stopped. The last action may already have taken effect. Check it before asking for it again.",
  budget: "I stopped because this request reached its limit. The work is not finished.",
  budgetUncertain:
    "I stopped because this request reached its limit. The work is not finished, and the last action may already have taken effect.",
  unverified: "I could not verify the result.",
  noAction: "I did not carry out any action for this request.",
  unanswered:
    "No answer came back for this request. Check what was already done before asking for it again.",
  unheard: "I did not get to your latest words:",
} as const;
export type HostReply = keyof typeof HOST_REPLIES;
export function hostReply(kind: HostReply, language?: string | null): Promise<string> {
  return translateInLocale(resolveLocale(language ? [language] : []), HOST_REPLIES[kind]);
}
