import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { getVoiceApprovalPort, VOICE_TOOL_TIMEOUT_MS } from "./voiceRuntimeDeadline";

export type VoiceToolActivityEntry = {
  id: string;
  name: string;
  target: string;
  projectPath: string;
  requestId?: string;
  startedAt: number;
  elapsedMs?: number;
  state: "running" | "waiting-owner" | "returned" | "uncertain" | "failed";
  outcome?: string;
  /** Why it failed. */
  reason?: string;
};

/** Finished calls with the same key are one row: the same action, target and result. */
export function voiceActivityKey(entry: VoiceToolActivityEntry) {
  return JSON.stringify([
    entry.name,
    entry.target,
    entry.projectPath,
    entry.state,
    entry.reason ?? "",
  ]);
}

/** Observation only. Cancellation never claims to reverse an already dispatched effect. */
export class VoiceToolActivity {
  private entries: VoiceToolActivityEntry[] = [];
  private cancellations = new Map<string, () => void>();
  constructor(private changed: (entries: readonly VoiceToolActivityEntry[]) => void) {}
  private publish() {
    // This is a bounded UI history. Original receipts stay with the caller/Host;
    // evicting an old observation never authorizes retry or forgets its effect.
    const recentUnknown = new Set(
      this.entries.filter((entry) => entry.state === "uncertain").slice(-20),
    );
    const recentFinished = new Set(
      this.entries.filter((entry) => entry.state === "returned").slice(-5),
    );
    // Every different failure stays. Only the repeats of one are bounded.
    const failed = this.entries.filter((entry) => entry.state === "failed");
    const failures = new Set([
      ...failed.slice(-20),
      ...new Map(failed.map((entry) => [voiceActivityKey(entry), entry])).values(),
    ]);
    this.entries = this.entries.filter(
      (entry) =>
        entry.state === "running" ||
        entry.state === "waiting-owner" ||
        recentUnknown.has(entry) ||
        recentFinished.has(entry) ||
        failures.has(entry),
    );
    this.changed([...this.entries]);
  }
  stopWaiting(id: string) {
    this.cancellations.get(id)?.();
  }
  async run<T>(
    metadata: Pick<VoiceToolActivityEntry, "name" | "target" | "projectPath" | "requestId">,
    execute: (observing: () => boolean, waitForOwner: () => void) => Promise<T>,
  ): Promise<
    T | { status: "uncertain"; requestId?: string; observationId: string; error: string }
  > {
    const entry: VoiceToolActivityEntry = {
      ...metadata,
      id: crypto.randomUUID(),
      startedAt: monotonicNow(),
      state: "running",
    };
    this.entries.push(entry);
    let observing = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waitingForInlineReview = false;
    let stopWatching: (() => void) | undefined;
    const clearObservation = () => {
      clearTimeout(timer);
      timer = undefined;
      stopWatching?.();
      stopWatching = undefined;
      this.cancellations.delete(entry.id);
    };
    const cancelled = new Promise<{
      status: "uncertain";
      requestId?: string;
      observationId: string;
      error: string;
    }>((resolve) => {
      this.cancellations.set(entry.id, () => {
        if (!observing) return;
        observing = false;
        clearObservation();
        Object.assign(entry, { state: "uncertain", elapsedMs: elapsedSince(entry.startedAt) });
        this.publish();
        resolve({
          status: "uncertain",
          requestId: entry.requestId,
          observationId: entry.id,
          error:
            "Observation stopped. The operation may still finish. Check its result before retrying.",
        });
      });
    });
    const approval = entry.requestId ? getVoiceApprovalPort() : undefined;
    const syncWait = () => {
      if (!observing) return;
      if (waitingForInlineReview || (entry.requestId && approval?.pending(entry.requestId))) {
        clearTimeout(timer);
        timer = undefined;
        entry.state = "waiting-owner";
      } else {
        timer ??= setTimeout(() => this.stopWaiting(entry.id), VOICE_TOOL_TIMEOUT_MS);
        entry.state = "running";
      }
      this.publish();
    };
    stopWatching = approval?.subscribe(syncWait);
    syncWait();
    const work = (async () =>
      execute(
        () => observing,
        () => {
          waitingForInlineReview = true;
          syncWait();
        },
      ))()
      .then(
        (result) => {
          const value =
            result && typeof result === "object" ? (result as Record<string, unknown>) : {};
          const receiptState = typeof value.state === "string" ? value.state : value.status;
          const uncertain = ["uncertain", "unknown", "pending"].includes(String(receiptState));
          const failed =
            value.error ||
            value.hostToolsError ||
            receiptState === "failed" ||
            receiptState === "rejected";
          const reason = [value.error, value.hostToolsError].find(
            (item): item is string => typeof item === "string" && Boolean(item.trim()),
          );
          Object.assign(entry, {
            state: uncertain ? "uncertain" : failed ? "failed" : "returned",
            elapsedMs: elapsedSince(entry.startedAt),
            outcome: typeof receiptState === "string" ? receiptState : undefined,
            reason: !uncertain && reason ? truncateGraphemes(reason.trim(), 300) : undefined,
          });
          this.publish();
          return result;
        },
        (cause: unknown) => {
          // A transport failure cannot prove whether a mutation was applied.
          Object.assign(entry, { state: "uncertain", elapsedMs: elapsedSince(entry.startedAt) });
          this.publish();
          throw cause;
        },
      )
      .finally(clearObservation);
    return Promise.race([work, cancelled]);
  }
}
