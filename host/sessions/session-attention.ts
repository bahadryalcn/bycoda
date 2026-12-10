import type { HostSession } from "../../src/features/connections/model/protocol";
import { changedBlocks, type BlockChanges } from "../../src/features/sessions/model/blockChanges";
import { sessionNeedsInput, type Block } from "../../src/features/sessions/model/session";
import { HostDomainRefusalError } from "../domains/context";

export interface SessionAttentionPatch {
  unread?: boolean;
  snoozedUntil?: number | null;
  expectedRevision?: number;
}

export function sessionAttentionUpdate(current: HostSession, patch: SessionAttentionPatch) {
  const staleReadAck =
    patch.unread === false &&
    patch.snoozedUntil === undefined &&
    patch.expectedRevision !== undefined &&
    patch.expectedRevision < current.revision &&
    (current.agentActivityRevision ?? 0) <= patch.expectedRevision &&
    current.forceUnread !== true;
  if (
    patch.expectedRevision !== undefined &&
    patch.expectedRevision !== current.revision &&
    !staleReadAck
  )
    throw new HostDomainRefusalError(
      "CONTEXT_CHANGED",
      "conflict",
      false,
      "This session changed. Refresh the list and review it again.",
    );
  if (patch.unread !== undefined && typeof patch.unread !== "boolean")
    throw new Error("Invalid unread value");
  if (
    patch.snoozedUntil !== undefined &&
    patch.snoozedUntil !== null &&
    (!Number.isSafeInteger(patch.snoozedUntil) || !sessionSnoozed(patch))
  )
    throw new Error("Invalid snooze time");
  return {
    ...(patch.unread === undefined
      ? {}
      : {
          forceUnread: patch.unread,
          ...(patch.unread
            ? {}
            : {
                lastViewedAt: Date.now(),
                lastViewedRevision: staleReadAck
                  ? Math.max(current.lastViewedRevision ?? 0, patch.expectedRevision!)
                  : current.revision,
              }),
        }),
    ...(patch.snoozedUntil === undefined ? {} : { snoozedUntil: patch.snoozedUntil }),
  };
}

export function sessionAttentionSummary(value: HostSession) {
  return {
    unread: sessionUnread(value),
    lastViewedAt: value.lastViewedAt ?? 0,
    lastViewedRevision: value.lastViewedRevision ?? value.revision,
    agentActivityRevision: value.agentActivityRevision ?? 0,
    forceUnread: value.forceUnread ?? false,
    snoozedUntil: value.snoozedUntil ?? null,
  };
}

/** Revision counters explain unread, but never churn a list whose visible state is unchanged. */
export function sessionAttentionListFields<
  T extends Pick<
    HostSession,
    "lastViewedAt" | "lastViewedRevision" | "agentActivityRevision" | "forceUnread"
  >,
>(value: T) {
  const {
    lastViewedAt: _a,
    lastViewedRevision: _v,
    agentActivityRevision: _r,
    forceUnread: _f,
    ...visible
  } = value;
  return visible;
}

/** Host-owned metadata. Legacy snapshots start read; subsequent agent activity advances the revision. */
export function sessionUnread(value: HostSession): boolean {
  return (
    value.forceUnread === true ||
    (value.agentActivityRevision ?? 0) > (value.lastViewedRevision ?? value.revision)
  );
}

function changedBlockCandidates(
  input: HostSession,
  previous?: HostSession,
  changes?: BlockChanges,
  previousPositions?: ReadonlyMap<string, number>,
) {
  // Only added or changed blocks can raise activity or a new approval, so a known
  // delta is scanned instead of the whole transcript.
  const known =
    previous && (changes ?? changedBlocks(previous.session.blocks, input.session.blocks));
  let oldBlocks: Map<string, Block> | undefined;
  const oldBlock = (id: string): Block | undefined => {
    if (!previous) return undefined;
    if (previousPositions) {
      const position = previousPositions.get(id);
      return position === undefined ? undefined : previous.session.blocks[position];
    }
    return (oldBlocks ??= new Map(previous.session.blocks.map((block) => [block.id, block]))).get(
      id,
    );
  };
  const candidates = (): Iterable<Block> =>
    known
      ? [...known.values()].filter((block): block is Block => block !== null)
      : input.session.blocks;
  const anyCandidate = (test: (block: Block) => boolean) => {
    for (const block of candidates()) if (test(block)) return true;
    return false;
  };
  return { oldBlock, anyCandidate };
}

/** True when `input` introduces a question or tool approval not already open in `previous`. */
export function hasNewNeedsInput(
  input: HostSession,
  previous?: HostSession,
  changes?: BlockChanges,
  previousPositions?: ReadonlyMap<string, number>,
): boolean {
  if (!sessionNeedsInput(input.session)) return false;
  if (
    !previous ||
    !sessionNeedsInput(previous.session) ||
    input.session.pendingQuestion?.requestId !== previous.session.pendingQuestion?.requestId ||
    input.session.pendingQuestion?.occurrenceId !== previous.session.pendingQuestion?.occurrenceId
  )
    return true;
  const { oldBlock, anyCandidate } = changedBlockCandidates(
    input,
    previous,
    changes,
    previousPositions,
  );
  return anyCandidate((block) => {
    if (!block.approval || block.approval.decided) return false;
    const old = oldBlock(block.id)?.approval;
    return (
      !old ||
      !!old.decided ||
      old.occurrenceId !== block.approval.occurrenceId ||
      old.requestId !== block.approval.requestId
    );
  });
}

export function sessionAttention(
  input: HostSession,
  previous?: HostSession,
  metadataWrite = false,
  changes?: BlockChanges,
  previousPositions?: ReadonlyMap<string, number>,
) {
  const { oldBlock, anyCandidate } = changedBlockCandidates(
    input,
    previous,
    changes,
    previousPositions,
  );
  const newNeedsInput = hasNewNeedsInput(input, previous, changes, previousPositions);
  const activity =
    newNeedsInput ||
    (previous?.status === "running" && input.status !== "running") ||
    anyCandidate((block) => {
      if (block.role !== "assistant") return false;
      const old = oldBlock(block.id);
      return !old || old.text !== block.text;
    });
  const owner = previous && !metadataWrite ? previous : input;
  const fields = {
    lastViewedAt: owner.lastViewedAt ?? 0,
    lastViewedRevision: owner.lastViewedRevision ?? previous?.revision ?? 0,
    forceUnread: owner.forceUnread ?? false,
    agentActivityRevision: activity
      ? input.revision
      : (previous?.agentActivityRevision ?? input.agentActivityRevision ?? 0),
    snoozedUntil: newNeedsInput ? null : (owner.snoozedUntil ?? null),
  };
  return { ...fields, unread: sessionUnread({ ...input, ...fields }) };
}

/** Shared list rule: a deadline expiring requires no write or metadata revision. */
export function sessionSnoozed(value: { snoozedUntil?: number | null }, now = Date.now()) {
  return typeof value.snoozedUntil === "number" && value.snoozedUntil > now;
}
