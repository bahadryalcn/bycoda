import { createHash } from "node:crypto";
import type { z } from "zod";
import type { SideQuestionParamsSchema } from "../../src/shared/model/host-contracts/side-chat";
import { buildBtwPrompt } from "../../src/features/sessions/model/btw";
import { BtwThreadError } from "../../src/features/sessions/model/btwError";
import { registerBuiltinHarnesses } from "../../src/integrations/harness/core/register";
import { runHarnessTextPrompt } from "../../src/integrations/harness/core/registry";
import type { SideRunGuard, SideRunStore } from "./run-guard";
import { sideQuestionRunInput } from "./run-input";
import { acquireHostSlot, releaseHostSlot } from "./run-slots";

type Params = z.output<typeof SideQuestionParamsSchema>;
type Answer = { answer: string };

/** The asking device, and its access check for right before the provider starts. */
type Caller = { id: string | undefined; authorize(): Promise<void> };

/** Waiting for a free place and answering together, below the 150 s response limit. */
export const SIDE_QUESTION_TIMEOUT_MS = 120_000;
/** How long the same request gets the same answer, in case the first reply was lost. */
export const SIDE_QUESTION_KEEP_MS = 120_000;
export const SIDE_QUESTION_BUSY_MESSAGE = "A side question is already running for this session.";
const KEPT_ANSWERS = 20;

/**
 * Answers one by-the-way question of a phone from a snapshot of the session, like a desktop side
 * thread: an isolated, non-persistent text run that never writes to the session.
 *
 * A phone sends no request id. The same request (device, chat, question and earlier messages)
 * therefore joins its running answer, and gets a finished one again for a short time, so a
 * resend after a lost reply costs nothing. A phone that got the answer sends it as an earlier
 * message next time, so asking the same words again is a new request.
 * shortcut: in memory, successes only. Ends with a request id in the contract.
 */
export class PhoneSideQuestions {
  private readonly store: Pick<SideRunStore, "session">;
  private readonly guard: SideRunGuard;
  private readonly run: typeof runHarnessTextPrompt;
  private readonly deadlineMs: number;
  private readonly keepMs: number;
  /** One per chat. */
  private readonly running = new Map<string, { key: string; answer: Promise<Answer> }>();
  private readonly kept = new Map<string, Answer>();

  constructor(
    store: Pick<SideRunStore, "session">,
    guard: SideRunGuard,
    options: { run?: typeof runHarnessTextPrompt; deadlineMs?: number; keepMs?: number } = {},
  ) {
    this.store = store;
    this.guard = guard;
    this.run = options.run ?? runHarnessTextPrompt;
    this.deadlineMs = options.deadlineMs ?? SIDE_QUESTION_TIMEOUT_MS;
    this.keepMs = options.keepMs ?? SIDE_QUESTION_KEEP_MS;
  }

  async ask(params: Params, caller: Caller): Promise<Answer> {
    const { sessionId, question, history } = params;
    const key = createHash("sha256")
      .update(JSON.stringify([caller.id ?? null, sessionId, question, history ?? []]))
      .digest("hex");
    const running = this.running.get(sessionId);
    if (running) {
      if (running.key !== key) throw new Error(SIDE_QUESTION_BUSY_MESSAGE);
      return running.answer;
    }
    const kept = this.kept.get(key);
    if (kept) {
      // Refuses a chat that was deleted meanwhile.
      await this.store.session(sessionId);
      return kept;
    }
    const answer = this.start(params, caller)
      .then((result) => {
        this.keep(key, result);
        return result;
      })
      .finally(() => this.running.delete(sessionId));
    this.running.set(sessionId, { key, answer });
    return answer;
  }

  private keep(key: string, answer: Answer): void {
    this.kept.set(key, answer);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= KEPT_ANSWERS) break;
      this.kept.delete(oldest);
    }
    setTimeout(() => {
      if (this.kept.get(key) === answer) this.kept.delete(key);
    }, this.keepMs).unref?.();
  }

  private async start(params: Params, caller: Caller): Promise<Answer> {
    const controller = new AbortController();
    const { signal } = controller;
    const release = this.guard.add(params.sessionId, controller);
    // Also ends the wait for a place. A question that expires there never starts a run.
    const deadline = setTimeout(
      () =>
        controller.abort(
          new BtwThreadError("timedOut", "The side question took too long. Try again."),
        ),
      this.deadlineMs,
    );
    try {
      // Waiting for a place comes before the snapshot, so a queued question reads the current chat.
      await acquireHostSlot(signal);
      try {
        return await this.answer(params, caller, signal);
      } finally {
        releaseHostSlot();
      }
    } catch (error) {
      // Why the run was ended says more than the error that ending it caused.
      signal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(deadline);
      release();
    }
  }

  private async answer(params: Params, caller: Caller, signal: AbortSignal): Promise<Answer> {
    registerBuiltinHarnesses();
    const { session } = await this.store.session(params.sessionId);
    const input = await sideQuestionRunInput(session);
    const lastBlock = session.blocks[session.blocks.length - 1];
    if (!lastBlock) throw new Error("The session has no messages yet.");
    const now = Date.now();
    const messages = [
      ...(params.history ?? []).map((message, index) => ({
        id: `h${index}`,
        role: message.role,
        text: message.text,
        createdAt: now,
      })),
      { id: "q", role: "user" as const, text: params.question, createdAt: now },
    ];
    const prompt = buildBtwPrompt({
      blocks: session.blocks,
      cwd: input.cwd,
      thread: {
        id: "side",
        sourceEndBlockId: lastBlock.id,
        createdAt: now,
        updatedAt: now,
        status: "running",
        messages,
      },
    });
    await caller.authorize();
    await this.guard.assertChat(params.sessionId, signal);
    // Nothing may wait between this and the provider.
    signal.throwIfAborted();
    const answer = await this.run({ ...input, prompt, timeoutMs: this.deadlineMs, signal });
    signal.throwIfAborted();
    const trimmed = answer.trim();
    if (!trimmed) throw new Error("The agent returned no answer.");
    return { answer: trimmed.slice(0, 64000) };
  }
}
