import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";

/** How long an utterance stays open without speech on this computer. */
export const SEMANTIC_QUIET_MS = 40_000;
/** The longest utterance while speech goes on, as for a joined turn of the other modes. */
export const SEMANTIC_MAX_MS = 180_000;

/** One utterance reported by the provider's semantic turn detection. */
export type SemanticSegment<Transcript> = {
  id: string;
  epoch: number;
  startedAt: number;
  committed: boolean;
  overlapped: boolean;
  /** Set only by speech heard on this computer; without it the utterance is never accepted. */
  activate?: () => void;
  /** A final transcript that arrived while earlier utterances were unresolved. */
  transcript?: Transcript;
};

/**
 * The semantic utterances the conversation has not resolved. It waits on one at a time
 * (`active`); the owner may speak again meanwhile, so later ones queue in spoken order.
 * Only the newest can still be open (not committed), and only an open one has a deadline.
 */
export class SemanticTurns<Transcript> {
  private active?: SemanticSegment<Transcript>;
  private queue: SemanticSegment<Transcript>[] = [];
  /** Released without a turn; the provider's later events about them are ignored. */
  private dropped = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private heardAt?: number;

  constructor(private expired: (segment: SemanticSegment<Transcript>) => void) {}

  get waiting(): readonly SemanticSegment<Transcript>[] {
    return this.queue;
  }

  /** The utterance the provider is still hearing. */
  get open() {
    const newest = this.queue[this.queue.length - 1] ?? this.active;
    return newest && !newest.committed ? newest : undefined;
  }

  isActive(id: string) {
    return this.active?.id === id;
  }

  isDropped(id: unknown) {
    return typeof id === "string" && this.dropped.has(id);
  }

  /** Undefined when the provider's identity cannot be trusted: reused, or one is still open. */
  start(
    segment: Pick<SemanticSegment<Transcript>, "id" | "epoch" | "overlapped" | "activate">,
    busy: boolean,
  ) {
    const known = this.dropped.has(segment.id) || this.active?.id === segment.id;
    if (known || this.open || this.queue.some((item) => item.id === segment.id)) return;
    const added: SemanticSegment<Transcript> = {
      ...segment,
      startedAt: monotonicNow(),
      committed: false,
    };
    if (busy || this.active || this.queue.length) this.queue.push(added);
    else this.active = added;
    this.arm(added, SEMANTIC_QUIET_MS);
    return added;
  }

  /** Undefined unless `id` is the open utterance of this microphone epoch. */
  commit(id: unknown, epoch: number) {
    const open = this.open;
    if (!open || open.id !== id || open.epoch !== epoch) return;
    open.committed = true;
    clearTimeout(this.timer);
    // Speech heard so far belongs to this utterance, not to the next one.
    this.heardAt = undefined;
    return open;
  }

  /** Keeps the transcript of a committed utterance that is still queued. */
  hold(id: string, transcript: Transcript) {
    const queued = this.queue.find((item) => item.id === id && item.committed);
    if (queued) queued.transcript = transcript;
    return !!queued;
  }

  /** The active utterance was accepted or rejected. */
  settle(id: string) {
    if (this.active?.id !== id) return;
    if (!this.active.committed) clearTimeout(this.timer);
    this.active = undefined;
  }

  /** The oldest queued utterance becomes active, once nothing else is. */
  next() {
    if (this.active) return;
    this.active = this.queue.shift();
    return this.active;
  }

  /** Gives up on an open utterance. True when the conversation was waiting on it. */
  drop(segment: SemanticSegment<Transcript>) {
    clearTimeout(this.timer);
    this.dropped.add(segment.id);
    if (this.dropped.size > 32) this.dropped.delete(this.dropped.values().next().value!);
    this.queue = this.queue.filter((item) => item !== segment);
    if (this.active !== segment) return false;
    this.active = undefined;
    return true;
  }

  /** This computer's microphone hears speech now. */
  heard() {
    this.heardAt = monotonicNow();
  }

  heardWithin(ms: number) {
    return this.heardAt !== undefined && elapsedSince(this.heardAt) < ms;
  }

  /** The microphone was muted or unmuted: earlier speech proves nothing now. */
  forgetSpeech() {
    this.heardAt = undefined;
  }

  close() {
    clearTimeout(this.timer);
    this.active = undefined;
    this.queue = [];
    this.dropped.clear();
    this.heardAt = undefined;
  }

  private arm(segment: SemanticSegment<Transcript>, delay: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const left = SEMANTIC_MAX_MS - elapsedSince(segment.startedAt);
      if (left > 0 && this.heardWithin(SEMANTIC_QUIET_MS))
        this.arm(segment, Math.min(left, SEMANTIC_QUIET_MS));
      else this.expired(segment);
    }, delay);
  }
}
