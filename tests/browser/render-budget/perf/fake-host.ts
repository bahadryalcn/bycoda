import type { Block } from "../../../../src/features/sessions/model/session";
import { StreamDeltaEncoder } from "../../../../host/sync/stream-delta";

// Deterministic in-page model of a Host: session data, revisions, tail pages, deltas and the compact
// stream encoding. It answers the same RPC shapes the renderer reads from a local Host and never opens
// a socket. The compact delta encoder is the Host's own (`host/sync/stream-delta.ts`).

export type Rng = () => number;
/** mulberry32: the same seed always gives the same sequence. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One page of a transcript window, as the Host's `transcriptPage` sends it. */
export const PAGE_BLOCKS = 100;
export const ENVIRONMENT_ID = "perf-env";
export const MACHINE_ID = "perf-machine";
export const PROJECT_ID = "perf-project";
export const PROJECT_CWD = "C:/fixture/perf-project";
export const MODEL_ID = "claude:render-measure";

export type StreamKind = "prose" | "code" | "table";
export type FakeSession = {
  id: string;
  index: number;
  title: string;
  cwd: string;
  blocks: Block[];
  blockRevisions: Map<string, number>;
  revision: number;
  status: "idle" | "running";
  sourceEpoch: string;
  createdAt: number;
  updatedAt: number;
  /** Live turn state while a stream script runs. */
  live?: { assistantId: string; chunks: string[]; next: number; tools: number; toolOpen?: string };
};

const WORDS = [
  "render",
  "stream",
  "block",
  "commit",
  "frame",
  "delta",
  "layout",
  "paint",
  "token",
  "session",
  "host",
  "pane",
  "queue",
  "cache",
  "update",
  "markdown",
];

export function proseChunk(rng: Rng, minChars = 4, maxChars = 12): string {
  let out = "";
  const target = minChars + Math.floor(rng() * (maxChars - minChars + 1));
  while (out.length < target) out += (out ? " " : "") + WORDS[Math.floor(rng() * WORDS.length)];
  return out.slice(0, target);
}

/** Text chunks for one streamed answer. Every chunk ends with a unique marker `s<k>t<n> `. */
export function streamScript(
  kind: StreamKind,
  count: number,
  sessionIndex: number,
  rng: Rng,
): string[] {
  const chunks: string[] = [];
  let line = 0;
  let inFence = false;
  for (let n = 0; n < count; n++) {
    const marker = `s${sessionIndex}t${n} `;
    let text: string;
    if (kind === "code") {
      // A fenced block of 12 short lines, then prose, repeating; one chunk is roughly one token.
      const phase = n % 40;
      if (phase === 0) {
        text = "\n\n```ts\n" + marker;
        inFence = true;
        line = 0;
      } else if (phase === 30) {
        text = marker + "\n```\n\n";
        inFence = false;
      } else if (inFence) {
        line++;
        text =
          line % 4 === 0 ? `${marker}\n  const v${line} = ${Math.floor(rng() * 1000)};\n` : marker;
      } else text = proseChunk(rng) + " " + marker;
    } else if (kind === "table") {
      const phase = n % 30;
      if (phase === 0) text = "\n\n| name | count | note |\n| --- | --- | --- |\n" + marker;
      else if (phase === 28) text = marker + "\n\n";
      else if (phase > 0 && phase < 28)
        text =
          phase % 3 === 0
            ? `${marker}| ${proseChunk(rng, 4, 6)} | ${Math.floor(rng() * 90)} | ${proseChunk(rng, 4, 8)} |\n`
            : marker;
      else text = proseChunk(rng) + " " + marker;
    } else text = proseChunk(rng) + " " + marker;
    chunks.push(text);
  }
  return chunks;
}

export function initialBlocks(count: number, sessionIndex: number, rng: Rng): Block[] {
  const blocks: Block[] = [];
  let turn = 0;
  while (blocks.length < count) {
    blocks.push({
      id: `u-${sessionIndex}-${turn}`,
      role: "user",
      text: `Prompt ${turn}: ${proseChunk(rng, 30, 60)}.`,
    });
    if (blocks.length < count)
      blocks.push({
        id: `t-${sessionIndex}-${turn}`,
        role: "tool",
        text: `Run pnpm check ${turn}`,
        tool: { kind: "shell", status: "completed", detail: `Command result ${turn}: ok` },
      });
    if (blocks.length < count)
      blocks.push({
        id: `a-${sessionIndex}-${turn}`,
        role: "assistant",
        text: `## Answer ${turn}\n\n${[0, 1, 2, 3]
          .map(
            (p) =>
              `Paragraph ${p}. ${proseChunk(rng, 60, 110)} with **bold**, \`code\` and a [link](https://example.com).`,
          )
          .join("\n\n")}`,
      });
    turn++;
  }
  return blocks;
}

export type HostCounts = Record<string, number>;

export class FakeHost {
  readonly sessions = new Map<string, FakeSession>();
  readonly order: string[] = [];
  readonly counts: HostCounts = {};
  readonly unhandled: HostCounts = {};
  private readonly encoder = new StreamDeltaEncoder();
  private clock = 1_700_000_000_000;
  /** Bumped on every list-visible change; `sessions.list` answers an etag from it. */
  listRevision = 1;
  readonly listeners = new Set<(session: FakeSession) => void>();

  constructor(readonly seed: number) {}

  count(name: string) {
    this.counts[name] = (this.counts[name] ?? 0) + 1;
  }
  tick(): number {
    return ++this.clock;
  }

  addSession(index: number, blockCount: number, title?: string): FakeSession {
    const rng = createRng(this.seed * 7919 + index);
    const id = `perf-session-${index}`;
    const blocks = initialBlocks(blockCount, index, rng);
    const session: FakeSession = {
      id,
      index,
      title:
        title ?? (index === 0 ? "Render measurement conversation" : `Product discussion ${index}`),
      cwd: PROJECT_CWD,
      blocks,
      blockRevisions: new Map(blocks.map((block) => [block.id, 1])),
      revision: 1,
      status: "idle",
      sourceEpoch: `epoch-${this.seed}`,
      createdAt: 1_700_000_000_000 - index * 60_000,
      updatedAt: 1_700_000_000_000 - index * 60_000,
    };
    this.sessions.set(id, session);
    this.order.push(id);
    return session;
  }

  /** Cheap list-only rows for the sidebar scenarios (no transcript). */
  addListRows(total: number, startIndex: number) {
    for (let index = startIndex; index < total; index++) {
      const id = `perf-session-${index}`;
      this.sessions.set(id, {
        id,
        index,
        title: `Product discussion ${index}`,
        cwd: PROJECT_CWD,
        blocks: [],
        blockRevisions: new Map(),
        revision: 1,
        status: "idle",
        sourceEpoch: `epoch-${this.seed}`,
        createdAt: 1_700_000_000_000 - index * 60_000,
        updatedAt: 1_700_000_000_000 - index * 60_000,
      });
      this.order.push(id);
    }
  }

  summary(session: FakeSession) {
    return {
      id: session.id,
      sessionId: session.id,
      title: session.title,
      harness: "claude",
      cwd: session.cwd,
      model: MODEL_ID,
      runtimeMode: "supervised",
      projectId: PROJECT_ID,
      revision: session.revision,
      status: session.status,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      sourceEpoch: session.sourceEpoch,
      authorityGeneration: 1,
    };
  }

  private meta(session: FakeSession) {
    return {
      sourceEpoch: session.sourceEpoch,
      authorityGeneration: 1,
      projectId: PROJECT_ID,
      revision: session.revision,
      status: session.status,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    };
  }
  private sessionBody(session: FakeSession) {
    return {
      id: session.id,
      title: session.title,
      cwd: session.cwd,
      harness: "claude",
      model: MODEL_ID,
      modelSettings: {},
      runtimeMode: "supervised",
      context: { used: 64000, window: 128000 },
    };
  }

  /** The Host's full read, or its newest window when the transcript is longer than a page. */
  view(session: FakeSession, windowed: boolean, before?: number) {
    const total = session.blocks.length;
    const end = before ?? total;
    const start = windowed ? Math.max(0, end - PAGE_BLOCKS) : 0;
    const blocks = windowed ? session.blocks.slice(start, end) : session.blocks;
    const history = windowed
      ? { before: start > 0 ? start : undefined, revision: session.revision, totalBlocks: total }
      : undefined;
    return {
      ...this.meta(session),
      ...(history ? { history } : {}),
      session: { ...this.sessionBody(session), blocks },
    };
  }
  /** A stream or page read of a transcript: a window only when more than one page long. */
  tailView(session: FakeSession) {
    return this.view(session, session.blocks.length > PAGE_BLOCKS);
  }

  /** `sessions.sync`, full or partial, against what the client holds. */
  sync(session: FakeSession, params: Record<string, unknown>) {
    const revision = typeof params.revision === "number" ? params.revision : undefined;
    if (revision === undefined || params.sourceEpoch !== session.sourceEpoch)
      return { kind: "snapshot" as const, value: this.view(session, false) };
    if (revision === session.revision)
      return { kind: "unchanged" as const, revision, sourceEpoch: session.sourceEpoch };
    return this.delta(
      session,
      revision,
      params.partial === true,
      params.loadedBlockIds as string[] | undefined,
    );
  }

  delta(session: FakeSession, base: number, partial: boolean, loaded?: string[]) {
    let first = 0;
    if (partial && loaded?.length) {
      const set = new Set(loaded);
      first = session.blocks.findIndex((block) => set.has(block.id));
      if (first < 0) return { kind: "snapshot" as const, value: this.view(session, true) };
    }
    const blocks = session.blocks.slice(first);
    const changed = blocks.filter((block) => (session.blockRevisions.get(block.id) ?? 0) > base);
    const meta = this.meta(session);
    return {
      kind: "delta" as const,
      ...(partial ? { partial: true as const } : {}),
      base,
      value: {
        ...meta,
        ...(partial
          ? {
              history: {
                before: first > 0 ? first : undefined,
                revision: session.revision,
                totalBlocks: session.blocks.length,
              },
            }
          : {}),
        session: this.sessionBody(session),
      },
      blockIds: blocks.map((block) => block.id),
      blocks: changed,
    };
  }

  page(session: FakeSession, params: Record<string, unknown>) {
    const before = typeof params.before === "number" ? params.before : undefined;
    const value = this.view(session, true, before);
    return {
      sync: { kind: "snapshot" as const, value },
      before: value.history?.before,
      totalBlocks: session.blocks.length,
      revision: session.revision,
    };
  }

  /** A tail stream event: snapshot first, then compact deltas, exactly as the Host's hub encodes them. */
  streamData(
    key: string,
    session: FakeSession,
    sentRevision: number | undefined,
  ): { kind: "snapshot" | "delta"; revision: number; baseRevision?: number; data: unknown } {
    if (sentRevision === undefined) {
      const value = this.tailView(session);
      this.encoder.encode(key, { kind: "snapshot", value } as never);
      return { kind: "snapshot", revision: session.revision, data: value };
    }
    const windowed = session.blocks.length > PAGE_BLOCKS;
    const firstId = windowed
      ? session.blocks[Math.max(0, session.blocks.length - PAGE_BLOCKS)]?.id
      : undefined;
    const raw = this.delta(session, sentRevision, windowed, firstId ? [firstId] : undefined);
    if (raw.kind !== "delta")
      return { kind: "snapshot", revision: session.revision, data: this.tailView(session) };
    const encoded = this.encoder.encode(key, raw as never) as unknown;
    return { kind: "delta", revision: session.revision, baseRevision: sentRevision, data: encoded };
  }

  forgetStream(key: string) {
    this.encoder.retain((existing) => existing !== key);
  }

  // ---- live streaming ----

  /** Starts a turn on `session`: a user block, then an assistant block that the script fills. */
  beginTurn(session: FakeSession, chunks: string[]) {
    const turn = session.blocks.length;
    const user: Block = {
      id: `u-live-${session.index}-${turn}`,
      role: "user",
      text: "Stream a long answer with tools.",
    };
    const assistantId = `a-live-${session.index}-${turn}`;
    session.blocks.push(user, { id: assistantId, role: "assistant", text: "", streaming: true });
    session.status = "running";
    session.live = { assistantId, chunks, next: 0, tools: 0 };
    // The status changes from idle to running: a list-visible change.
    this.commit(session, [user.id, assistantId], true);
  }

  /** Applies up to `take` chunks in one Host commit. Returns how many chunks were applied. */
  applyChunks(session: FakeSession, take: number, toolEvery: number): number {
    const live = session.live;
    if (!live || live.next >= live.chunks.length) return 0;
    const changed: string[] = [];
    let applied = 0;
    while (applied < take && live.next < live.chunks.length) {
      if (live.toolOpen) {
        const tool = session.blocks.find((block) => block.id === live.toolOpen);
        if (tool?.tool) tool.tool = { ...tool.tool, status: "completed", detail: "tests passed" };
        changed.push(live.toolOpen);
        live.toolOpen = undefined;
      } else if (
        toolEvery > 0 &&
        live.next > 0 &&
        live.next % toolEvery === 0 &&
        live.tools * toolEvery < live.next
      ) {
        live.tools++;
        const toolId = `t-live-${session.index}-${live.tools}`;
        const nextAssistant = `${live.assistantId}-${live.tools}`;
        const finished = session.blocks.find((block) => block.id === live.assistantId);
        if (finished) finished.streaming = false;
        session.blocks.push(
          {
            id: toolId,
            role: "tool",
            text: "Run pnpm test",
            tool: { kind: "execute", status: "in_progress", title: "Run pnpm test" },
          },
          { id: nextAssistant, role: "assistant", text: "", streaming: true },
        );
        live.toolOpen = toolId;
        live.assistantId = nextAssistant;
        changed.push(toolId, nextAssistant);
        applied++;
        continue;
      }
      const target = session.blocks.find((block) => block.id === live.assistantId)!;
      target.text += live.chunks[live.next++];
      changed.push(live.assistantId);
      applied++;
    }
    this.commit(session, changed);
    return applied;
  }

  endTurn(session: FakeSession) {
    const live = session.live;
    if (!live) return;
    for (const block of session.blocks) if (block.streaming) block.streaming = false;
    session.live = undefined;
    session.status = "idle";
    this.commit(session, [], true);
  }

  /**
   * A Host commit. The project's list version (and with it the `sessions.list` etag and the project
   * change hints) moves only for a list-visible change such as the status. host/store.ts:597-606
   * (`touchSavedSession`): a streaming save whose visible summary fields are unchanged moves no project
   * version ("Moves with `updatedAt` while a turn streams; the turn's end changes status anyway");
   * host/server/subscriptions.ts:321-322: "a sibling's streaming save does neither".
   */
  private commit(session: FakeSession, changed: string[], listVisible = false) {
    session.revision++;
    session.updatedAt = this.tick();
    for (const id of changed) session.blockRevisions.set(id, session.revision);
    if (listVisible) this.listRevision++;
    for (const listener of this.listeners) listener(session);
  }

  private readonly projectBaselines = new Map<string, Map<string, string>>();

  /** The project's list etag; it equals the list-version of `sessions.list`. */
  projectEtag(): string {
    return `list-${this.listRevision}`;
  }

  /**
   * The project part of a `machine.changes` reply for a client that holds `known`, shaped like
   * host/workspaces/remoteChanges.ts:236-282: nothing when the etag matches; a delta (`base`, `upserts`,
   * `removed`) when the client's baseline is remembered and both lists have at most 512 rows; else the
   * full `sessions` list.
   */
  projectChange(projectId: string, known: string | undefined) {
    const etag = this.projectEtag();
    if (known === etag) return undefined;
    const rows = this.order.map((id) => this.summary(this.sessions.get(id)!));
    const previous = known === undefined ? undefined : this.projectBaselines.get(known);
    let reply;
    if (previous && previous.size <= 512 && rows.length <= 512) {
      const upserts = rows.filter((row) => previous.get(row.id) !== JSON.stringify(row));
      const now = new Set(rows.map((row) => row.id));
      const removed = [...previous.keys()].filter((id) => !now.has(id));
      reply = { projectId, etag, base: known, upserts, removed };
    } else
      reply = { projectId, etag, ...(known === undefined ? {} : { base: known }), sessions: rows };
    if (rows.length <= 512) {
      this.projectBaselines.set(etag, new Map(rows.map((row) => [row.id, JSON.stringify(row)])));
      while (this.projectBaselines.size > 8)
        this.projectBaselines.delete(this.projectBaselines.keys().next().value!);
    }
    return reply;
  }

  /**
   * `sessions.searchContent`: title and message text matches over the sessions that have a transcript,
   * title matches over the listed rows. A deterministic stand-in for the Host's FTS5 index (the index and
   * its latency are not modelled; the reply has the real shape, src/shared/model/host-contracts/session-search.ts).
   */
  searchContent(query: string) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
    const range = (text: string): [number, number][] => {
      const at = text.toLowerCase().indexOf(words[0] ?? "");
      return at < 0 ? [] : [[at, at + (words[0]?.length ?? 0)]];
    };
    const sessions = [];
    for (const id of this.order) {
      const session = this.sessions.get(id)!;
      const hits = [];
      for (const block of session.blocks) {
        if (hits.length >= 3) break;
        if (block.text && matches(block.text))
          hits.push({
            blockId: block.id,
            role: block.role,
            snippet: block.text.slice(0, 160),
            ranges: range(block.text.slice(0, 160)),
          });
      }
      const titleMatch = matches(session.title);
      if (!hits.length && !titleMatch) continue;
      sessions.push({
        sessionId: session.id,
        cwd: session.cwd,
        harness: "claude",
        title: session.title,
        titleRanges: titleMatch ? range(session.title) : [],
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        archived: false,
        hitCount: hits.length,
        hits,
      });
      if (sessions.length >= 50) return { sessions, truncated: true, pending: 0 };
    }
    return { sessions, truncated: false, pending: 0 };
  }
}
