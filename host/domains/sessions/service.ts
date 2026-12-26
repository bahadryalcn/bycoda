import {
  assertDomainAuthority as assertSessionAuthority,
  type HostDomainContext as SessionDomainContext,
} from "../context";
import { SessionReadError } from "./read-errors";
export {
  assertDomainAuthority as assertSessionAuthority,
  type HostDomainContext as SessionDomainContext,
} from "../context";

/** Structural projections preserve feature-owned payloads without importing UI models. */
export interface ReadBlock {
  id: string;
  role: string;
  text: string;
  draft?: boolean;
  durationMs?: number;
  approval?: { decided?: unknown };
  inlineVisual?: unknown;
}
export interface ReadView {
  revision: number;
  sourceEpoch?: string;
  status: "idle" | "running" | "interrupted";
  session: { blocks: ReadBlock[] };
  /** The session revision each block last changed at; absent when it is not tracked. */
  blockRevisions?: Record<string, number>;
}
export interface ReadDelta {
  revision: number;
  sourceEpoch?: string;
  status: "idle" | "running" | "interrupted";
  head?: { count: number; chain: string };
  session: object;
}
export type ReadSync<View, Delta, Block> =
  | { kind: "unchanged"; revision: number; sourceEpoch?: string }
  | { kind: "snapshot"; value: View; sourceEpoch?: string }
  | {
      kind: "delta";
      sourceEpoch?: string;
      partial?: true;
      base: number;
      value: Delta;
      blockIds: string[];
      blocks: Block[];
    };
export interface TranscriptReadPage<View> {
  value: View;
  before?: number;
  totalBlocks: number;
  revision: number;
}
export interface SessionReadPorts<
  View extends ReadView,
  Delta extends ReadDelta,
  Summary,
  Response,
> {
  repository: {
    projectList(
      projectId: string,
      parentSessionId?: string,
    ): Promise<{ list: Summary[]; etag: string }>;
    session(sessionId: string, signal?: AbortSignal): Promise<View>;
    /** Long polling only needs the indexed revision, including unflushed writes. */
    revision(sessionId: string): Promise<number>;
    /** The view and its sync answer from one coherent read. */
    sessionSync(
      sessionId: string,
      revision?: number,
      signal?: AbortSignal,
    ): Promise<{
      current: View;
      sync: ReadSync<View, Delta, View["session"]["blocks"][number]>;
    }>;
    readView(sessionId: string): Promise<View>;
  };
  visuals: {
    contains(blocks: readonly ReadBlock[], id: string): boolean;
    read(id: string): Promise<{ title: string; html: string; height: number }>;
  };
  transcript: {
    prepareAttachments?(blocks: View["session"]["blocks"]): Promise<View["session"]["blocks"]>;
    page(
      load: () => View | Promise<View>,
      sessionId: string,
      before?: number,
      revision?: number,
      preview?: boolean,
      digests?: boolean,
    ): Promise<TranscriptReadPage<View>>;
    preview(view: View, digests: boolean): View;
    summaryPage(view: View): TranscriptReadPage<View>;
    partial(
      sync: ReadSync<View, Delta, View["session"]["blocks"][number]>,
      current: View,
      loadedIds: string[],
      digests: boolean,
    ): ReadSync<View, Delta, View["session"]["blocks"][number]> | undefined;
    withHead(view: View): Partial<Delta>;
    previewRewindHistory(session: Delta["session"]): Partial<Delta["session"]>;
  };
  transfers: {
    respond(
      sessionId: string,
      sync: ReadSync<View, Delta, View["session"]["blocks"][number]>,
    ): Response;
    chunk(sessionId: string, transfer: string, offset: number): { data: string };
  };
  revisionWaits: {
    wait(
      readRevision: () => Promise<number>,
      revision: number,
      waitMs: number,
      cancelled: () => Promise<boolean>,
    ): Promise<unknown>;
  };
  /** Identifies the current read owner and its overlay lifecycle. */
  sourceEpoch?(sessionId: string): Promise<string>;
  /** Exact persistent origin, checked before loading and before disclosing a link target. */
  assertReference?(sessionId: string, reference: unknown): Promise<void>;
}

// These parameters intentionally retain the legacy HTTP coercion contract. WS
// admission validates the neutral schemas before invoking the same service.
type LegacyParams = Readonly<Record<string, unknown>>;
export function createSessionReadService<
  View extends ReadView,
  Delta extends ReadDelta,
  Summary,
  Response,
>(ports: SessionReadPorts<View, Delta, Summary, Response>) {
  type Sync = ReadSync<View, Delta, View["session"]["blocks"][number]>;
  const read = async <T>(
    context: SessionDomainContext,
    operation: () => Promise<T>,
  ): Promise<T> => {
    await assertSessionAuthority(context);
    const value = await operation();
    await assertSessionAuthority(context);
    return value;
  };
  const readSession = (id: string, signal?: AbortSignal) => {
    if (signal?.aborted) throw new Error("Request cancelled");
    return signal ? ports.repository.session(id, signal) : ports.repository.session(id);
  };
  const readSync = (params: LegacyParams, context: SessionDomainContext, complete = false) => {
    return read(context, async () => {
      const id = String(params.sessionId ?? "");
      const epoch = await ports.sourceEpoch?.(id);
      const revision =
        (!epoch || params.sourceEpoch === epoch) && Number.isSafeInteger(params.revision)
          ? Number(params.revision)
          : undefined;
      if (revision !== undefined && Number.isFinite(params.waitMs) && Number(params.waitMs) > 0) {
        await ports.revisionWaits.wait(
          () => ports.repository.revision(id),
          revision,
          Number(params.waitMs),
          async () =>
            context.signal?.aborted === true ||
            context.closing?.() === true ||
            !(await context.authorized()),
        );
        await assertSessionAuthority(context);
      }
      context.signal?.throwIfAborted();
      // A client that already holds the current revision needs no transcript: loading and
      // weighing a cold one only to answer "unchanged" repeated on every idle poll and stream
      // refresh. The source epoch (which also checks authority) brackets the metadata read.
      if (epoch && revision !== undefined && (await ports.repository.revision(id)) === revision) {
        if (epoch !== (await ports.sourceEpoch?.(id))) throw new SessionReadError("source-changed");
        return { kind: "unchanged" as const, revision, sourceEpoch: epoch };
      }
      const stored = await (context.signal
        ? ports.repository.sessionSync(id, revision, context.signal)
        : ports.repository.sessionSync(id, revision));
      const current = stored.current;
      let sync: Sync = stored.sync;
      // Partial history strips recorded paths, so check changed blocks first.
      if (sync.kind === "delta" && ports.transcript.prepareAttachments) {
        const blocks = await ports.transcript.prepareAttachments(sync.blocks);
        context.signal?.throwIfAborted();
        if (blocks !== sync.blocks) sync = { ...sync, blocks };
      }
      if (params.partial === true) {
        if (!epoch || params.sourceEpoch === epoch) {
          const ids = params.loadedBlockIds ?? [];
          if (
            !Array.isArray(ids) ||
            ids.length > 32768 ||
            ids.some((id) => typeof id !== "string" || !id || id.length > 512)
          )
            throw new Error("Invalid loaded block IDs");
          if (sync.kind !== "unchanged") {
            const partial = ports.transcript.partial(
              sync,
              current,
              ids as string[],
              params.digests === true,
            );
            sync = partial ?? {
              kind: "snapshot",
              value: (
                await ports.transcript.page(
                  () => current,
                  id,
                  undefined,
                  undefined,
                  true,
                  params.digests === true,
                )
              ).value,
            };
          }
        } else if (sync.kind === "snapshot" && !("history" in sync.value)) {
          // A partial-history reader whose sourceEpoch rotated (e.g. after a Host
          // restart) cannot reuse its old loaded block IDs, so send a bounded tail
          // page instead of the full transcript that can exceed the transfer budget.
          sync = {
            kind: "snapshot",
            value: (
              await ports.transcript.page(
                () => current,
                id,
                undefined,
                undefined,
                true,
                params.digests === true,
              )
            ).value,
          };
        }
      }
      // A tail stream (opened with `tail`) opens with the newest page when the
      // transcript does not fit one; the client pages older history on demand.
      if (params.tail === true && sync.kind === "snapshot" && !("history" in sync.value)) {
        const page = await ports.transcript.page(
          () => current,
          id,
          undefined,
          undefined,
          true,
          params.digests === true,
        );
        if (page.before !== undefined) sync = { kind: "snapshot", value: page.value };
      }
      if (
        sync.kind === "snapshot" &&
        !("history" in sync.value) &&
        ports.transcript.prepareAttachments
      ) {
        const blocks = await ports.transcript.prepareAttachments(sync.value.session.blocks);
        context.signal?.throwIfAborted();
        if (blocks !== sync.value.session.blocks)
          sync = { ...sync, value: { ...sync.value, session: { ...sync.value.session, blocks } } };
      }
      if (sync.kind === "snapshot" && !complete)
        sync = { ...sync, value: ports.transcript.preview(sync.value, params.digests === true) };
      else if (sync.kind === "delta")
        sync = {
          ...sync,
          value: {
            ...sync.value,
            ...(params.digests === true && !sync.value.head
              ? ports.transcript.withHead(current)
              : {}),
            session: {
              ...sync.value.session,
              ...ports.transcript.previewRewindHistory(sync.value.session),
            },
          },
        };
      if (epoch && epoch !== (await ports.sourceEpoch?.(id)))
        throw new SessionReadError("source-changed");
      if (!epoch) return sync;
      if (sync.kind === "unchanged") return { ...sync, sourceEpoch: epoch };
      if (sync.kind === "snapshot")
        return { ...sync, value: { ...sync.value, sourceEpoch: epoch } };
      return { ...sync, value: { ...sync.value, sourceEpoch: epoch } };
    });
  };
  return {
    list(params: LegacyParams, context: SessionDomainContext) {
      return read(context, async () => {
        const { list, etag } = await ports.repository.projectList(
          String(params.projectId ?? ""),
          typeof params.parentSessionId === "string" ? params.parentSessionId : undefined,
        );
        return typeof params.known === "string"
          ? params.known === etag
            ? { unchanged: true as const, etag }
            : { etag, sessions: list }
          : list;
      });
    },
    page(params: LegacyParams, context: SessionDomainContext) {
      return read(context, async () => {
        const id = String(params.sessionId ?? "");
        const epoch = await ports.sourceEpoch?.(id);
        if (context.signal?.aborted) throw new Error("Request cancelled");
        const { value, ...page } = await ports.transcript.page(
          () => readSession(id, context.signal),
          id,
          params.before === undefined ? undefined : Number(params.before),
          params.revision === undefined ? undefined : Number(params.revision),
          params.preview === true,
          params.digests === true,
        );
        if (context.signal?.aborted) throw new Error("Request cancelled");
        if (epoch && epoch !== (await ports.sourceEpoch?.(id)))
          throw new SessionReadError("source-changed");
        if (context.signal?.aborted) throw new Error("Request cancelled");
        return {
          ...page,
          sync: ports.transfers.respond(id, {
            kind: "snapshot",
            value: {
              ...value,
              ...(epoch ? { sourceEpoch: epoch } : {}),
            },
          }),
        };
      });
    },
    async sync(params: LegacyParams, context: SessionDomainContext) {
      const sync = await readSync(params, context);
      return sync.kind === "unchanged"
        ? sync
        : ports.transfers.respond(String(params.sessionId ?? ""), sync);
    },
    stream(params: LegacyParams, context: SessionDomainContext) {
      return readSync(params, context, true);
    },
    get(params: LegacyParams, context: SessionDomainContext) {
      return read(context, async () => {
        const id = String(params.sessionId ?? "");
        const assertReference = async () => {
          if (params.reference === undefined) return;
          if (!ports.assertReference) throw new Error("Reference unavailable");
          await ports.assertReference(id, params.reference);
        };
        await assertReference();
        const value = await ports.repository.readView(id);
        await assertReference();
        if (value.revision === params.revision) return null;
        if (params.preview !== true) return value;
        const blocks = value.session.blocks;
        const summary =
          params.summary === true
            ? {
                ...value,
                session: {
                  ...value.session,
                  blocks: [
                    blocks.findLast((block) => block.role === "assistant" && block.text.trim()),
                    blocks.findLast((block) => block.role === "system" && block.text.trim()),
                    blocks.findLast((block) => block.approval && !block.approval.decided),
                  ].filter((block): block is (typeof blocks)[number] => block !== undefined),
                },
              }
            : value;
        return ports.transcript.summaryPage(summary).value;
      });
    },
    block(params: LegacyParams, context: SessionDomainContext) {
      return read(context, async () => {
        const id = String(params.sessionId ?? ""),
          blockId = String(params.blockId ?? "");
        if (!blockId || blockId.length > 512 || !Number.isSafeInteger(params.revision))
          throw new Error("Invalid transcript block request");
        const value = await readSession(id, context.signal);
        if (context.signal?.aborted) throw new Error("Request cancelled");
        // A running turn moves the session on all the time. A block that has not changed since
        // the reader's revision is still the one its preview shows.
        const asked = Number(params.revision);
        const block = value.session.blocks.find((entry) => entry.id === blockId);
        const changedAt = value.blockRevisions?.[blockId] ?? value.revision;
        if (asked > value.revision || (asked < value.revision && (!block || changedAt > asked)))
          throw new Error("Transcript changed; reload history");
        if (!block) throw new Error("Transcript block no longer exists");
        return ports.transfers.respond(id, {
          kind: "snapshot",
          value: {
            ...value,
            session: { ...value.session, blocks: [block] },
            history: { revision: value.revision, totalBlocks: value.session.blocks.length },
          },
        });
      });
    },
    /** The whole transcript an attachment download resolves against: the same source a page reads. */
    attachmentView(sessionId: string, context: SessionDomainContext) {
      return read(context, async () => readSession(sessionId, context.signal));
    },
    inlineVisual(params: LegacyParams, context: SessionDomainContext) {
      return read(context, async () => {
        const sessionId = String(params.sessionId ?? "");
        const id = String(params.id ?? "");
        const value = await readSession(sessionId, context.signal);
        if (context.signal?.aborted) throw new Error("Request cancelled");
        if (!ports.visuals.contains(value.session.blocks, id))
          throw new Error("Visual is unavailable in this conversation");
        return ports.visuals.read(id);
      });
    },
    /** Finished turns only; the reader adds a running turn from its own start time. */
    workedTime(params: LegacyParams, context: SessionDomainContext) {
      return read(context, async () => {
        const id = String(params.sessionId ?? "");
        const value = await readSession(id, context.signal);
        let workedMs = 0;
        for (const block of value.session.blocks) {
          const ms = block.durationMs;
          if (block.role === "user" && !block.draft && typeof ms === "number" && ms > 0)
            workedMs += Number.isFinite(ms) ? ms : 0;
        }
        return { workedMs: Math.round(workedMs) };
      });
    },
    syncChunk(params: LegacyParams, context: SessionDomainContext) {
      return read(context, async () =>
        ports.transfers.chunk(
          String(params.sessionId ?? ""),
          String(params.transfer ?? ""),
          Number(params.offset),
        ),
      );
    },
  };
}
