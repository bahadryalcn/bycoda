import type { Block } from "../../sessions";
import { registerStreamingBlockUpdate } from "../../sessions/public/stableBlocks";
import type { HostSession } from "./protocol";

type Listener = () => void;
type TranscriptProjection = (blocks: Block[]) => Block[];
const unchangedTranscript: TranscriptProjection = (blocks) => blocks;

export type RemoteTranscriptSource = {
  subscribe: (listener: Listener) => () => void;
  getSnapshot: () => TranscriptProjection;
};

function equalFields<T extends object>(left: T, right: T, ignored: readonly (keyof T)[]) {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)] as (keyof T)[]);
  for (const key of ignored) keys.delete(key);
  for (const key of keys) {
    const a = left[key];
    const b = right[key];
    if (Object.is(a, b)) continue;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    if (JSON.stringify(a) !== JSON.stringify(b)) return false;
  }
  return true;
}

/** Only streamed words and the Host's stream bookkeeping can bypass the pane. */
function streamedBlocks(before: HostSession, next: HostSession, previous: Block[] | undefined) {
  if (
    before.status !== "running" ||
    !equalFields(before, next, [
      "session",
      "revision",
      "blockRevisions",
      "updatedAt",
      "lastActivityAt",
      "runActivity",
      "agentActivityRevision",
      "history",
    ]) ||
    before.runActivity?.runId !== next.runActivity?.runId ||
    before.history?.before !== next.history?.before ||
    before.history?.totalBlocks !== next.history?.totalBlocks ||
    !equalFields(before.session, next.session, ["blocks"])
  )
    return undefined;

  const previousBlocks = before.session.blocks;
  const nextBlocks = next.session.blocks;
  if (previousBlocks.length !== nextBlocks.length) return undefined;

  const changed = new Map<Block, Block>();
  let unchanged = previous?.length === nextBlocks.length;
  for (let index = 0; index < previousBlocks.length; index++) {
    const a = previousBlocks[index];
    const b = nextBlocks[index];
    if (unchanged && previous?.[index] !== b) unchanged = false;
    if (a === b) continue;
    if (
      !a.streaming ||
      (a.role !== "assistant" && a.role !== "reasoning") ||
      !equalFields(a, b, ["text"])
    )
      return undefined;
    changed.set(a, b);
  }
  return { changed, unchanged };
}

function immediate(before: HostSession | undefined, next: HostSession, changed: readonly Block[]) {
  return (
    !before ||
    before.status !== next.status ||
    before.runId !== next.runId ||
    before.sourceEpoch !== next.sourceEpoch ||
    before.authorityGeneration !== next.authorityGeneration ||
    before.session.retryMessage !== next.session.retryMessage ||
    before.session.retryAt !== next.session.retryAt ||
    (!before.session.usageLimit && !!next.session.usageLimit) ||
    changed.some((block) => block.notice === "error")
  );
}

/** One revision cursor for transport and commands, two projections for rendering. */
export class RemoteSessionStream {
  #current: HostSession | undefined;
  #pane: HostSession | undefined;
  #project: TranscriptProjection = unchangedTranscript;
  #paneListeners = new Set<Listener>();
  #transcriptListeners = new Set<Listener>();
  #frame: number | undefined;
  #pending: { next: HostSession; publish: (next: HostSession) => boolean } | undefined;
  #actionSnapshot: HostSession | undefined;
  #projected: { project: TranscriptProjection; input: Block[]; output: Block[] } | undefined;

  constructor(initial: HostSession | undefined) {
    this.#current = this.#pane = this.#actionSnapshot = initial;
  }

  get current() {
    return this.#current;
  }

  getPane = () => this.#pane;

  subscribePane = (listener: Listener) => {
    this.#paneListeners.add(listener);
    return () => this.#paneListeners.delete(listener);
  };

  transcript: RemoteTranscriptSource = {
    getSnapshot: () => this.#project,
    subscribe: (listener) => {
      this.#transcriptListeners.add(listener);
      return () => this.#transcriptListeners.delete(listener);
    },
  };

  /** A committed pane may use a newer cursor only when its controls still describe it. */
  actionSnapshot(pane: HostSession | undefined) {
    return pane && pane === this.#pane && this.#actionSnapshot === this.#current
      ? this.#actionSnapshot
      : undefined;
  }

  stage(next: HostSession, changed: readonly Block[], publish: (next: HostSession) => boolean) {
    const urgent = immediate(this.#current, next, changed);
    this.#current = next;
    this.#pending = { next, publish };
    if (urgent) this.flush();
    else this.#frame ??= requestAnimationFrame(this.flush);
  }

  flush = () => {
    const pending = this.#pending;
    this.cancel();
    if (!pending || pending.next !== this.#current || !pending.publish(pending.next)) return;
    this.commit(pending.next);
  };

  /** The HTTP reader and stream both publish through the same pane projection. */
  commit(next: HostSession | undefined) {
    this.cancel();
    if (!this.#pane || !next) {
      this.replace(next);
      return;
    }
    const update = streamedBlocks(this.#pane, next, this.#actionSnapshot?.session.blocks);
    if (!update) {
      this.replace(next);
      return;
    }
    this.#current = this.#actionSnapshot = next;
    if (update.unchanged) return;
    this.#setTranscript(
      update.changed.size
        ? this.#streamedProjection(update.changed, this.#pane.session.blocks, next.session.blocks)
        : unchangedTranscript,
    );
  }

  /**
   * One output per input array, so a re-render without new text keeps its array, and a frame
   * that changed one streamed block records the lineage the transcript's streaming caches read.
   */
  #streamedProjection(
    changed: Map<Block, Block>,
    pane: Block[],
    live: Block[],
  ): TranscriptProjection {
    const project: TranscriptProjection = (blocks) => {
      const memo = this.#projected;
      if (memo?.project === project && memo.input === blocks) return memo.output;
      // The array the transcript received for this input on the previous frame.
      const previous = memo?.input === blocks ? memo.output : blocks;
      // Direct views already have the exact immutable result. A view with drafts
      // or reordered history can locate a lone replacement by object identity.
      let output: Block[];
      if (blocks === pane) output = live;
      else if (changed.size === 1) {
        const [source, replacement] = changed.entries().next().value!;
        output = blocks;
        for (let at = blocks.indexOf(source); at >= 0; at = blocks.indexOf(source, at + 1)) {
          if (output === blocks) output = blocks.slice();
          output[at] = replacement;
        }
      } else output = blocks.map((block) => changed.get(block) ?? block);
      let index = -1;
      let differences = 0;
      for (let at = 0; at < output.length && differences < 2; at++)
        if (output[at] !== previous[at]) {
          index = at;
          differences++;
        }
      if (!differences) output = previous;
      else if (differences === 1) registerStreamingBlockUpdate(previous, output, index, "text");
      this.#projected = { project, input: blocks, output };
      return output;
    };
    return project;
  }

  cancel() {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
    this.#pending = undefined;
  }

  /** Preserve the last visible transcript while a fresh authority read is pending. */
  invalidate() {
    this.cancel();
    this.#current = this.#actionSnapshot = undefined;
  }

  replace = (next: HostSession | undefined) => {
    const pending = this.#pending;
    this.cancel();
    // The replacement supplies the pane projection. Publish the accepted stream revision first.
    if (pending && pending.next === this.#current) pending.publish(pending.next);
    this.#current = this.#actionSnapshot = next;
    if (next === this.#pane && this.#project === unchangedTranscript) return;
    this.#pane = next;
    this.#setTranscript(unchangedTranscript);
    for (const listener of this.#paneListeners) listener();
  };

  #setTranscript(project: TranscriptProjection) {
    if (project === unchangedTranscript) this.#projected = undefined;
    if (this.#project === project) return;
    this.#project = project;
    for (const listener of this.#transcriptListeners) listener();
  }
}
