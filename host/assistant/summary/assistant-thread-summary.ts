import type { NativeLibraryProof } from "../native/assistant-native-library-proof";
import { createHash, randomUUID } from "node:crypto";
import type { HostStore } from "../../store";
import type {
  AssistantMessage,
  AssistantThread,
  AssistantProfile,
} from "../../../src/shared/model/host-contracts/assistant";
import type {
  AssistantThreadSummaryProof,
  AssistantThreadSummaryState,
} from "../../../src/shared/model/assistantThreadSummary";
import { assistantPolicy } from "../../../src/shared/model/assistantPolicy";
import { monotonicNow } from "../../../src/shared/lib/time/timestamps";
/** Gap between passes while one pass keeps finding work, and after a pass that threw. */
const CONTINUE_MS = 1000;
const FAILED_PASS_RETRY_MS = 5000;
const BLOCK_RETRY_MS = 60_000;
/** Upper bound for exponential backoff on unchanged source-blocked automatic retries. */
const SOURCE_BLOCK_MAX_RETRY_MS = 6 * 60 * 60_000;
const sourceRetryDelay = (attempts: number) =>
  Math.min(
    SOURCE_BLOCK_MAX_RETRY_MS,
    BLOCK_RETRY_MS * 2 ** Math.min(20, Math.max(0, attempts - 1)),
  );
/** States a pass may pick up once their `retryAfter` has passed. */
const ELIGIBLE_STATE =
  "(json_extract(s.value,'$.pending')=1 OR json_extract(s.value,'$.manual')=1 OR json_extract(s.value,'$.blocked') IN ('privacy','source','budget','capacity'))";
type Admission = { profile: AssistantProfile; day: string; tokenCap: number; capacityKey: string };
type State = {
  cursor: number;
  artifactId?: string;
  epoch: number;
  pending?: boolean;
  manual?: boolean;
  public?: AssistantThreadSummaryState;
  blocked?: "unknown" | "privacy" | "source" | "capacity" | "budget";
  capacityKey?: string;
  sourceKey?: string;
  sourceAttempts?: number;
  sourceRecheckAt?: number;
  retryAfter?: number;
  requests?: string[];
  /** The operator's fuller summary: it also covers content that cannot name its projects. Clients
   * never get it, and it is only read while nothing is hidden or locked for the caller. */
  open?: { artifactId?: string; cursor: number };
};
type Artifact = {
  proof: AssistantThreadSummaryProof;
  threadId: string;
  text: string;
  textHash: string;
  /** Written from content that cannot name its projects: never a proof of the listed ones. */
  unproven?: true;
  throughSequence: number;
  sourceHashes: string[];
  previousArtifactId?: string;
  projectProofs?: { projectId: string; cwd: string }[];
  accountProofs?: { accountId: string; version: string }[];
  nativeProofs?: NativeLibraryProof[];
};
type Intent = {
  id: string;
  threadId: string;
  epoch: number;
  status: "running" | "complete" | "unknown" | "refused";
  day: string;
  tokenCap: number;
  capacityKey: string;
  previousArtifactId?: string;
  sourceIds: string[];
  sourceHashes: string[];
  throughSequence: number;
  requestKeys: string[];
};
export interface AssistantThreadSummaryPorts {
  ready: Promise<unknown>;
  profile(): Promise<AssistantProfile>;
  message(id: string): Promise<AssistantMessage | null>;
  admission(): Promise<Admission | null>;
  visible(projectId: string): Promise<boolean>;
  /** Whether no project is hidden or locked for background work. Unknown counts as hidden. */
  nothingHidden?(): Promise<boolean>;
  sourceProofs?(
    messages: AssistantMessage[],
    projectIds: string[],
    previous?: {
      projectProofs: { projectId: string; cwd: string }[];
      accountProofs: { accountId: string; version: string }[];
      nativeProofs?: NativeLibraryProof[];
    },
  ): Promise<{
    projectProofs: { projectId: string; cwd: string }[];
    accountProofs: { accountId: string; version: string }[];
    nativeProofs?: NativeLibraryProof[];
  }>;
  validateSourceProofs?(
    threadId: string,
    proofs: {
      projectProofs: { projectId: string; cwd: string }[];
      accountProofs: { accountId: string; version: string }[];
      nativeProofs?: NativeLibraryProof[];
    },
  ): Promise<boolean>;
  withDisclosure?<T>(
    threadId: string,
    proofs: {
      projectProofs: { projectId: string; cwd: string }[];
      accountProofs: { accountId: string; version: string }[];
      nativeProofs?: NativeLibraryProof[];
    },
    effect: (valid: () => boolean) => Promise<T>,
  ): Promise<T>;
  reserve(id: string, admission: Admission): Promise<void>;
  settle(
    id: string,
    day: string,
    reserved: number,
    tokens: number,
    estimated: boolean,
  ): Promise<void>;
  generate(input: {
    profile: AssistantProfile;
    thread: AssistantThread;
    messages: AssistantMessage[];
    instructions: string;
    tokenCap: number;
    operationId: string;
    signal: AbortSignal;
  }): Promise<{ text: string; tokens?: number }>;
  instructions(): Promise<string>;
  safeOutput(text: string): Promise<string>;
  event(kind: string, tokens?: number): Promise<void>;
  now?(): number;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sourceHash = (message: AssistantMessage) =>
  hash({
    id: message.id,
    version: message.version,
    threadId: message.threadId,
    role: message.role,
    via: message.via,
    text: message.text,
    projectIds: message.projectIds,
  });
/** The summary a pass continues from, with its place in the queue. */
const position = (state: State, open: boolean) =>
  open && state.open ? state.open : { artifactId: state.artifactId, cursor: state.cursor };
const unprovenMessage = (message: AssistantMessage) =>
  !message.projectIds && message.unverifiedToolContext === true;
const bounded = (text: string, bytes: number) => {
  if (Buffer.byteLength(text, "utf8") <= bytes) return text;
  let result = "",
    length = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character, "utf8");
    if (length + size > bytes) break;
    result += character;
    length += size;
  }
  return result;
};

/** Rolling text artifacts, never a tool/approval/owner-rule execution grant. */
export class HostAssistantThreadSummaries {
  readonly ready: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private timerAt = 0;
  private started = false;
  private dirty = false;
  private loop?: Promise<void>;
  private active?: Promise<boolean>;
  /** Clock reading the latest pass picked its candidates with. */
  private passAt = 0;
  private controller?: AbortController;
  private activeThread?: string;
  private closed = false;
  constructor(
    private readonly store: HostStore,
    private readonly ports: AssistantThreadSummaryPorts,
  ) {
    this.ready = Promise.all([store.ready, ports.ready]).then(async () => {
      await store.db.exec(
        "CREATE TABLE IF NOT EXISTS assistant_summary_queue(sequence INTEGER PRIMARY KEY AUTOINCREMENT,message_id TEXT NOT NULL UNIQUE,thread_id TEXT NOT NULL);CREATE INDEX IF NOT EXISTS assistant_summary_thread_queue ON assistant_summary_queue(thread_id,sequence);CREATE TABLE IF NOT EXISTS assistant_summary_states(thread_id TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE IF NOT EXISTS assistant_summary_artifacts(id TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE IF NOT EXISTS assistant_summary_intents(id TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE IF NOT EXISTS assistant_summary_requests(id TEXT PRIMARY KEY,thread_id TEXT NOT NULL,operation_id TEXT);",
      );
      await store.db
        .prepare(
          "INSERT OR IGNORE INTO assistant_summary_queue(message_id,thread_id) SELECT id,json_extract(value,'$.threadId') FROM assistant_messages WHERE deleted_at IS NULL ORDER BY rowid",
        )
        .run();
      const interval = assistantPolicy(await ports.profile()).summaryRefreshMessages;
      await store.db
        .prepare(
          "INSERT OR IGNORE INTO assistant_summary_states(thread_id,value) SELECT thread_id,json_object('cursor',0,'epoch',0,'pending',json('true')) FROM assistant_summary_queue GROUP BY thread_id HAVING count(*)>=?",
        )
        .run(interval);
      const interrupted = await store.db
        .prepare(
          "SELECT value FROM assistant_summary_intents WHERE json_extract(value,'$.status')='running'",
        )
        .all();
      await store.transaction(async () => {
        for (const row of interrupted) {
          const intent = JSON.parse(row.value) as Intent;
          await this.writeIntent({ ...intent, status: "unknown" });
          const state = await this.state(intent.threadId);
          if (state.epoch === intent.epoch)
            await this.writeState(intent.threadId, {
              ...state,
              pending: false,
              blocked: "unknown",
              public: this.status(
                "blocked",
                "A previous summary result is uncertain. Refresh explicitly to request a new attempt.",
              ),
            });
        }
      }, "critical");
    });
  }
  private now() {
    return this.ports.now?.() ?? Date.now();
  }
  private status(
    status: AssistantThreadSummaryState["status"],
    message?: string,
  ): AssistantThreadSummaryState {
    return { status, ...(message ? { message } : {}), updatedAt: this.now() };
  }
  private async state(threadId: string): Promise<State> {
    const row = await this.store.db
      .prepare("SELECT value FROM assistant_summary_states WHERE thread_id=?")
      .get(threadId);
    return row ? (JSON.parse(row.value) as State) : { cursor: 0, epoch: 0 };
  }
  private async states(threadIds: readonly string[]): Promise<Map<string, State>> {
    const found = new Map<string, State>(),
      unique = [...new Set(threadIds)];
    for (let start = 0; start < unique.length; start += 500) {
      const chunk = unique.slice(start, start + 500),
        rows = await this.store.db
          .prepare(
            `SELECT thread_id,value FROM assistant_summary_states WHERE thread_id IN (${chunk.map(() => "?").join(",")})`,
          )
          .all(...chunk);
      for (const row of rows)
        found.set(String(row.thread_id), JSON.parse(String(row.value)) as State);
    }
    return found;
  }
  private async writeState(id: string, state: State) {
    if (!state.sourceKey && state.sourceRecheckAt !== undefined)
      state = { ...state, sourceRecheckAt: undefined };
    if (state.public) {
      const previous = await this.state(id);
      const samePublic =
        previous.public?.status === state.public.status &&
        previous.public?.message === state.public.message;
      state = {
        ...state,
        public: samePublic
          ? previous.public
          : {
              ...state.public,
              updatedAt: Math.max(state.public.updatedAt, (previous.public?.updatedAt ?? -1) + 1),
            },
      };
    }
    await this.store.db
      .prepare(
        "INSERT INTO assistant_summary_states(thread_id,value) VALUES(?,?) ON CONFLICT(thread_id) DO UPDATE SET value=excluded.value",
      )
      .run(id, JSON.stringify(state));
  }
  private async writeIntent(intent: Intent) {
    await this.store.db
      .prepare(
        "INSERT INTO assistant_summary_intents(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(intent.id, JSON.stringify(intent));
  }
  private async artifact(id: string | undefined): Promise<Artifact | undefined> {
    if (!id) return;
    const row = await this.store.db
      .prepare("SELECT value FROM assistant_summary_artifacts WHERE id=?")
      .get(id);
    return row ? (JSON.parse(row.value) as Artifact) : undefined;
  }
  private async artifacts(ids: readonly string[]): Promise<Map<string, Artifact>> {
    const found = new Map<string, Artifact>(),
      unique = [...new Set(ids)];
    for (let start = 0; start < unique.length; start += 500) {
      const chunk = unique.slice(start, start + 500),
        rows = await this.store.db
          .prepare(
            `SELECT id,value FROM assistant_summary_artifacts WHERE id IN (${chunk.map(() => "?").join(",")})`,
          )
          .all(...chunk);
      for (const row of rows) found.set(String(row.id), JSON.parse(String(row.value)) as Artifact);
    }
    return found;
  }
  /** Queue rows past the cursor whose message is live: trashed or purged messages are omitted, never a source failure. */
  private async rows(threadId: string, cursor: number, limit: number) {
    return this.store.db
      .prepare(
        "SELECT q.sequence,q.message_id,m.version,m.updated_at FROM assistant_summary_queue q JOIN assistant_messages m ON m.id=q.message_id AND m.deleted_at IS NULL WHERE q.thread_id=? AND q.sequence>? ORDER BY q.sequence LIMIT ?",
      )
      .all(threadId, cursor, limit);
  }
  private sourceKey(
    state: State,
    interval: number,
    thread: AssistantThread,
    previous: Artifact | undefined,
    rows: readonly Record<string, unknown>[],
    open: boolean,
  ): string {
    const { artifactId, cursor } = position(state, open);
    return hash({
      epoch: state.epoch,
      cursor,
      interval,
      artifactId: artifactId ?? null,
      threadProjectId: thread.projectId ?? null,
      threadSummary: hash(thread.summary),
      previous: previous ? hash(previous) : null,
      rows: rows.map((row) => [
        Number(row.sequence),
        String(row.message_id),
        Number(row.version ?? 0),
        Number(row.updated_at ?? 0),
      ]),
    });
  }
  private async currentSourceKey(
    threadId: string,
    state: State,
    interval: number,
    rows: readonly Record<string, unknown>[],
    open: boolean,
  ): Promise<string | undefined> {
    const threadRow = await this.store.db
      .prepare("SELECT value FROM assistant_threads WHERE id=? AND deleted_at IS NULL")
      .get(threadId);
    if (!threadRow) return undefined;
    const thread = JSON.parse(String(threadRow.value)) as AssistantThread;
    const previous = await this.artifact(position(state, open).artifactId);
    return this.sourceKey(state, interval, thread, previous, rows, open);
  }
  private async nothingHidden(): Promise<boolean> {
    return (await this.ports.nothingHidden?.()) === true;
  }
  private async live(messageId: string) {
    return !!(await this.store.db
      .prepare("SELECT 1 FROM assistant_messages WHERE id=? AND deleted_at IS NULL")
      .get(messageId));
  }
  /**
   * Drops only rows that can never be read again: queue rows of purged messages (restore needs
   * the message row) and every row of a thread that no longer exists. Artifacts of live threads
   * stay because message provenance (`summaryProofId`) replays against them, and queue sequences
   * never repeat (AUTOINCREMENT), so cursors stay valid.
   */
  async reclaim(): Promise<void> {
    await this.ready;
    const db = this.store.db,
      noThread = (owner: string) =>
        `NOT EXISTS (SELECT 1 FROM assistant_threads t WHERE t.id=${owner})`;
    await db
      .prepare(
        "DELETE FROM assistant_summary_queue WHERE NOT EXISTS (SELECT 1 FROM assistant_messages m WHERE m.id=assistant_summary_queue.message_id)",
      )
      .run();
    for (const table of ["queue", "requests", "states"])
      await db
        .prepare(
          `DELETE FROM assistant_summary_${table} WHERE ${noThread(`assistant_summary_${table}.thread_id`)}`,
        )
        .run();
    // A running intent still owns its reserved budget settlement, so it is never dropped here.
    await db
      .prepare(
        `DELETE FROM assistant_summary_intents WHERE json_extract(value,'$.status')<>'running' AND ${noThread("json_extract(assistant_summary_intents.value,'$.threadId')")}`,
      )
      .run();
    await db
      .prepare(
        `DELETE FROM assistant_summary_artifacts WHERE ${noThread("json_extract(assistant_summary_artifacts.value,'$.threadId')")}`,
      )
      .run();
  }
  /**
   * Enables the worker. Nothing polls: a pass runs on `wake()` (a queued message, an explicit
   * refresh, the Host's own minute tick) or at the earliest saved `retryAfter` deadline, so an
   * idle Host never scans the summary states. Durable pending/blocked states found here are
   * picked up by the first pass.
   */
  start() {
    if (this.started || this.closed) return;
    this.started = true;
    this.wake();
  }
  /** Arms one pass no later than `delay` ms from now; an earlier armed wake is kept. */
  wake(delay = 0) {
    if (!this.started || this.closed) return;
    if (this.loop) {
      // The running pass may have read its candidates before this change: run another.
      this.dirty = true;
      return;
    }
    const at = monotonicNow() + delay;
    if (this.timer && this.timerAt <= at) return;
    clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const loop = this.pump().finally(() => {
        if (this.loop === loop) this.loop = undefined;
      });
      this.loop = loop;
    }, delay);
    this.timer.unref?.();
  }
  private async pump(): Promise<void> {
    await this.ready;
    for (;;) {
      let again: number | undefined;
      try {
        do {
          this.dirty = false;
          again = (await this.pass()) ? CONTINUE_MS : undefined;
        } while (this.dirty && !this.closed);
      } catch {
        again = FAILED_PASS_RETRY_MS;
      }
      if (this.closed) return;
      try {
        // Work remains or a pass failed: look again soon. Otherwise sleep until the earliest
        // saved retry deadline; with none, only the next wake runs a pass.
        again ??= await this.untilNextRetry();
      } catch {
        again = FAILED_PASS_RETRY_MS;
      }
      if (this.dirty) continue; // woken during the lookup
      this.loop = undefined;
      if (again !== undefined) this.wake(again);
      return;
    }
  }
  /**
   * Milliseconds until the earliest `retryAfter` the latest pass did not cover. Comparing with that
   * pass, not with the clock now, keeps a deadline that passed in between (a sleeping computer).
   */
  private async untilNextRetry(): Promise<number | undefined> {
    const row = await this.store.db
        .prepare(
          `SELECT min(json_extract(s.value,'$.retryAfter')) AS due FROM assistant_summary_states s JOIN assistant_threads t ON t.id=s.thread_id AND t.deleted_at IS NULL WHERE ${ELIGIBLE_STATE} AND json_extract(s.value,'$.retryAfter')>?`,
        )
        .get(this.passAt),
      due = row?.due === null || row?.due === undefined ? undefined : Number(row.due);
    return due !== undefined && Number.isFinite(due) ? Math.max(1, due - this.now()) : undefined;
  }
  abort() {
    this.controller?.abort();
  }
  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.abort();
    await this.active;
    await this.loop;
  }
  async record(messageId: string): Promise<void> {
    await this.ready;
    let queued = false as boolean; // set inside the transaction callback, which TypeScript cannot see
    const open = await this.nothingHidden();
    await this.store.transaction(async () => {
      queued = false;
      const row = await this.store.db
        .prepare("SELECT value FROM assistant_messages WHERE id=? AND deleted_at IS NULL")
        .get(messageId);
      if (!row) return;
      const message = JSON.parse(row.value) as AssistantMessage,
        added = await this.store.db
          .prepare(
            "INSERT OR IGNORE INTO assistant_summary_queue(message_id,thread_id) VALUES(?,?)",
          )
          .run(message.id, message.threadId);
      if (!Number(added.changes)) return;
      const state = await this.state(message.threadId),
        interval = assistantPolicy(await this.ports.profile()).summaryRefreshMessages;
      if (state.blocked === "unknown") return;
      const rows = await this.rows(message.threadId, position(state, open).cursor, interval);
      if (rows.length >= interval) {
        if (state.blocked === "source") {
          const key = await this.currentSourceKey(message.threadId, state, interval, rows, open);
          if (state.sourceKey !== undefined && key === state.sourceKey) return;
          const legacyUnkeyed = state.sourceKey === undefined;
          await this.writeState(message.threadId, {
            ...state,
            pending: legacyUnkeyed ? false : true,
            blocked: legacyUnkeyed ? "source" : undefined,
            sourceKey: undefined,
            sourceAttempts: undefined,
            retryAfter: undefined,
            public:
              legacyUnkeyed || state.public?.status === "working"
                ? state.public
                : this.status("pending"),
          });
          queued = true;
          return;
        }
        await this.writeState(message.threadId, {
          ...state,
          pending: true,
          public: state.public?.status === "working" ? state.public : this.status("pending"),
        });
        queued = true;
      }
    }, "critical");
    // Only after the commit, so the pass it wakes can read the pending state.
    if (queued) this.wake();
  }
  /**
   * Re-enables a source-blocked thread immediately when a meaningful source input changes
   * (deleted/restored message, updated summary, or changed refresh batch size).
   */
  async notifySourceChanged(threadId?: string, force = false): Promise<void> {
    await this.ready;
    const ids = threadId
      ? [threadId]
      : (
          await this.store.db.readScope(() =>
            this.store.db
              .prepare(
                "SELECT thread_id AS id FROM assistant_summary_states WHERE json_extract(value,'$.blocked')='source'",
              )
              .all(),
          )
        ).map((row) => String(row.id));
    if (!ids.length) return;
    const interval = assistantPolicy(await this.ports.profile()).summaryRefreshMessages;
    const open = await this.nothingHidden();
    let woke = false;
    for (const id of ids) {
      const check = await this.store.db.readScope(async () => {
        const state = await this.state(id);
        if (state.blocked !== "source") return undefined;
        const rows = await this.rows(id, position(state, open).cursor, interval);
        let changed = force || !state.sourceKey;
        if (!changed) {
          const key = await this.currentSourceKey(id, state, interval, rows, open);
          changed = key !== state.sourceKey;
        }
        return changed ? { state, readyToRetry: rows.length >= interval } : undefined;
      });
      if (!check) continue;
      await this.store.transaction(async () => {
        const current = await this.state(id);
        if (
          current.blocked !== "source" ||
          current.epoch !== check.state.epoch ||
          current.cursor !== check.state.cursor
        )
          return;
        await this.writeState(id, {
          ...current,
          sourceKey: undefined,
          sourceAttempts: undefined,
          retryAfter: check.readyToRetry ? undefined : current.retryAfter,
        });
      }, "critical");
      if (check.readyToRetry) woke = true;
    }
    if (woke) this.wake();
  }
  async refresh(threadId: string, requestId: string): Promise<void> {
    await this.ready;
    await this.store.transaction(async () => {
      const requestKey = hash([threadId, requestId]);
      if (
        await this.store.db
          .prepare("SELECT 1 FROM assistant_summary_requests WHERE id=?")
          .get(requestKey)
      )
        return;
      if (
        !(await this.store.db
          .prepare("SELECT 1 FROM assistant_threads WHERE id=? AND deleted_at IS NULL")
          .get(threadId))
      )
        throw new Error("The conversation is unavailable.");
      await this.store.db
        .prepare("INSERT INTO assistant_summary_requests(id,thread_id) VALUES(?,?)")
        .run(requestKey, threadId);
      const state = await this.state(threadId);
      await this.writeState(threadId, {
        ...state,
        pending: true,
        manual: true,
        blocked: undefined,
        sourceKey: undefined,
        sourceAttempts: undefined,
        retryAfter: undefined,
        requests: [...new Set([...(state.requests ?? []), requestKey])].slice(0, 20),
        public: this.status("pending"),
      });
    }, "critical");
    this.wake();
  }
  async clear(threadId: string): Promise<void> {
    await this.ready;
    if (this.activeThread === threadId) this.abort();
    await this.store.transaction(async () => {
      const state = await this.state(threadId),
        row = await this.store.db
          .prepare(
            "SELECT max(sequence) AS sequence FROM assistant_summary_queue WHERE thread_id=?",
          )
          .get(threadId);
      await this.writeState(threadId, {
        ...state,
        epoch: state.epoch + 1,
        cursor: Number(row?.sequence ?? state.cursor),
        open: undefined,
        pending: false,
        manual: false,
        blocked: undefined,
        sourceKey: undefined,
        sourceAttempts: undefined,
        retryAfter: undefined,
        requests: [],
        public: this.status("ready"),
      });
    }, "critical");
  }
  private async resolveValidProjects(projectIds: Iterable<string>): Promise<Set<string>> {
    const valid = new Set<string>();
    for (const projectId of new Set(projectIds)) {
      try {
        await this.store.project(projectId);
        valid.add(projectId);
      } catch {
        /* Missing project invalidates any proof referencing it. */
      }
    }
    return valid;
  }
  private artifactProof(
    threadId: string,
    text: string,
    artifact: Artifact | undefined,
    explicitId: boolean,
    validProjects: ReadonlySet<string>,
  ): AssistantThreadSummaryProof | undefined {
    if (
      !artifact ||
      artifact.unproven ||
      artifact.threadId !== threadId ||
      artifact.textHash !== hash(artifact.text) ||
      (!explicitId && artifact.textHash !== hash(text))
    )
      return;
    if (artifact.proof.projectIds.some((projectId) => !validProjects.has(projectId))) return;
    return { ...artifact.proof, projectIds: [...artifact.proof.projectIds] };
  }
  private extractSourceProofs(
    threadId: string,
    artifact: Artifact | undefined,
  ):
    | {
        projectProofs: { projectId: string; cwd: string }[];
        accountProofs: { accountId: string; version: string }[];
        nativeProofs?: NativeLibraryProof[];
      }
    | undefined {
    if (
      !artifact ||
      artifact.threadId !== threadId ||
      artifact.textHash !== hash(artifact.text) ||
      !artifact.projectProofs ||
      !artifact.accountProofs ||
      artifact.proof.projectIds.some(
        (projectId) => !artifact.projectProofs!.some((proof) => proof.projectId === projectId),
      )
    )
      return undefined;
    return {
      projectProofs: artifact.projectProofs,
      accountProofs: artifact.accountProofs,
      ...(artifact.nativeProofs?.length ? { nativeProofs: artifact.nativeProofs } : {}),
    };
  }
  async proof(
    threadId: string,
    text: string,
    id?: string,
  ): Promise<AssistantThreadSummaryProof | undefined> {
    await this.ready;
    return this.store.db.readScope(async () => {
      const artifact = await this.artifact(id ?? (await this.state(threadId)).artifactId);
      if (!artifact) return;
      const validProjects = await this.resolveValidProjects(artifact.proof.projectIds);
      return this.artifactProof(threadId, text, artifact, Boolean(id), validProjects);
    });
  }
  /** The fuller summary, unless the shown one already covers more of the conversation. */
  async open(
    threadId: string,
  ): Promise<{ text: string; unproven?: true; id: string; projectIds: string[] } | undefined> {
    await this.ready;
    return this.store.db.readScope(async () => {
      const state = await this.state(threadId);
      if (!state.open?.artifactId || state.open.cursor < state.cursor) return;
      const artifact = await this.artifact(state.open.artifactId);
      if (!artifact || !(await this.intact(threadId, artifact))) return;
      return {
        text: artifact.text,
        ...(artifact.unproven ? { unproven: true as const } : {}),
        id: artifact.proof.id,
        projectIds: [...artifact.proof.projectIds],
      };
    });
  }
  /** A summary a running request read still stands, also after a newer one replaced it. */
  async retained(threadId: string, id: string): Promise<boolean> {
    await this.ready;
    return this.store.db.readScope(async () => {
      const artifact = await this.artifact(id);
      return !!artifact && (await this.intact(threadId, artifact));
    });
  }
  private async intact(threadId: string, artifact: Artifact): Promise<boolean> {
    const { projectIds } = artifact.proof;
    return (
      artifact.threadId === threadId &&
      artifact.textHash === hash(artifact.text) &&
      (await this.resolveValidProjects(projectIds)).size === new Set(projectIds).size
    );
  }
  async sourceProofs(
    threadId: string,
    id: string,
  ): Promise<
    | {
        projectProofs: { projectId: string; cwd: string }[];
        accountProofs: { accountId: string; version: string }[];
        nativeProofs?: NativeLibraryProof[];
      }
    | undefined
  > {
    const artifact = await this.store.db.readScope(() => this.artifact(id));
    return this.extractSourceProofs(threadId, artifact);
  }
  async projection(thread: AssistantThread): Promise<AssistantThread> {
    await this.ready;
    const { summaryProof: _, summaryState: __, ...raw } = thread;
    const { state, artifact, validProjects } = await this.store.db.readScope(async () => {
      const state = await this.state(thread.id);
      const artifact = await this.artifact(state.artifactId);
      const validProjects = artifact
        ? await this.resolveValidProjects(artifact.proof.projectIds)
        : new Set<string>();
      return { state, artifact, validProjects };
    });
    const proof = this.artifactProof(thread.id, thread.summary, artifact, false, validProjects);
    if (thread.summary && this.ports.validateSourceProofs) {
      const sources = proof ? this.extractSourceProofs(thread.id, artifact) : undefined;
      if (!sources || !(await this.ports.validateSourceProofs(thread.id, sources)))
        return {
          ...raw,
          summary: "",
          summaryState: this.status(
            "blocked",
            "Summary source access changed or needs a verified rebuild.",
          ),
        };
    }
    return {
      ...raw,
      ...(proof ? { summaryProof: proof } : {}),
      ...(state.public ? { summaryState: state.public } : {}),
    };
  }
  // Snapshot listings drop the proof and summary text, so threads that need no source
  // validation only resolve their state badge. Summary-bearing threads keep full proof
  // validation because validation can downgrade their badge to "blocked". All state and
  // artifact reads batch in one readScope to avoid N+1 writer-queue queries.
  async listingProjections(threads: readonly AssistantThread[]): Promise<AssistantThread[]> {
    if (!threads.length) return [];
    await this.ready;
    const validate = this.ports.validateSourceProofs;
    const { stateByThread, artifactById, validProjects } = await this.store.db.readScope(
      async () => {
        const stateByThread = await this.states(threads.map((thread) => thread.id));
        const artifactIds: string[] = [];
        if (validate) {
          for (const thread of threads) {
            if (!thread.summary) continue;
            const artifactId = stateByThread.get(thread.id)?.artifactId;
            if (artifactId) artifactIds.push(artifactId);
          }
        }
        const artifactById = artifactIds.length
          ? await this.artifacts(artifactIds)
          : new Map<string, Artifact>();
        const projectIds = new Set<string>();
        for (const artifact of artifactById.values())
          for (const projectId of artifact.proof.projectIds) projectIds.add(projectId);
        const validProjects = projectIds.size
          ? await this.resolveValidProjects(projectIds)
          : new Set<string>();
        return { stateByThread, artifactById, validProjects };
      },
    );
    return Promise.all(
      threads.map(async (thread) => {
        const { summaryProof: _, summaryState: __, ...raw } = thread;
        const state = stateByThread.get(thread.id);
        if (thread.summary && validate) {
          const artifact = state?.artifactId ? artifactById.get(state.artifactId) : undefined;
          const proof = this.artifactProof(
            thread.id,
            thread.summary,
            artifact,
            false,
            validProjects,
          );
          const sources = proof ? this.extractSourceProofs(thread.id, artifact) : undefined;
          if (!sources || !(await validate(thread.id, sources)))
            return {
              ...raw,
              summary: "",
              summaryState: this.status(
                "blocked",
                "Summary source access changed or needs a verified rebuild.",
              ),
            };
          return {
            ...raw,
            ...(proof ? { summaryProof: proof } : {}),
            ...(state?.public ? { summaryState: state.public } : {}),
          };
        }
        return { ...raw, ...(state?.public ? { summaryState: state.public } : {}) };
      }),
    );
  }
  async listingProjection(thread: AssistantThread): Promise<AssistantThread> {
    return (await this.listingProjections([thread]))[0];
  }
  async drain(): Promise<void> {
    await this.ready;
    if (this.closed) return;
    await this.pass();
  }
  /** One pass over due candidates; true when it handled one, so more may be waiting. */
  private pass(): Promise<boolean> {
    if (this.active) return this.active;
    const run = this.run().finally(() => {
      if (this.active === run) this.active = undefined;
    });
    this.active = run;
    return run;
  }
  private async block(
    threadId: string,
    state: State,
    kind: State["blocked"],
    message: string,
    options: { capacityKey?: string; sourceKey?: string } = {},
  ) {
    const sameSource =
      kind === "source" &&
      !state.manual &&
      state.blocked === "source" &&
      options.sourceKey !== undefined &&
      state.sourceKey === options.sourceKey;
    const sourceAttempts =
      kind === "source" ? (sameSource ? (state.sourceAttempts ?? 1) + 1 : 1) : undefined;
    const retryDelay = kind === "source" ? sourceRetryDelay(sourceAttempts!) : BLOCK_RETRY_MS;
    await this.writeState(threadId, {
      ...state,
      pending: false,
      manual: kind === "source" || kind === "unknown" ? false : state.manual,
      blocked: kind,
      capacityKey: kind === "capacity" ? options.capacityKey : undefined,
      sourceKey: kind === "source" ? options.sourceKey : undefined,
      sourceRecheckAt: kind === "source" ? this.now() + SOURCE_BLOCK_MAX_RETRY_MS : undefined,
      sourceAttempts,
      retryAfter: kind === "unknown" ? undefined : this.now() + retryDelay,
      public: this.status("blocked", message),
    });
  }
  /** Handles at most one due thread; resolves true when it did (every such path changes its state). */
  private async run(): Promise<boolean> {
    this.passAt = this.now();
    const candidates = await this.store.db
      .prepare(
        `SELECT s.thread_id AS id FROM assistant_summary_states s JOIN assistant_threads t ON t.id=s.thread_id AND t.deleted_at IS NULL WHERE ${ELIGIBLE_STATE} AND coalesce(json_extract(s.value,'$.retryAfter'),0)<=? ORDER BY CASE WHEN json_extract(s.value,'$.pending')=1 OR json_extract(s.value,'$.manual')=1 THEN 0 ELSE 1 END,t.updated_at LIMIT 20`,
      )
      .all(this.passAt);
    if (!candidates.length) return false;
    const profile = await this.ports.profile(),
      interval = assistantPolicy(profile).summaryRefreshMessages;
    for (const candidate of candidates) {
      if (this.closed) return false;
      const threadId = String(candidate.id),
        state = await this.state(threadId);
      if (
        state.blocked === "unknown" ||
        state.public?.status === "working" ||
        (state.retryAfter && state.retryAfter > this.now())
      )
        continue;
      const open = await this.nothingHidden(),
        base = position(state, open),
        /** Continues the fuller summary, so the shown one stays as it is. */
        fuller = open && !!state.open;
      const rows = await this.rows(threadId, base.cursor, interval);
      if (!state.manual && rows.length < interval) continue;
      const threadRow = await this.store.db
        .prepare("SELECT value FROM assistant_threads WHERE id=? AND deleted_at IS NULL")
        .get(threadId);
      if (!threadRow) continue;
      const thread = JSON.parse(threadRow.value) as AssistantThread,
        shown = await this.artifact(state.artifactId),
        previous = fuller ? await this.artifact(base.artifactId) : shown,
        currentSourceKey = this.sourceKey(state, interval, thread, previous, rows, open);
      if (
        state.blocked === "source" &&
        !state.manual &&
        state.sourceKey !== undefined &&
        state.sourceKey === currentSourceKey &&
        // Access may recover without a message version change. Always revalidate at the cap.
        state.sourceRecheckAt !== undefined &&
        state.sourceRecheckAt > this.now()
      ) {
        const attempts = (state.sourceAttempts ?? 1) + 1;
        const delayed = {
          ...state,
          pending: false,
          sourceAttempts: attempts,
          retryAfter: Math.min(state.sourceRecheckAt, this.now() + sourceRetryDelay(attempts)),
        };
        // A manual refresh or a source change during the reads must win over this delay.
        await this.store.db
          .prepare("UPDATE assistant_summary_states SET value=? WHERE thread_id=? AND value=?")
          .run(JSON.stringify(delayed), threadId, JSON.stringify(state));
        continue;
      }
      const admission = await this.ports.admission();
      if (!admission) {
        await this.block(
          threadId,
          state,
          "budget",
          "Summary generation is waiting for enabled settings, working hours, a configured reply model or token capacity.",
        );
        return true;
      }
      if (
        state.blocked === "capacity" &&
        state.capacityKey === admission.capacityKey &&
        !state.manual
      ) {
        await this.writeState(threadId, { ...state, retryAfter: this.now() + BLOCK_RETRY_MS });
        continue;
      }
      const messages: AssistantMessage[] = [],
        projects = new Set(previous?.proof.projectIds ?? []);
      if (thread.projectId) projects.add(thread.projectId);
      if (
        (previous && previous.textHash !== hash(previous.text)) ||
        (shown && shown.textHash !== hash(thread.summary))
      ) {
        await this.block(
          threadId,
          state,
          "source",
          "The verified summary no longer matches this conversation.",
          { sourceKey: currentSourceKey },
        );
        if (state.blocked === "source" && !state.manual) continue;
        return true;
      }
      if (thread.summary && !shown) {
        await this.block(
          threadId,
          state,
          "source",
          "The existing summary has no verified source artifact. Clear or replace it explicitly before refreshing.",
          { sourceKey: currentSourceKey },
        );
        if (state.blocked === "source" && !state.manual) continue;
        return true;
      }
      let sourceFailed = false,
        unproven = fuller && previous?.unproven === true,
        leftOut = false;
      for (const row of rows) {
        const message = await this.ports.message(String(row.message_id));
        // A message trashed or purged after the queue read is omitted from the summary; any
        // other unreadable source stays a block so a live source is never summarized blindly.
        if (!message && !(await this.live(String(row.message_id)))) continue;
        const placeless = !!message && unprovenMessage(message);
        if (!message || message.threadId !== threadId || !(message.projectIds || placeless)) {
          await this.block(
            threadId,
            state,
            "source",
            "Some conversation sources cannot be verified. Restore or clear their source before updating the summary.",
            { sourceKey: currentSourceKey },
          );
          sourceFailed = true;
          break;
        }
        if (placeless && !open) {
          leftOut = true;
          continue;
        }
        unproven ||= placeless;
        messages.push(message);
        for (const id of message.projectIds ?? message.visibilityProjectIds ?? []) projects.add(id);
      }
      if (sourceFailed) {
        if (state.blocked === "source" && !state.manual) continue;
        return true;
      }
      /** The state after this pass read up to `cursor`. What it had to leave out while a project
       * was hidden is read later, once nothing is. */
      const advanced = (current: State, cursor: number, artifactId?: string): State =>
        fuller || unproven
          ? { ...current, open: { artifactId: artifactId ?? base.artifactId, cursor } }
          : {
              ...current,
              cursor,
              ...(artifactId ? { artifactId } : {}),
              ...(leftOut && !current.open ? { open: { ...base } } : {}),
            };
      if (rows.length && !messages.length) {
        // Every queued source was omitted: move past them instead of re-reading them each minute.
        await this.store.transaction(async () => {
          const current = await this.state(threadId);
          if (current.epoch !== state.epoch || position(current, open).cursor !== base.cursor)
            return;
          await this.writeState(threadId, {
            ...advanced(current, Number(rows.at(-1)!.sequence)),
            pending: false,
            manual: false,
            blocked: undefined,
            sourceKey: undefined,
            sourceAttempts: undefined,
            retryAfter: undefined,
            requests: [],
            public: this.status("ready"),
          });
        }, "critical");
        continue;
      }
      if (!messages.length && !previous) {
        await this.writeState(threadId, {
          ...state,
          pending: false,
          manual: false,
          blocked: undefined,
          sourceKey: undefined,
          sourceAttempts: undefined,
          retryAfter: undefined,
          requests: [],
          public: this.status("ready"),
        });
        return true;
      }
      const allowed = async () => {
        if (unproven && !(await this.nothingHidden())) return false;
        for (const id of projects) {
          try {
            await this.store.project(id);
          } catch {
            return false;
          }
          if (!(await this.ports.visible(id))) return false;
        }
        return true;
      };
      if (projects.size > 1000 || !(await allowed())) {
        await this.block(
          threadId,
          state,
          "privacy",
          "A conversation source is hidden, locked or has no fresh owner privacy signal.",
        );
        return true;
      }
      const priorProofs = previous
        ? await this.sourceProofs(threadId, previous.proof.id)
        : undefined;
      if (previous && this.ports.sourceProofs && !priorProofs) {
        await this.block(
          threadId,
          state,
          "source",
          "The existing summary has no complete source identity proof. Clear or rebuild it explicitly.",
          { sourceKey: currentSourceKey },
        );
        if (state.blocked === "source" && !state.manual) continue;
        return true;
      }
      let sourceProofs:
        | {
            projectProofs: { projectId: string; cwd: string }[];
            accountProofs: { accountId: string; version: string }[];
            nativeProofs?: NativeLibraryProof[];
          }
        | undefined;
      try {
        sourceProofs = await this.ports.sourceProofs?.(messages, [...projects], priorProofs);
      } catch {
        await this.block(threadId, state, "privacy", "Conversation source access is unavailable.");
        return true;
      }
      const instructions = await this.ports.instructions(),
        previousText = previous?.text ?? "",
        available = Math.max(
          40,
          Math.floor(
            (admission.tokenCap * 4 * 0.6 -
              Buffer.byteLength(previousText, "utf8") -
              Buffer.byteLength(instructions, "utf8") -
              1000) /
              Math.max(1, messages.length),
          ),
        ),
        perMessage = Math.min(1000, available),
        input = messages.map((message) => ({
          ...message,
          text: bounded(message.text, perMessage),
        })),
        truncated = input.some((message, index) => message.text !== messages[index].text),
        id = randomUUID(),
        intent: Intent = {
          id,
          threadId,
          epoch: state.epoch,
          status: "running",
          day: admission.day,
          tokenCap: admission.tokenCap,
          capacityKey: admission.capacityKey,
          previousArtifactId: base.artifactId,
          sourceIds: messages.map((message) => message.id),
          sourceHashes: messages.map(sourceHash),
          throughSequence: Number(rows.at(-1)?.sequence ?? base.cursor),
          requestKeys: state.requests ?? [],
        };
      await this.store.transaction(async () => {
        const current = await this.state(threadId);
        if (current.epoch !== state.epoch || position(current, open).cursor !== base.cursor)
          throw new Error("Summary source changed before admission.");
        await this.ports.reserve(id, admission);
        await this.writeIntent(intent);
        for (const requestKey of intent.requestKeys)
          await this.store.db
            .prepare(
              "UPDATE assistant_summary_requests SET operation_id=? WHERE id=? AND operation_id IS NULL",
            )
            .run(id, requestKey);
        await this.writeState(threadId, {
          ...current,
          pending: false,
          manual: false,
          requests: [],
          public: this.status("working"),
        });
      }, "critical");
      const controller = new AbortController();
      this.controller = controller;
      this.activeThread = threadId;
      let invoked = false,
        observedTokens: number | undefined;
      try {
        await this.store.db.checkAuthorization();
        for (let index = 0; index < messages.length; index++) {
          const source = await this.ports.message(messages[index].id);
          if (!source || sourceHash(source) !== intent.sourceHashes[index])
            throw new Error("Summary source changed before the model read.");
        }
        if (!(await allowed()) || this.closed)
          throw new Error("Summary privacy changed before the model read.");
        controller.signal.throwIfAborted();
        const generate = async (valid: () => boolean) => {
          if (!valid()) throw new Error("Summary source access changed.");
          invoked = true;
          return this.ports.generate({
            profile: admission.profile,
            thread: { ...thread, summary: previousText },
            messages: input,
            instructions,
            tokenCap: admission.tokenCap,
            operationId: id,
            signal: controller.signal,
          });
        };
        const result =
          sourceProofs && this.ports.withDisclosure
            ? await this.ports.withDisclosure(threadId, sourceProofs, generate)
            : await generate(() => true);
        observedTokens =
          result.tokens !== undefined && Number.isFinite(result.tokens)
            ? Math.max(0, Math.ceil(result.tokens))
            : undefined;
        controller.signal.throwIfAborted();
        const tokens = observedTokens ?? admission.tokenCap;
        const text = bounded(await this.ports.safeOutput(result.text), 6000);
        if (!text.trim()) throw new Error("No conversation summary was returned.");
        if (!(await allowed())) throw new Error("Summary privacy changed before commit.");
        for (let index = 0; index < messages.length; index++) {
          const current = await this.ports.message(messages[index].id);
          if (!current || sourceHash(current) !== intent.sourceHashes[index])
            throw new Error("Summary source changed before commit.");
        }
        const commit = async (valid: () => boolean) =>
          this.store.transaction(async () => {
            if (!valid()) throw new Error("Summary source access changed.");
            controller.signal.throwIfAborted();
            for (let index = 0; index < messages.length; index++) {
              const source = await this.ports.message(messages[index].id);
              if (!source || sourceHash(source) !== intent.sourceHashes[index])
                throw new Error("Summary source changed at commit.");
            }
            const current = await this.state(threadId),
              currentThreadRow = await this.store.db
                .prepare(
                  "SELECT value,version FROM assistant_threads WHERE id=? AND deleted_at IS NULL",
                )
                .get(threadId);
            if (
              current.epoch !== intent.epoch ||
              current.cursor !== state.cursor ||
              current.artifactId !== state.artifactId ||
              current.open?.cursor !== state.open?.cursor ||
              current.open?.artifactId !== state.open?.artifactId ||
              !currentThreadRow
            )
              throw new Error("Summary source changed before commit.");
            const currentThread = JSON.parse(currentThreadRow.value) as AssistantThread;
            if (
              currentThread.projectId !== thread.projectId ||
              currentThread.summary !== thread.summary
            )
              throw new Error("The current summary changed before commit.");
            const proof: AssistantThreadSummaryProof = {
                id,
                version: (previous?.proof.version ?? 0) + 1,
                projectIds: [...projects].sort(),
                throughMessageId: messages.at(-1)?.id ?? previous!.proof.throughMessageId,
                messageCount: (previous?.proof.messageCount ?? 0) + messages.length,
                createdAt: this.now(),
                inputTruncated: !!previous?.proof.inputTruncated || truncated,
                omittedMessages: previous?.proof.omittedMessages ?? 0,
              },
              artifact: Artifact = {
                proof,
                threadId,
                text,
                textHash: hash(text),
                ...(unproven ? { unproven: true as const } : {}),
                throughSequence: intent.throughSequence,
                sourceHashes: messages.map((message) =>
                  hash([hash(message.id), sourceHash(message)]),
                ),
                ...(sourceProofs
                  ? {
                      projectProofs: sourceProofs.projectProofs,
                      accountProofs: sourceProofs.accountProofs,
                      nativeProofs: sourceProofs.nativeProofs ?? [],
                    }
                  : {}),
                ...(previous ? { previousArtifactId: previous.proof.id } : {}),
              };
            await this.store.db
              .prepare("INSERT INTO assistant_summary_artifacts(id,value) VALUES(?,?)")
              .run(id, JSON.stringify(artifact));
            if (!fuller && !unproven) {
              const updated = {
                ...currentThread,
                summary: text,
                version: currentThread.version + 1,
              };
              delete updated.summaryProof;
              delete updated.summaryState;
              const saved = await this.store.db
                .prepare(
                  "UPDATE assistant_threads SET value=?,version=? WHERE id=? AND version=? AND deleted_at IS NULL",
                )
                .run(JSON.stringify(updated), updated.version, threadId, currentThreadRow.version);
              if (Number(saved.changes) !== 1)
                throw new Error("The conversation changed before summary commit.");
            }
            const pending =
              current.pending ||
              (await this.rows(threadId, intent.throughSequence, interval)).length >= interval;
            await this.writeState(threadId, {
              ...advanced(current, intent.throughSequence, id),
              blocked: undefined,
              sourceKey: undefined,
              sourceAttempts: undefined,
              retryAfter: undefined,
              pending,
              public: pending ? this.status("pending") : this.status("ready"),
            });
            await this.writeIntent({ ...intent, status: "complete" });
            await this.ports.settle(
              id,
              intent.day,
              intent.tokenCap,
              tokens,
              result.tokens === undefined,
            );
            await this.ports.event("conversation.summaryUpdated", tokens);
            if (!valid()) throw new Error("Summary source access changed.");
          }, "critical");
        if (sourceProofs && this.ports.withDisclosure)
          await this.ports.withDisclosure(threadId, sourceProofs, commit);
        else await commit(() => true);
      } catch (error) {
        const preflight = !!(
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "ASSISTANT_TEXT_PREFLIGHT_TOO_LARGE"
          ),
          zero = !invoked || preflight;
        await this.store.db.runRecoveryBookkeeping(() =>
          this.store.transaction(async () => {
            await this.writeIntent({ ...intent, status: zero ? "refused" : "unknown" });
            await this.ports.settle(
              id,
              intent.day,
              intent.tokenCap,
              zero ? 0 : (observedTokens ?? intent.tokenCap),
              !zero && observedTokens === undefined,
            );
            const current = await this.state(threadId);
            if (current.epoch === intent.epoch)
              await this.block(
                threadId,
                current,
                zero ? (preflight ? "capacity" : "privacy") : "unknown",
                zero
                  ? preflight
                    ? "The summary did not fit its current capacity. Change settings or refresh explicitly."
                    : "No model was called. Summary generation is waiting for current source access or enabled settings."
                  : "The summary attempt could not be confirmed. Refresh explicitly to request a new attempt.",
                { capacityKey: admission.capacityKey },
              );
            await this.ports.event(
              zero ? "conversation.summaryDeferred" : "conversation.summaryUnknown",
              zero ? 0 : (observedTokens ?? intent.tokenCap),
            );
          }, "critical"),
        );
      } finally {
        if (this.controller === controller) {
          this.controller = undefined;
          this.activeThread = undefined;
        }
      }
      return true;
    }
    return false;
  }
}
