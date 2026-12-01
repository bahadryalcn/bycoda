import { BtwThreadError } from "../../src/features/sessions/model/btwError";
import type { Session } from "../../src/features/sessions/model/session";
import { HostDomainRefusalError } from "../domains/context";
import type { SessionChangeVersions } from "../storage/session-change-versions";

/** How soon a run notices that its chat's worktree was removed while the chat stays. */
const WORKTREE_CHECK_MS = 500;

export type SideRunStore = {
  session(id: string): Promise<{ session: Session }>;
  subscribeChanges(listener: () => void): () => void;
  versions: Pick<SessionChangeVersions, "subscribeRetired">;
  db: { outsideScope<T>(work: () => T): T };
};

const worktreeRemoved = () =>
  new BtwThreadError(
    "workingDirectoryRequired",
    "A project working directory is required for this question.",
  );

/**
 * Every side question of one Host, from desktops and phones, from before it waits for a free
 * place until it ends. Shutdown, a deleted chat and a removed worktree end runs only here, so
 * both kinds follow the same rules. A dropped connection ends nothing.
 *
 * An aborted run's `signal.reason` says why. Only a `BtwThreadError` is a result to show.
 */
export class SideRunGuard {
  private readonly store: SideRunStore;
  private readonly runs = new Map<AbortController, string>();
  private readonly unsubscribe: (() => void)[];
  private worktreeCheck: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(store: SideRunStore) {
    this.store = store;
    this.unsubscribe = [
      // Runs in the same step as the commit, for every way to delete a chat.
      store.versions.subscribeRetired((id) =>
        this.end(id, () => new Error("This conversation was deleted.")),
      ),
      store.subscribeChanges(() => this.scheduleWorktreeCheck()),
    ];
  }

  /** Nothing was started. */
  assertOpen(): void {
    if (this.closed)
      throw new HostDomainRefusalError(
        "CONTEXT_CHANGED",
        "conflict",
        false,
        "This Host is stopping. Try again after it restarts.",
      );
  }

  /** Watches a run until the returned function is called. Refuses while the Host stops. */
  add(sessionId: string, controller: AbortController): () => void {
    this.assertOpen();
    this.runs.set(controller, sessionId);
    return () => {
      this.runs.delete(controller);
    };
  }

  /**
   * Refuses a chat that is gone. A deletion from here on aborts `signal`, so check the signal
   * after the last wait and start the provider right after that.
   */
  async assertChat(sessionId: string, signal: AbortSignal): Promise<void> {
    const { session } = await this.store.session(sessionId);
    signal.throwIfAborted();
    if (session.worktreeRemoved) throw worktreeRemoved();
  }

  /** Aborts every run at once, before any of them can free its place for a waiting one. */
  close(): void {
    this.closed = true;
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
    clearTimeout(this.worktreeCheck);
    for (const controller of Array.from(this.runs.keys()))
      controller.abort(new Error("This Host stopped before it finished the side question."));
  }

  private end(sessionId: string, reason: () => Error): void {
    for (const [controller, id] of Array.from(this.runs))
      if (id === sessionId) controller.abort(reason());
  }

  private scheduleWorktreeCheck(): void {
    if (this.closed || this.worktreeCheck || !this.runs.size) return;
    this.worktreeCheck = setTimeout(() => {
      this.worktreeCheck = undefined;
      void this.store.db
        .outsideScope(() => this.stopRemovedWorktrees())
        .catch((error: unknown) => console.warn("Side question check failed:", error));
    }, WORKTREE_CHECK_MS);
    this.worktreeCheck.unref?.();
  }

  private async stopRemovedWorktrees(): Promise<void> {
    for (const [controller, id] of Array.from(this.runs)) {
      if (controller.signal.aborted) continue;
      try {
        if ((await this.store.session(id)).session.worktreeRemoved) this.end(id, worktreeRemoved);
      } catch (error) {
        // A chat that was deleted meanwhile has already ended its run.
        if (!controller.signal.aborted) console.warn("Side question check failed:", error);
      }
    }
  }
}
