import type { SessionSync } from "../../src/features/connections/model/protocol";
import {
  STREAM_APPEND_MIN_CHARS,
  type TextAppend,
} from "../../src/features/connections/model/sessionStreamDelta";

type State = {
  /** The revision the receiver holds; a delta is only compacted against it. */
  revision: number;
  ids: string[];
  /** Texts the receiver is known to hold. */
  texts: Map<string, string>;
  /** First block of a windowed stream; absent for a full-transcript stream. */
  firstId?: string;
  /** The rewind archive the receiver holds, as the memoized projection that was sent. */
  rewind: RewindArchive;
};

type RewindArchive = { history: unknown; truncated: unknown };

const rewindOf = (session: Record<string, unknown>): RewindArchive => ({
  history: session.rewindHistory,
  truncated: session.rewindHistoryTruncated,
});

/**
 * Sender-state key for one principal's tail stream of a session; ids may contain ":". A
 * stream that keeps an unchanged rewind archive (`rewindKept`) has its own state.
 */
export function tailStreamKey(principalId: string, sessionId: string, rewindKept = false): string {
  return JSON.stringify(
    rewindKept ? [principalId, sessionId, "rewindKept"] : [principalId, sessionId],
  );
}

/** The session id inside a `tailStreamKey`. */
export function tailStreamSessionId(key: string): string {
  return (JSON.parse(key) as [string, string])[1];
}

/**
 * Per-stream sender state for the compact delta form of `sessionStreamDelta.ts`.
 * A delta is compacted only when the stream's committed revision equals the
 * state's revision, so an event the hub dropped can never leave the receiver
 * with a list or a text prefix the sender assumed.
 */
export class StreamDeltaEncoder {
  private readonly states = new Map<string, State>();

  /** First block id an incremental read must keep when the stream at `revision` is windowed. */
  windowStart(key: string, revision: number | undefined): string | undefined {
    const state = this.states.get(key);
    return state && revision !== undefined && state.revision === revision
      ? state.firstId
      : undefined;
  }

  /**
   * `rewindKept`: the receiver opened the stream with `target.rewindKept`, so a delta whose
   * rewind archive is the one this stream sent last leaves it out and says so with
   * `rewindHistoryKept`. Other receivers replace the whole session metadata from each delta
   * and always get the archive.
   */
  encode(key: string, sync: SessionSync, rewindKept = false): SessionSync {
    if (sync.kind === "unchanged") return sync;
    if (sync.kind === "snapshot") {
      const blocks = sync.value.session.blocks;
      this.states.set(key, {
        revision: sync.value.revision,
        ids: blocks.map((block) => block.id),
        texts: new Map(blocks.map((block) => [block.id, block.text])),
        firstId: sync.value.history ? blocks[0]?.id : undefined,
        rewind: rewindOf(sync.value.session as unknown as Record<string, unknown>),
      });
      return sync;
    }
    const state = this.states.get(key);
    const trusted = state !== undefined && state.revision === sync.base;
    const previous = trusted ? state : undefined;
    const sameIds =
      !!previous &&
      previous.ids.length === sync.blockIds.length &&
      previous.ids.every((id, index) => id === sync.blockIds[index]);
    const appends: TextAppend[] = [];
    const blocks = sync.blocks.map((block) => {
      const known = previous?.texts.get(block.id);
      if (
        known === undefined ||
        known.length < STREAM_APPEND_MIN_CHARS ||
        !block.text.startsWith(known)
      )
        return block;
      appends.push({
        id: block.id,
        baseLength: known.length,
        text: block.text.slice(known.length),
      });
      return { ...block, text: "" };
    });
    const texts = previous?.texts ?? new Map<string, string>();
    if (!sameIds) {
      const kept = new Set(sync.blockIds);
      for (const id of texts.keys()) if (!kept.has(id)) texts.delete(id);
    }
    for (const block of sync.blocks) texts.set(block.id, block.text);
    const session = sync.value.session as unknown as Record<string, unknown>;
    const rewind = rewindOf(session);
    // The projection is memoized per archive, so identity means the archive did not change.
    const rewindKeptNow =
      rewindKept &&
      !!previous &&
      previous.rewind.history === rewind.history &&
      previous.rewind.truncated === rewind.truncated;
    this.states.set(key, {
      revision: sync.value.revision,
      ids: sync.blockIds,
      texts,
      firstId: previous ? previous.firstId : sync.partial ? sync.blockIds[0] : undefined,
      rewind,
    });
    const { blockIds, ...rest } = sync;
    let value = sync.value;
    if (rewindKeptNow) {
      const {
        rewindHistory: _history,
        rewindHistoryTruncated: _truncated,
        ...kept
      } = sync.value.session;
      value = { ...sync.value, session: kept } as typeof value;
    }
    return {
      ...rest,
      value,
      ...(sameIds ? {} : { blockIds }),
      blocks,
      ...(appends.length ? { textAppends: appends } : {}),
      ...(rewindKeptNow ? { rewindHistoryKept: true } : {}),
    } as unknown as SessionSync;
  }

  /** Forget streams whose key the caller no longer needs. */
  retain(keep: (key: string) => boolean): void {
    for (const key of this.states.keys()) if (!keep(key)) this.states.delete(key);
  }
}
