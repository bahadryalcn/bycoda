import { createHash, randomUUID } from "node:crypto";
import {
  applyBtwHarnessEvent,
  buildBtwPrompt,
  latestFinishedTurn,
  sealBtwResponseBlocks,
} from "../../src/features/sessions/model/btw";
import { BtwThreadError, btwErrorCodeOf } from "../../src/features/sessions/model/btwError";
import {
  HARNESS_TITLE,
  type Block,
  type BtwMessage,
  type HarnessId,
  type Session,
} from "../../src/features/sessions/model/session";
import { groupTurns } from "../../src/features/sessions/model/transcriptActivity";
import { ReadOnlyUnsupportedError } from "../../src/integrations/harness/core/nativeToolLimits";
import { registerBuiltinHarnesses } from "../../src/integrations/harness/core/register";
import { runHarnessTextPrompt } from "../../src/integrations/harness/core/registry";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import { truncateCodeUnits } from "../../src/shared/lib/text/truncate";
import {
  SIDE_THREAD_LIMITS,
  type SideThread,
  type SideThreadsChange,
  type SideThreadsChangeResult,
  type SideThreadsReadParams,
  type SideThreadsReadResult,
} from "../../src/shared/model/host-contracts/side-threads";
import { ChangeSignal } from "../changeSignal";
import { assertNotCrewManaged } from "../crews/crew-managed-session";
import { HostDomainAuthorizationError, HostDomainRefusalError } from "../domains/context";
import { RevisionWaits } from "../storage/revisionWait";
import type { HostStore } from "../store";
import { SideRunGuard } from "./run-guard";
import { sideQuestionRunInput } from "./run-input";
import { PhoneMessageSuggestions } from "./message-suggestion";
import type { SuggestionTarget } from "./suggestion-target";
import { acquireHostSlot, releaseHostSlot } from "./run-slots";
import { PhoneSideQuestions } from "./side-question";
import { SideThreadStore, type LiveSideThread, type StoredSideThread } from "./side-thread-store";

/** Waiting for a free place and answering together. */
export const SIDE_THREAD_DEADLINE_MS = 180_000;
/** Streamed text wakes held reads at most this often. */
const STREAM_WAKE_MS = 250;
const ERROR_CHARS = 2_000;
/** Activity kept with one answer. Past this, only the answer text is saved. */
const ACTIVITY_CHARS = 150_000;

type Run = {
  id: string;
  sessionId: string;
  threadId: string;
  /** The question being answered. */
  messageId: string;
  controller: AbortController;
  /** Ends the guard's watch over this run. */
  release: () => void;
  /** The provider and model the live blocks belong to, known when the provider starts. */
  source?: { harness: HarnessId; model: string };
  blocks: Block[];
  /** Characters received, so the live activity stays bounded. */
  received: number;
  done: Promise<void>;
};

/** Nothing was changed or sent. */
const refuse = (message: string) =>
  new HostDomainRefusalError("CONTEXT_CHANGED", "conflict", false, message);

/** The value JSON would carry: no undefined fields, and no sharing with the live run. */
const wireBlocks = (run: Run) =>
  JSON.parse(JSON.stringify(run.blocks)) as SideThreadsReadResult["live"][number]["pendingBlocks"];

/** A hash, so deleting a side question leaves no copy of its text in the receipts. */
const requestDigest = (change: SideThreadsChange) =>
  createHash("sha256").update(JSON.stringify(change)).digest("hex");

/** The turn to ask about: the named one, or the latest finished one. */
function anchorFor(
  session: Session,
  turnId: string | undefined,
): { turnId: string; endBlockId: string } | undefined {
  const turns = groupTurns(session.blocks);
  const turn = turnId
    ? turns.find((entry) => entry.some(({ id, role }) => role === "user" && id === turnId))
    : latestFinishedTurn(turns);
  const user = turn?.find((block) => block.role === "user");
  return turn && user && { turnId: user.id, endBlockId: turn[turn.length - 1]!.id };
}

/**
 * Side questions (`/btw`) of Host chats. The Host stores the threads and runs each answer as an
 * isolated read-only text prompt, built from the chat's history. It never touches the chat's
 * provider session, turns, queue or status.
 *
 * The stored row decides. A run's result is saved only while the row still names that run, so a
 * Stop, a delete or a newer run always wins over a late answer. A row that says "running"
 * without a live run was cut off and reads as interrupted.
 */
export class SideThreads {
  declare private readonly store: HostStore;
  declare private readonly run: typeof runHarnessTextPrompt;
  declare private readonly deadlineMs: number;
  private readonly threads: SideThreadStore;
  private readonly guard: SideRunGuard;
  /** Phone questions share the guard, so one close and one deletion rule cover both. */
  readonly phone: PhoneSideQuestions;
  readonly suggestions: PhoneMessageSuggestions;
  private readonly epoch = randomUUID();
  private revision = 0;
  /**
   * Per chat, in this epoch: the revision of its last change, and of each thread's last change.
   * Streamed text counts in `live` only, so it does not send the stored messages again.
   */
  private readonly revisions = new Map<
    string,
    { latest: number; stored: Map<string, number>; live: Map<string, number> }
  >();
  private readonly runs = new Map<string, Run>();
  /** Threads whose streamed text waits for the next wake-up, with their chat. */
  private readonly streamed = new Map<string, string>();
  private wake: ReturnType<typeof setTimeout> | undefined;
  private readonly signal = new ChangeSignal();
  private readonly waits = new RevisionWaits(64, this.signal);
  private closed = false;

  constructor(
    store: HostStore,
    options: {
      run?: typeof runHarnessTextPrompt;
      deadlineMs?: number;
      /** The model for message suggestions. Without it there are none. */
      suggestionTarget?: (session: Session) => Promise<SuggestionTarget | undefined>;
    } = {},
  ) {
    this.store = store;
    this.run = options.run ?? runHarnessTextPrompt;
    this.deadlineMs = options.deadlineMs ?? SIDE_THREAD_DEADLINE_MS;
    this.threads = new SideThreadStore(store);
    this.guard = new SideRunGuard(store);
    this.phone = new PhoneSideQuestions(store, this.guard, { run: options.run });
    this.suggestions = new PhoneMessageSuggestions(store, this.guard, {
      run: options.run,
      target: options.suggestionTarget ?? (async () => undefined),
    });
  }

  async read(
    params: SideThreadsReadParams,
    authorize: () => Promise<void>,
    cancelled: () => boolean = () => false,
  ): Promise<SideThreadsReadResult> {
    await this.threads.ready;
    await authorize();
    const { sessionId } = params;
    await this.requireSession(sessionId);
    const after =
      params.epoch === this.epoch && params.afterRevision !== undefined
        ? params.afterRevision
        : undefined;
    const latest = () => this.revisions.get(sessionId)?.latest ?? 0;
    if (after !== undefined && params.waitMs)
      await this.waits.wait(latest, after, params.waitMs, () => this.closed || cancelled());
    // The chat or the device's access may be gone after the wait.
    await authorize();
    await this.requireSession(sessionId);
    // Taken before the rows: a change in between comes back again, and none is missed.
    const revision = latest();
    const changes = this.revisions.get(sessionId);
    const stored = new Map(changes?.stored);
    const streamed = new Map(changes?.live);
    const ids = (await this.threads.sizes(sessionId)).map(({ id }) => id);
    const threads: SideThread[] = [];
    const live: SideThreadsReadResult["live"] = [];
    for (const id of ids) {
      if (after !== undefined && (stored.get(id) ?? 0) <= after) {
        // A run that just ended is missing here. Its end is a stored change of its own.
        const run = (streamed.get(id) ?? 0) > after ? this.runOf(sessionId, id) : undefined;
        if (run) live.push({ threadId: id, runId: run.id, pendingBlocks: wireBlocks(run) });
        continue;
      }
      const thread = await this.threads.get(sessionId, id);
      if (thread) threads.push(this.present(thread));
    }
    return { epoch: this.epoch, revision, ids, threads, live };
  }

  /** A repeated request id changes nothing again. It returns the current state. */
  async change(
    change: SideThreadsChange,
    authorize: () => Promise<void>,
  ): Promise<SideThreadsChangeResult> {
    await this.threads.ready;
    await authorize();
    const { sessionId, threadId } = change;
    let started: Run | undefined;
    let ended: string | undefined;
    let result: SideThreadsChangeResult;
    try {
      result = await this.store.transaction(async () => {
        await authorize();
        this.guard.assertOpen();
        await this.requireSession(sessionId);
        const row = await this.threads.get(sessionId, threadId);
        const current = row && this.settled(row);

        if (change.action === "delete") {
          if (row !== null) await this.threads.put(sessionId, threadId, null);
          ended = row?.runId;
          return { status: "deleted" };
        }

        if (change.action === "ask" || change.action === "retry") {
          const scope = `side-thread:${sessionId}`;
          const digest = requestDigest(change);
          if (await this.store.workspaceReceipt(scope, change.requestId, digest, { admit: true }))
            return { status: current?.status ?? "deleted" };
          // The same question under another request id was already accepted.
          if (
            change.action === "ask" &&
            current?.messages.some(({ id }) => id === change.messageId)
          )
            return { status: current.status };
          const asked = await this.asked(change, current);
          started = this.createRun(sessionId, threadId, asked.messages.at(-1)!.id);
          const next: StoredSideThread = {
            ...asked,
            status: "running",
            runId: started.id,
            updatedAt: Date.now(),
            error: undefined,
            errorCode: undefined,
          };
          await this.assertRoom(sessionId, next);
          await this.threads.put(sessionId, threadId, next);
          await this.store.saveWorkspaceReceipt(scope, change.requestId, digest, {});
          await authorize();
          // Refuses if the Host began to stop during the checks above, which undoes this
          // transaction. From here on, a shutdown, Stop or delete finds the run.
          started.release = this.guard.add(sessionId, started.controller);
          this.runs.set(started.id, started);
          return { status: "running" };
        }

        if (!current) return { status: "deleted" };
        if (change.action === "model") {
          await this.threads.put(sessionId, threadId, {
            ...current,
            model: change.model,
            modelSettings: change.modelSettings,
          });
          return { status: current.status };
        }
        if (current.status !== "running" || current.runId !== change.runId)
          return { status: current.status };
        const run = this.runs.get(change.runId);
        const answer = run && this.answer(run);
        await this.threads.put(sessionId, threadId, {
          ...current,
          status: "ready",
          runId: undefined,
          updatedAt: Date.now(),
          messages: answer ? [...current.messages, answer] : current.messages,
        });
        ended = change.runId;
        return { status: "ready" };
      }, "critical");
    } catch (error) {
      if (started) {
        this.runs.delete(started.id);
        started.release();
      }
      throw error;
    }
    if (ended) this.runs.get(ended)?.controller.abort();
    this.bump(sessionId, threadId);
    if (started) {
      const run = started;
      run.done = this.store.db.outsideScope(() => this.execute(run, authorize));
      // `execute` handles its own failures. This keeps an unexpected one from ending the Host.
      void run.done.catch((error: unknown) => console.error("Side question failed:", error));
    }
    return result;
  }

  /** Stops every run. Their rows keep "running", which reads as interrupted after the restart. */
  async close(): Promise<void> {
    this.closed = true;
    // Before anything can free a place: no waiting question, also from a phone, starts now.
    this.guard.close();
    clearTimeout(this.wake);
    this.signal.notify();
    const runs = [...this.runs.values()];
    await Promise.allSettled(runs.map((run) => run.done));
  }

  private async requireSession(sessionId: string): Promise<void> {
    if (!(await this.store.sessionAuthority(sessionId)))
      throw refuse("Session not found on this machine");
  }

  /** The thread with its new question, or with the one to answer again. */
  private async asked(
    change: Extract<SideThreadsChange, { action: "ask" | "retry" }>,
    current: StoredSideThread | null | undefined,
  ): Promise<StoredSideThread> {
    const { sessionId, threadId } = change;
    if (current === null) throw refuse("This side question was deleted.");
    if (current?.status === "running") throw refuse("This side question is still being answered.");
    const value = await this.store.session(sessionId);
    const { session } = value;
    await assertNotCrewManaged(this.store, sessionId);
    if (value.managedBy || session.managedBy || session.orchestrationLeadId || session.inboxAsk)
      throw refuse("This conversation requires its existing work owner.");

    if (change.action === "retry") {
      if (current?.status !== "error" || current.messages.at(-1)?.role !== "user")
        throw refuse("There is nothing to retry in this side question.");
      return current;
    }
    if (!change.text.trim()) throw refuse("Write a question first.");
    const now = Date.now();
    const question: BtwMessage = {
      id: change.messageId,
      role: "user",
      text: change.text,
      createdAt: now,
    };
    const selection = {
      harness: session.harness,
      ...(change.model ? { model: change.model } : {}),
      ...(change.modelSettings ? { modelSettings: change.modelSettings } : {}),
    };
    if (current) return { ...current, ...selection, messages: [...current.messages, question] };

    const anchor = anchorFor(session, change.turnId);
    if (!anchor && !change.turnId)
      throw refuse("Wait for the first answer before you ask a side question.");
    return {
      id: threadId,
      // A turn that is gone fails when it runs, so the question stays with its reason.
      turnId: anchor?.turnId ?? change.turnId!,
      sourceEndBlockId: anchor?.endBlockId ?? change.turnId!,
      createdAt: now,
      updatedAt: now,
      status: "running",
      messages: [question],
      ...selection,
    };
  }

  private async assertRoom(sessionId: string, next: StoredSideThread): Promise<void> {
    const chars = JSON.stringify(next).length;
    if (chars > SIDE_THREAD_LIMITS.threadChars)
      throw refuse("This side question is full. Start a new one.");
    const others = (await this.threads.sizes(sessionId)).filter(({ id }) => id !== next.id);
    const total = others.reduce((sum, thread) => sum + thread.chars, chars);
    if (others.length >= SIDE_THREAD_LIMITS.threads || total > SIDE_THREAD_LIMITS.sessionChars)
      throw refuse("This chat has too many side questions. Delete one first.");
  }

  private createRun(sessionId: string, threadId: string, messageId: string): Run {
    return {
      id: randomUUID(),
      sessionId,
      threadId,
      messageId,
      controller: new AbortController(),
      release: () => undefined,
      blocks: [],
      received: 0,
      done: Promise.resolve(),
    };
  }

  private async execute(run: Run, authorize: () => Promise<void>): Promise<void> {
    const { signal } = run.controller;
    const deadline = setTimeout(
      () =>
        run.controller.abort(new BtwThreadError("timedOut", "The side question took too long.")),
      this.deadlineMs,
    );
    try {
      let outcome: { text: string } | { error: unknown };
      try {
        await acquireHostSlot(signal);
        try {
          outcome = { text: await this.ask(run, authorize) };
        } finally {
          releaseHostSlot();
        }
      } catch (error) {
        outcome = {
          error:
            error instanceof ReadOnlyUnsupportedError
              ? new BtwThreadError("providerOutdated", error.message)
              : error,
        };
      }
      const reason: unknown = signal.reason;
      if (!signal.aborted) await this.finish(run, outcome);
      // Out of time or without its worktree. Anything else that ended this run (Stop, delete,
      // shutdown) already decided its result.
      else if (reason instanceof BtwThreadError && !this.closed)
        await this.finish(run, { error: reason });
    } catch (error) {
      // The row still says "running". Without its run, it reads as interrupted.
      console.error("Side question result could not be saved:", error);
    } finally {
      clearTimeout(deadline);
      this.runs.delete(run.id);
      run.release();
      this.bump(run.sessionId, run.threadId);
    }
  }

  private async ask(run: Run, authorize: () => Promise<void>): Promise<string> {
    registerBuiltinHarnesses();
    const { signal } = run.controller;
    // Read after the wait for a place, so account, folder and provider are the current ones.
    const { session } = await this.store.session(run.sessionId);
    const thread = await this.threads.get(run.sessionId, run.threadId);
    if (thread?.runId !== run.id) throw new Error("The side question was cancelled.");
    const input = await sideQuestionRunInput(session, thread);
    const prompt = buildBtwPrompt({ blocks: session.blocks, cwd: input.cwd, thread });
    run.source = { harness: input.harness, model: input.model ?? session.model };
    await assertNotCrewManaged(this.store, run.sessionId);
    await authorize();
    await this.guard.assertChat(run.sessionId, signal);
    if ((await this.threads.get(run.sessionId, run.threadId))?.runId !== run.id)
      throw new Error("The side question was cancelled.");
    // Nothing may wait between this and the provider.
    signal.throwIfAborted();
    const answer = await this.run({
      ...input,
      prompt,
      timeoutMs: this.deadlineMs,
      signal,
      onEvent: (event) => this.stream(run, event),
    });
    signal.throwIfAborted();
    const text = truncateCodeUnits(answer.trim(), SIDE_THREAD_LIMITS.answer);
    if (!text)
      throw new BtwThreadError(
        "emptyAnswer",
        `${HARNESS_TITLE[input.harness]} returned an empty side answer.`,
      );
    return text;
  }

  private stream(run: Run, event: HarnessEvent): void {
    if (run.controller.signal.aborted || !run.source) return;
    run.received += JSON.stringify(event).length;
    if (run.received > ACTIVITY_CHARS) return;
    run.blocks = applyBtwHarnessEvent(
      run.blocks,
      event,
      run.source.harness,
      run.source.model,
      run.messageId,
    );
    this.bumpLive(run);
  }

  /** The assistant message for `text`, or for what has arrived so far. Nothing if that is empty. */
  private answer(run: Run, text?: string): BtwMessage | undefined {
    const sealed = run.source
      ? sealBtwResponseBlocks(run.blocks, run.source.harness, run.source.model, run.messageId)
      : [];
    const answerText =
      text ??
      sealed
        .filter((block) => block.role === "assistant")
        .map((block) => block.text)
        .join("\n\n")
        .trim();
    if (!answerText && !sealed.length) return undefined;
    // Blocks that stopped at the limit would hide the rest of the answer.
    const complete = run.received <= ACTIVITY_CHARS;
    const blocks = complete && JSON.stringify(sealed).length <= ACTIVITY_CHARS ? sealed : undefined;
    if (!answerText && !blocks) return undefined;
    return {
      id: randomUUID(),
      role: "assistant",
      text: answerText,
      createdAt: Date.now(),
      ...(blocks?.length ? { blocks } : {}),
    };
  }

  private async finish(run: Run, outcome: { text: string } | { error: unknown }): Promise<void> {
    await this.store.transaction(async () => {
      const current = await this.threads.get(run.sessionId, run.threadId);
      if (current?.status !== "running" || current.runId !== run.id) return;
      const base = { ...current, runId: undefined, updatedAt: Date.now() };
      if ("text" in outcome) {
        const answer = this.answer(run, outcome.text);
        await this.threads.put(run.sessionId, run.threadId, {
          ...base,
          status: "ready",
          harness: run.source?.harness ?? base.harness,
          messages: answer ? [...base.messages, answer] : base.messages,
        });
        return;
      }
      const { error } = outcome;
      await this.threads.put(run.sessionId, run.threadId, {
        ...base,
        status: "error",
        errorCode: btwErrorCodeOf(error),
        // The sheet shows the code's sentence, or this text after it has been redacted.
        error:
          error instanceof HostDomainAuthorizationError
            ? undefined
            : truncateCodeUnits(
                error instanceof Error ? error.message : String(error),
                ERROR_CHARS,
              ),
      });
    }, "critical");
  }

  /** A row that says "running" without its run was cut off by a restart or a failed save. */
  private settled(thread: StoredSideThread): StoredSideThread {
    if (thread.status !== "running" || (thread.runId && this.runs.has(thread.runId))) return thread;
    return { ...thread, status: "error", errorCode: "interrupted", runId: undefined };
  }

  private present(stored: StoredSideThread): SideThread {
    const thread: LiveSideThread = this.settled(stored);
    const run = thread.runId ? this.runs.get(thread.runId) : undefined;
    return JSON.parse(
      JSON.stringify(run ? { ...thread, pendingBlocks: wireBlocks(run) } : thread),
    ) as SideThread;
  }

  private runOf(sessionId: string, threadId: string): Run | undefined {
    return [...this.runs.values()].find(
      (run) =>
        run.sessionId === sessionId && run.threadId === threadId && !run.controller.signal.aborted,
    );
  }

  private bumpLive(run: Run): void {
    // The revision moves with the wake-up, so held reads see streamed text in steps.
    this.streamed.set(run.threadId, run.sessionId);
    this.wake ??= setTimeout(() => {
      this.wake = undefined;
      const streamed = [...this.streamed];
      this.streamed.clear();
      for (const [thread, session] of streamed) this.bump(session, thread, "live");
    }, STREAM_WAKE_MS);
    this.wake.unref?.();
  }

  private bump(sessionId: string, threadId: string, change: "stored" | "live" = "stored"): void {
    const entry = this.revisions.get(sessionId) ?? {
      latest: 0,
      stored: new Map<string, number>(),
      live: new Map<string, number>(),
    };
    entry.latest = ++this.revision;
    entry[change].set(threadId, entry.latest);
    this.revisions.set(sessionId, entry);
    this.signal.notify();
  }
}
