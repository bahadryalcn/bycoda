import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
import { newRequestId } from "../../../shared/lib/id/requestId";
import {
  SIDE_THREADS_RPC,
  SIDE_THREAD_LIMITS,
  type SideThread,
  type SideThreadsChange,
  type SideThreadsChangeResult,
  type SideThreadsReadResult,
} from "../../../shared/model/host-contracts/side-threads";
import type { Block } from "../../sessions";
import { classifyCommandFailure } from "./remoteCommandRetry";

type Ask = Extract<SideThreadsChange, { action: "ask" }>;
type Retry = Extract<SideThreadsChange, { action: "retry" }>;

/** It never left this device, so its request id, also one with an unknown result, stays valid. */
class NotSentError extends Error {
  readonly delivery = "not-sent";
}

/** A question the Host has not shown yet: on its way, or failed with its reason. */
type UnsentQuestion = { request: Ask; createdAt: number; error?: string };

/** A side question as the sheet shows it. `turnId` may be outside the loaded part of the chat. */
export type SideQuestionThread = NonNullable<Block["btwThreads"]>[number] & { turnId?: string };

export type SideQuestionPorts = {
  request<T>(method: string, params: unknown): Promise<T>;
  /** Why the usage budgets stop a new answer, or nothing. */
  budgetBlock(): Promise<string | undefined>;
  /** Shows why a retry, stop, delete or model change did not work. */
  notify(message: string): void;
};

const READ_RETRY_MS = 3_000;
/** How often an unconfirmed Stop reads the Host by itself. Later reads still send it. */
const STOP_READ_TRIES = 5;
const STORAGE_PREFIX = "bycoda.sideQuestions.v1:";

const unconfirmedStop = () =>
  t("The Host has not confirmed the stop yet. The answer may still be running.");

function loadUnsent(key: string): UnsentQuestion[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(saved)) return [];
    const schema = SIDE_THREADS_RPC["sessions.sideThreads.change"].params;
    return saved.flatMap((entry: Partial<UnsentQuestion> | null): UnsentQuestion[] => {
      const request = schema.safeParse(entry?.request);
      if (!request.success || request.data.action !== "ask") return [];
      return [
        {
          request: request.data,
          createdAt: Number(entry?.createdAt) || Date.now(),
          // The app closed while it was on its way. Retry repeats the same request.
          error: typeof entry?.error === "string" ? entry.error : "",
        },
      ];
    });
  } catch {
    return [];
  }
}

/**
 * The side questions of one Host chat. The Host's threads are the truth. On top of them this
 * keeps each question the Host has not shown yet, also across an app restart, so a failure never
 * loses the owner's text. Retry repeats the same request unless the Host is known not to have
 * run it, and the Host runs each request id once.
 */
export class SideQuestions {
  private readonly key: string;
  private readonly sessionId: string;
  /** One per shown pane of this chat. The newest one is used. */
  private connected: SideQuestionPorts[] = [];
  private epoch: string | undefined;
  private revision: number | undefined;
  private host = new Map<string, SideThread>();
  /** One per side question: a thread takes no new question before its last one is settled. */
  private readonly unsent: Map<string, UnsentQuestion>;
  private readonly sending = new Set<string>();
  /**
   * Retries that are on their way, or whose result is unknown. `updatedAt` is the thread's when
   * the retry was made. Once it changes, that retry has run and the next one needs a new id.
   */
  private readonly retries = new Map<
    string,
    { requestId: string; sending: boolean; updatedAt: number }
  >();
  private readonly stops = new Set<string>();
  /** Stops of questions that may be running, until a read shows whether they are. */
  private readonly unconfirmed = new Set<string>();
  /** How often the last pane closed or went offline. What waited through one is not sent. */
  private closures = 0;
  private readonly deleted = new Set<string>();
  private changes: Promise<unknown> = Promise.resolve();
  private reading: Promise<boolean> | undefined;
  private readAgain = false;
  private following = false;
  private readonly listeners = new Set<() => void>();
  private view: SideQuestionThread[] = [];

  constructor(environmentId: string, sessionId: string) {
    this.sessionId = sessionId;
    this.key = `${STORAGE_PREFIX}${environmentId}:${sessionId}`;
    this.unsent = new Map(
      loadUnsent(this.key).map((entry) => [entry.request.threadId, entry] as const),
    );
    this.publish();
  }

  private get ports(): SideQuestionPorts | undefined {
    return this.connected[this.connected.length - 1];
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.view;

  /** Reads the Host's threads, and follows answers until the returned function runs. */
  connect(ports: SideQuestionPorts): () => void {
    this.connected = [...this.connected, ports];
    this.refresh();
    return () => {
      this.connected = this.connected.filter((entry) => entry !== ports);
      // Not at once: a pane that only moves connects again in the same step.
      if (!this.connected.length)
        queueMicrotask(() => {
          if (!this.connected.length) this.closures += 1;
        });
    };
  }

  /** Also called when the sheet opens, because another device may have changed something. */
  refresh = (): void => {
    void this.read().then(() => this.follow());
  };

  /** The chat was deleted. A late answer finds nothing left to save. */
  forget(): void {
    this.connected = [];
    this.host.clear();
    this.unsent.clear();
    this.retries.clear();
    this.stops.clear();
    this.unconfirmed.clear();
    this.save();
  }

  ask(
    threadId: string,
    messageId: string,
    text: string,
    options: Pick<Ask, "turnId" | "model" | "modelSettings">,
  ): boolean {
    const question = text.trim();
    if (!this.ports || !question || this.deleted.has(threadId) || this.unsent.has(threadId))
      return false;
    if (this.host.get(threadId)?.status === "running" || this.retries.get(threadId)?.sending)
      return false;
    if (question.length > SIDE_THREAD_LIMITS.text) {
      this.ports.notify(t("This side question is too long. Shorten it and try again."));
      return false;
    }
    // Its last answer may still be running. Only Retry gives up that Stop.
    if (this.unconfirmed.has(threadId)) {
      this.ports.notify(unconfirmedStop());
      this.refresh();
      return false;
    }
    this.stops.delete(threadId);
    this.retries.delete(threadId);
    const { turnId, model, modelSettings } = options;
    this.unsent.set(threadId, {
      request: {
        action: "ask",
        sessionId: this.sessionId,
        threadId,
        requestId: newRequestId(),
        messageId,
        text: question,
        ...(turnId ? { turnId } : {}),
        ...(model ? { model } : {}),
        ...(modelSettings ? { modelSettings } : {}),
      },
      createdAt: Date.now(),
    });
    this.send(threadId);
    return true;
  }

  retry(threadId: string): void {
    if (this.unsent.has(threadId)) {
      if (this.sending.has(threadId)) return;
      this.dropStop(threadId);
      this.send(threadId);
      return;
    }
    const known = this.retries.get(threadId);
    const thread = this.host.get(threadId);
    if (known?.sending || thread?.status !== "error") return;
    const { updatedAt } = thread;
    this.dropStop(threadId);
    // An earlier try with an unknown result is repeated, so the question is answered once.
    const requestId = known?.requestId ?? newRequestId();
    this.retries.set(threadId, { requestId, sending: true, updatedAt });
    this.publish();
    void this.sendInOrder({
      action: "retry",
      sessionId: this.sessionId,
      threadId,
      requestId,
    }).then(
      async () => {
        // Until a read shows it, a Retry repeats this request instead of starting another run.
        if (await this.read()) this.retries.delete(threadId);
        else {
          this.retries.set(threadId, { requestId, sending: false, updatedAt });
          this.keepStop(threadId);
        }
        this.sendStops();
        this.publish();
        this.follow();
      },
      async (error: unknown) => {
        const notSent = error instanceof NotSentError;
        await this.confirmStop(threadId);
        const changed = this.host.get(threadId)?.updatedAt !== updatedAt;
        if (!changed && (notSent || classifyCommandFailure(error) === "uncertain"))
          this.retries.set(threadId, { requestId, sending: false, updatedAt });
        else this.retries.delete(threadId);
        // The owner ended it, so there is nothing to report. The failed question is still there.
        if (notSent) this.publish();
        else this.failed(error);
        this.follow();
      },
    );
  }

  /**
   * A question that has not left yet is not sent, and its text stays. One that has left is
   * stopped as soon as the Host shows its run.
   */
  stop(threadId: string): void {
    this.stops.add(threadId);
    this.sendStops();
  }

  delete(threadId: string): void {
    const unsent = this.unsent.get(threadId);
    this.deleted.add(threadId);
    this.publish();
    // The Host is always told: a question with an unknown result may still arrive there.
    void this.inOrder((ports) =>
      this.change(ports, { action: "delete", sessionId: this.sessionId, threadId }),
    ).then(
      () => {
        if (this.unsent.get(threadId) === unsent) this.unsent.delete(threadId);
        this.host.delete(threadId);
        this.retries.delete(threadId);
        this.dropStop(threadId);
        this.save();
        this.publish();
      },
      (error: unknown) => {
        this.deleted.delete(threadId);
        this.failed(error);
      },
    );
  }

  changeModel(threadId: string, model: string, modelSettings: Record<string, string>): void {
    const thread = this.host.get(threadId);
    if (!thread || !model) return;
    this.host.set(threadId, { ...thread, model, modelSettings });
    this.publish();
    void this.inOrder((ports) =>
      this.change(ports, {
        action: "model",
        sessionId: this.sessionId,
        threadId,
        model,
        modelSettings,
      }),
    ).then(
      () => this.refresh(),
      (error: unknown) => this.failed(error, true),
    );
  }

  private send(threadId: string): void {
    const entry = this.unsent.get(threadId);
    if (!entry) return;
    entry.error = undefined;
    this.sending.add(threadId);
    this.save();
    this.publish();
    void this.sendInOrder(entry.request)
      .then(
        async () => {
          // Kept until the Host's own copy has arrived, so the question never disappears.
          if (!(await this.read())) {
            this.keepStop(threadId);
            return;
          }
          if (this.unsent.get(threadId) === entry) this.unsent.delete(threadId);
        },
        async (error: unknown) => {
          const notSent = error instanceof NotSentError;
          await this.confirmStop(threadId);
          entry.error = errorText(error);
          // A refused request gets a new id. An unsent or unknown one is repeated as it is.
          if (!notSent && classifyCommandFailure(error) !== "uncertain")
            entry.request = { ...entry.request, requestId: newRequestId() };
        },
      )
      .finally(() => {
        this.sending.delete(threadId);
        this.save();
        this.sendStops();
        this.publish();
        this.follow();
      });
  }

  private dropStop(threadId: string): void {
    this.stops.delete(threadId);
    this.unconfirmed.delete(threadId);
  }

  /** The Host may be answering, but it could not be read. A Stop waits for the next good read. */
  private keepStop(threadId: string): void {
    if (this.stops.has(threadId)) this.unconfirmed.add(threadId);
  }

  /** After a failed send: this or an earlier try may be running, and `apply` stops it then. */
  private async confirmStop(threadId: string): Promise<void> {
    if (!this.stops.has(threadId)) return;
    if (await this.read()) this.dropStop(threadId);
    else this.keepStop(threadId);
  }

  private sendStops(): void {
    for (const threadId of this.stops) {
      const thread = this.host.get(threadId);
      const runId = thread?.status === "running" ? thread.runId : undefined;
      if (!runId) {
        // Nothing runs and nothing is on its way, so there is nothing left to stop.
        if (
          !this.sending.has(threadId) &&
          !this.retries.get(threadId)?.sending &&
          !this.unconfirmed.has(threadId)
        )
          this.stops.delete(threadId);
        continue;
      }
      this.dropStop(threadId);
      void this.inOrder((ports) =>
        this.change(ports, { action: "stop", sessionId: this.sessionId, threadId, runId }),
      ).then(
        () => this.refresh(),
        (error: unknown) => this.failed(error, true),
      );
    }
  }

  private failed(error: unknown, reread = false): void {
    this.ports?.notify(errorText(error));
    this.publish();
    if (!reread) return;
    // The local copy may be ahead of the Host, so take all of the Host's threads again.
    this.epoch = undefined;
    this.refresh();
  }

  private change(ports: SideQuestionPorts, change: SideThreadsChange) {
    return ports.request<SideThreadsChangeResult>("sessions.sideThreads.change", change);
  }

  /** Every question and retry, the only changes that can cost money, leaves here. */
  private sendInOrder(request: Ask | Retry): Promise<SideThreadsChangeResult> {
    const { closures } = this;
    return this.inOrder(async (first) => {
      const blocked = await first.budgetBlock();
      if (blocked) throw Object.assign(new Error(blocked), { delivery: "not-sent" });
      // It waited for its turn and the budgets. Nothing may wait between this and the request.
      const { ports } = this;
      const { threadId } = request;
      if (
        !ports ||
        closures !== this.closures ||
        this.stops.has(threadId) ||
        this.deleted.has(threadId)
      )
        throw new NotSentError(t("This side question was not sent."));
      return this.change(ports, request);
    });
  }

  /** Changes reach the Host one at a time, in the order the owner made them. */
  private inOrder<T>(run: (ports: SideQuestionPorts) => Promise<T>): Promise<T> {
    const next = this.changes.then(() => {
      if (!this.ports) throw new NotSentError(t("This machine is not connected."));
      return run(this.ports);
    });
    this.changes = next.catch(() => undefined);
    return next;
  }

  /** One read at a time. A caller that joins one gets another read, so it sees its own change. */
  private read(waitMs = 0): Promise<boolean> {
    if (this.reading) {
      this.readAgain = true;
      return this.reading;
    }
    const run = async () => {
      let ok = false;
      do {
        this.readAgain = false;
        ok = await this.readOnce(waitMs);
        waitMs = 0;
      } while (this.readAgain);
      return ok;
    };
    this.reading = run().finally(() => {
      this.reading = undefined;
    });
    return this.reading;
  }

  private async readOnce(waitMs: number): Promise<boolean> {
    const { ports } = this;
    if (!ports) return false;
    try {
      const result = await ports.request<SideThreadsReadResult>("sessions.sideThreads.read", {
        sessionId: this.sessionId,
        ...(this.epoch !== undefined && this.revision !== undefined
          ? { epoch: this.epoch, afterRevision: this.revision, ...(waitMs ? { waitMs } : {}) }
          : {}),
      });
      this.apply(result);
      return true;
    } catch (error) {
      console.warn("Reading side questions failed:", error);
      return false;
    }
  }

  private apply(result: SideThreadsReadResult): void {
    const changed = new Map(result.threads.map((thread) => [thread.id, thread] as const));
    const live = new Map(result.live.map((update) => [update.threadId, update] as const));
    const host = new Map<string, SideThread>();
    for (const id of result.ids) {
      const thread = changed.get(id) ?? this.host.get(id);
      if (!thread) continue;
      const update = live.get(id);
      // Only the live answer moved. The messages this client already has stay.
      host.set(
        id,
        update?.runId && update.runId === thread.runId
          ? { ...thread, pendingBlocks: update.pendingBlocks }
          : thread,
      );
    }
    this.host = host;
    this.epoch = result.epoch;
    this.revision = result.revision;
    for (const [threadId, { request }] of this.unsent)
      if (host.get(threadId)?.messages.some(({ id }) => id === request.messageId))
        this.unsent.delete(threadId);
    for (const [threadId, retry] of this.retries)
      if (!retry.sending && host.get(threadId)?.updatedAt !== retry.updatedAt)
        this.retries.delete(threadId);
    this.save();
    this.unconfirmed.clear();
    this.sendStops();
    this.publish();
  }

  /**
   * Streams running answers with held reads. Nothing is read while nothing runs, except a few
   * times for a Stop that is not confirmed.
   */
  private follow(): void {
    if (this.following) return;
    this.following = true;
    const run = async () => {
      let tries = 0;
      while (this.ports) {
        const stopping = this.unconfirmed.size > 0;
        if (
          ![...this.host.values()].some(({ status }) => status === "running") &&
          !(stopping && tries++ < STOP_READ_TRIES)
        )
          break;
        if (!(await this.read(stopping ? 0 : SIDE_THREAD_LIMITS.waitMs)))
          await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS));
      }
    };
    void run()
      .catch((error: unknown) => console.warn("Following side questions failed:", error))
      .finally(() => {
        this.following = false;
      });
  }

  private save(): void {
    try {
      if (this.unsent.size)
        localStorage.setItem(this.key, JSON.stringify([...this.unsent.values()]));
      else localStorage.removeItem(this.key);
    } catch (error) {
      // Still shown and kept in memory. Only an app restart would lose it.
      console.warn("Unsent side questions could not be saved:", error);
    }
  }

  private publish(): void {
    const threads = new Map<string, SideQuestionThread>();
    for (const thread of this.host.values()) {
      const retrying = this.retries.get(thread.id)?.sending;
      threads.set(thread.id, {
        ...(thread as unknown as SideQuestionThread),
        ...(retrying ? { status: "running", error: undefined, errorCode: undefined } : {}),
        ...(this.unconfirmed.has(thread.id) && thread.status !== "running"
          ? { status: "error", error: unconfirmedStop(), errorCode: undefined }
          : {}),
      });
    }
    for (const [threadId, { request, createdAt, error }] of this.unsent) {
      const base = threads.get(threadId);
      threads.set(threadId, {
        id: threadId,
        sourceEndBlockId: request.turnId ?? "",
        createdAt,
        ...(request.turnId ? { turnId: request.turnId } : {}),
        ...base,
        model: request.model ?? base?.model,
        modelSettings: request.modelSettings ?? base?.modelSettings,
        updatedAt: createdAt,
        status: this.sending.has(threadId) ? "running" : "error",
        error: this.unconfirmed.has(threadId) ? unconfirmedStop() : error,
        errorCode: undefined,
        messages: [
          ...(base?.messages ?? []),
          { id: request.messageId, role: "user", text: request.text, createdAt },
        ],
      });
    }
    for (const threadId of this.deleted) threads.delete(threadId);
    this.view = [...threads.values()].sort((a, b) => a.createdAt - b.createdAt);
    for (const listener of this.listeners) listener();
  }
}

const askedListeners = new Set<(paneSessionId: string) => void>();

/**
 * Called with the session id of the pane where the owner asked a side question. Such a question
 * starts no turn, so nothing else tells the app that this chat is in use.
 */
export function subscribeSideQuestionAsked(listener: (paneSessionId: string) => void): () => void {
  askedListeners.add(listener);
  return () => {
    askedListeners.delete(listener);
  };
}

export function sideQuestionAsked(paneSessionId: string): void {
  for (const listener of askedListeners) listener(paneSessionId);
}

const chats = new Map<string, SideQuestions>();

/** Shared by every pane of one chat, and kept while the app runs. */
export function sideQuestionsFor(environmentId: string, sessionId: string): SideQuestions {
  const key = `${environmentId}:${sessionId}`;
  const chat = chats.get(key) ?? new SideQuestions(environmentId, sessionId);
  chats.set(key, chat);
  return chat;
}

/** The conversations that this successful request deleted on its Host. */
function deletedSessionIds(method: string, params: unknown, result: unknown): unknown[] {
  if (method === "sessions.delete")
    return [(params as { sessionId?: unknown } | null | undefined)?.sessionId];
  // The Host deletes the worktree's conversations itself, without a `sessions.delete` from here.
  if (
    method === "git.worktreeRemove" &&
    (params as { keepSessions?: unknown } | null | undefined)?.keepSessions === false
  ) {
    const ids = (result as { sessionIds?: unknown } | null | undefined)?.sessionIds;
    return Array.isArray(ids) ? ids : [];
  }
  return [];
}

/** Drops the side questions of the conversations a successful request deleted. */
export function forgetDeletedSideQuestions(
  environmentId: string | undefined,
  method: string,
  params: unknown,
  result?: unknown,
): void {
  if (!environmentId) return;
  for (const sessionId of deletedSessionIds(method, params, result)) {
    if (typeof sessionId !== "string") continue;
    // Also clears text that was saved earlier, when no pane has opened this chat since the start.
    sideQuestionsFor(environmentId, sessionId).forget();
    chats.delete(`${environmentId}:${sessionId}`);
  }
}
