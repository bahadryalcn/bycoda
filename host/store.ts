import { isEqualOrInside } from "../src/shared/lib/paths";
import { isProjectlessScope, PROJECTLESS_SCOPE } from "./sessions/projectless-scope";
import { sessionWidgetContext } from "./sessions/session-widget-context";
import { writtenByAgent } from "../src/features/sessions/model/agentText";
import { resumePromptKind } from "../src/features/sessions/model/userPromptText";
import { sessionMetadataUpdate, type SessionMetadataPatch } from "./sessions/session-metadata";
import {
  hasNewNeedsInput,
  sessionAttention,
  sessionUnread,
  sessionAttentionListFields,
  sessionAttentionSummary,
} from "./sessions/session-attention";
import {
  decodeDelegationParent,
  sessionBackgroundOwner,
  DELEGATION_PARENT_KEY,
  STARTED_BY_KEY,
} from "../src/shared/model/host-contracts/delegation";
import { checkpointWrites } from "./storage/checkpoint-writes";
import { prefetchColdSession } from "./storage/cold-session-read";
import { SessionChangeVersions } from "./storage/session-change-versions";
import {
  assertNextRevision,
  isStorageConstraintFailure,
  persistenceRetryDelay,
  reportPersistenceFailure,
  UNWRITTEN_REVISION_LIMIT,
} from "./storage/session-revision";
import { trimSessionEvents } from "./storage/event-retention";
import { withShortBusyTimeout } from "./storage/short-busy-timeout";
import { scheduleHostDbMaintenance } from "./storage/host-db-maintenance";
import { scheduleEventCompaction } from "./storage/event-compaction-task";
import { SessionReadProcesses } from "./session-read-process";
import {
  compactCommandReceipts,
  hasReceiptsToPrune,
  initializeCommandReceiptRetention,
  deleteExpiredReceiptFences,
  readCommandReceipt,
  readWorkspaceReceipt,
} from "./storage/command-receipt-retention";
import {
  initializeWorkspaceSessionProbe,
  startupSessionStates,
} from "./storage/workspace-session-probe";
import { dispatchCommittedEffect, TransactionEffects } from "./storage/transaction-effects";
import { ProjectIdentityFence } from "./projects/project-identity-fence";
import { ChangeSignal } from "./changeSignal";
import { cachedSessionListMetrics, carryProviderHistory } from "./sessions/provider-history-cache";
import { hostTurnWait } from "./sessions/session-waits";
import { sessionNotFound } from "./sessions/session-authority";
import { assistantJobSessionBelongs } from "./assistant/work/assistant-job-scope";
import type { AssistantJob } from "../src/shared/model/host-contracts/assistant";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  assertHostAuthority,
  HostAuthorityFenceError,
  initializeHostAuthorityFence,
  withHostAuthorityPermit,
} from "./storage/authority-fence";
import {
  assertProfileNotStaged,
  captureHostSnapshot,
  type HostSnapshotManifest,
} from "./storage/snapshots";
import { normalizeProjectPath } from "./desktop/project-path";
import { selectCanonicalProject, workFolderKey } from "./domains/projects/work-visibility";
import {
  loadProjectMoves,
  mergeDuplicateProjects,
  PROJECT_MERGE_SCHEMA,
} from "./projects/merge-duplicate-projects";
import { rehomeProjectFiles } from "./projects/merged-project-files";
import { rewriteProjectIds } from "./projects/project-id-rewrite";
import type { DeviceProofBinding, DeviceReplacement } from "./security/device-proof";
import {
  isSessionErrorBlock,
  listedSessionTurnStatus,
  sessionTurnStatus,
} from "../src/features/sessions/model/sessionIssue";
import { isOwnerStopNotice } from "../src/features/sessions/model/turnInterruption";
import { StoreDatabase } from "./store-db";
import { initializeNativeDeliveryStore } from "./native-delivery/native-delivery-store";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { totalmem } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  CommandReceipt,
  HostProject,
  HostSession,
  HostSessionSummary,
  RemoteProvider,
  SessionSync,
} from "../src/features/connections/model/protocol";
import {
  questionAwaitsAnswer,
  sessionNeedsInput,
  type Block,
} from "../src/features/sessions/model/session";
import { changedBlocks } from "../src/features/sessions/model/blockChanges";
import { toolInlineVisual } from "../src/features/sessions/model/inlineVisual";
import { streamingTextUpdate } from "../src/features/sessions/model/stableBlocks";
import { snapshotWeight } from "../src/features/connections/model/snapshotWeight";
import { blockRevisions, materializeBlockRevisions } from "./sessions/block-revisions";
import type { BlockChanges } from "../src/features/sessions/model/blockChanges";
import type { UsageMetadataPage, UsageTurnMetadata } from "./usage/usage-report";
import { initUsageLedgerTables } from "./usage/ledger-schema";
import { syncSessionUsageToLedger } from "./usage/ledger-turn-sync";
import type {
  ManagedWorkspace,
  WorkspaceFeatureClaim,
  WorkspaceOperation,
  WorkspacePolicyOverride,
  WorkspaceState,
} from "./workspaces/workspace-contracts";
import type { WorkspaceActivityPersistence } from "./workspaces/workspace-activity-store";
import { replaceControlCharacters } from "../src/shared/lib/controlCharacters";
export { blockRevisions } from "./sessions/block-revisions";
// A machine can register over a hundred projects, and the phone reads them all every few seconds;
// the row budget below bounds memory, so this count must not evict projects a poll still needs.
/** `model` is "" for the provider default; only its absence marks a summary written before the field existed. */
const hasCurrentSummaryFields = (cached: HostSessionSummary): boolean =>
  typeof cached.model === "string" &&
  cached.needsInput !== undefined &&
  // A waiting row written before the kind existed is rebuilt once.
  (!cached.needsInput || cached.inputKind !== undefined) &&
  cached.providerSessionId !== undefined &&
  cached.providerHistory !== undefined &&
  (!cached.providerHistory.handedOffFrom || cached.providerHistory.stages !== undefined) &&
  cached.workedMs !== undefined &&
  cached.delegationParent !== undefined &&
  cached.unread !== undefined &&
  // Older idle rows used a placeholder failure category even when the turn stopped cleanly.
  !(
    cached.status === "idle" &&
    !cached.issue &&
    cached.widgetContext?.failureCategory === "failed"
  ) &&
  (cached.issue !== "failed" || listedSessionTurnStatus(cached) === "failed");
const SUMMARY_PROJECTS = 512;
const SUMMARY_ROWS = 100000;
// `CACHED_SESSION_BYTES` bounds memory. At 32 entries, listing one parent's
// subagent runs (30 children on a real Host) evicted the working set on every poll, and each
// miss re-parsed a snapshot or started a read helper process (a measured Host stall source).
const CACHED_SESSIONS = 128;
/**
 * Memory for parsed transcripts, as estimated by their weight. One long conversation can weigh
 * more than 32 MiB: with a flat 64 MiB, two of them evicted each other and everything else, and
 * every read parsed a whole snapshot inside the writer queue. 4 MiB per GiB of memory, 64-256.
 */
const CACHED_SESSION_BYTES =
  Math.min(256, Math.max(64, Math.floor(totalmem() / 1024 ** 3) * 4)) * 1024 * 1024;
type SummaryEntry = {
  version: number;
  external: number;
  rows: Map<string, HostSessionSummary>;
  /** Stored summary JSON each row was read from or written as; a row without one is reparsed. */
  raw: Map<string, string>;
  sorted?: HostSessionSummary[];
};
// Original request signatures compact after a week. Compact fences (the replay answer) are
// deleted only after their request id leaves the replay horizon (see command-receipt-retention).
const RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIPT_PRUNE_EVERY = 500;
/** Sync replay needs only a recent suffix of a session's events: a client further behind
 * gets the snapshot. Streaming `tool.updated` events carry whole tool blocks, so the row
 * count alone let one busy session keep megabytes (all of host.db: 185 MB of events). */
const EVENT_BYTES_PER_SESSION = 4 * 1024 * 1024;
/** The byte cap is re-measured after this much new event payload, not on every write. */
const EVENT_PRUNE_AFTER_BYTES = 512 * 1024;
// Saves caused only by streamed deltas ("soft") update memory at once but reach
// SQLite at most this often per session. Durability trade-off accepted by the
// owner: if the host process dies mid-stream, up to this much streamed text of
// the running turn may be lost and the turn is marked interrupted on restart.
// Every other save ("hard") writes immediately and flushes pending soft state
// first, so no hard event and no settled turn is ever lost.
const CHECKPOINT_MS = 1000;
/** Latest unwritten state of a session plus its event rows, in revision order. */
interface PendingWrite {
  authorityBlocked?: boolean;
  /** Consecutive failed checkpoints; spaces the retries out. */
  failures?: number;
  /** A constraint refused these rows: the timer stops, the state stays in memory. */
  unwritable?: boolean;
  /** Revision of the state this entry builds on, the newest one SQLite may already hold. */
  durableRevision: number;
  value: HostSession;
  events: { revision: number; event: unknown }[];
  changed: Map<string, Block>;
  structural: boolean;
  timer?: ReturnType<typeof setTimeout>;
}
// Persistent ordered aggregate: a content edit copies only O(log blocks) nodes.
// The representatives preserve the turn boundary, including a later steer or answer.
interface SummaryBlocks {
  left?: SummaryBlocks;
  right?: SummaryBlocks;
  user?: Block;
  executionPrompt?: Block;
  lastOwnerMessageAt?: number;
  error?: Block;
  reply?: Block;
  notice?: Block;
  draft: number;
  approval: number;
  shell: number;
  weight: number;
}
interface BlockIndex {
  positions: Map<string, number>;
  authors: Map<string, NonNullable<Block["author"]>>;
  /** Ids of the blocks with `agentText`. */
  marked: Set<string>;
  root: SummaryBlocks;
}
const blockIndexes = new WeakMap<Block[], BlockIndex>();
function aggregate(left: SummaryBlocks, right: SummaryBlocks): SummaryBlocks {
  return {
    left,
    right,
    user: right.user ?? left.user,
    executionPrompt: right.executionPrompt ?? left.executionPrompt,
    lastOwnerMessageAt: right.lastOwnerMessageAt ?? left.lastOwnerMessageAt,
    error: right.error ?? left.error,
    reply: right.reply ?? left.reply,
    notice: right.notice ?? left.notice,
    draft: left.draft + right.draft,
    approval: left.approval + right.approval,
    shell: left.shell + right.shell,
    weight: left.weight + right.weight,
  };
}
function blockSummary(block?: Block): SummaryBlocks {
  return {
    user: block?.role === "user" && !block.draft ? block : undefined,
    lastOwnerMessageAt:
      block?.role === "user" &&
      !block.draft &&
      !block.internal &&
      !writtenByAgent(block) &&
      !block.ciContext &&
      !block.secondOpinion &&
      !resumePromptKind(block.text ?? "") &&
      !block.questionAnswers &&
      !block.steerWaiting &&
      !block.followUpDelivery
        ? (block.ownerSubmittedAt ?? block.startedAt)
        : undefined,
    executionPrompt:
      block?.role === "user" && !block.draft && !block.continuationOf ? block : undefined,
    error: block && isSessionErrorBlock(block) ? block : undefined,
    reply: block?.role === "assistant" && block.text.trim() ? block : undefined,
    notice: block && (block.notice === "error" || isOwnerStopNotice(block)) ? block : undefined,
    draft: block?.role === "user" && block.draft ? 1 : 0,
    approval: block?.approval && !block.approval.decided ? 1 : 0,
    shell: block?.shell?.running || block?.shell?.terminationFailed ? 1 : 0,
    weight: block ? snapshotWeight(block) : 0,
  };
}
/** Cache weight from the block index, without walking the transcript again. */
function indexedWeight(value: HostSession): number {
  // The aggregate counts each block independently (a conservative estimate
  // even with shared children). Reserve space for array and revision keys.
  const {
    blockRevisions: _revisions,
    session: { blocks, ...session },
    ...metadata
  } = value;
  return (
    indexBlocks(blocks).root.weight + blocks.length * 128 + snapshotWeight({ ...metadata, session })
  );
}
function indexBlocks(blocks: Block[]): BlockIndex {
  const cached = blockIndexes.get(blocks);
  if (cached) return cached;
  const positions = new Map<string, number>();
  const authors = new Map<string, NonNullable<Block["author"]>>();
  const marked = new Set<string>();
  const build = (start: number, end: number): SummaryBlocks => {
    if (end - start <= 1) {
      const block = blocks[start];
      if (block) positions.set(block.id, start);
      if (block?.author) authors.set(block.id, block.author);
      if (block?.agentText) marked.add(block.id);
      return blockSummary(block);
    }
    const middle = (start + end) >>> 1;
    return aggregate(build(start, middle), build(middle, end));
  };
  const result = { positions, authors, marked, root: build(0, blocks.length) };
  blockIndexes.set(blocks, result);
  return result;
}
function patchBlockIndex(previous: Block[], blocks: Block[], changes?: BlockChanges): boolean {
  if (previous === blocks) return false;
  if (!changes || previous.length !== blocks.length) return true;
  const before = indexBlocks(previous);
  for (const [id, block] of changes) {
    const position = before.positions.get(id);
    if (!block || position === undefined || blocks[position] !== block) return true;
  }
  // BlockChanges describes payloads, not order (a reorder can have an empty
  // delta). Only the streaming lineage guarantees stable positions. Resolve
  // other arrays here at save time, never by scanning again at checkpoint.
  if (
    streamingTextUpdate(previous, blocks) === undefined &&
    blocks.some((block, position) => block.id !== previous[position].id)
  )
    return true;
  const patch = (
    node: SummaryBlocks,
    start: number,
    end: number,
    position: number,
  ): SummaryBlocks => {
    if (end - start <= 1) return blockSummary(blocks[position]);
    const middle = (start + end) >>> 1;
    return position < middle
      ? aggregate(patch(node.left!, start, middle, position), node.right!)
      : aggregate(node.left!, patch(node.right!, middle, end, position));
  };
  let root = before.root;
  let authors = before.authors;
  let marked = before.marked;
  for (const [id, block] of changes) {
    if (block?.author !== before.authors.get(id)) {
      if (authors === before.authors) authors = new Map(before.authors);
      if (block?.author) authors.set(id, block.author);
      else authors.delete(id);
    }
    if (!!block?.agentText !== before.marked.has(id)) {
      if (marked === before.marked) marked = new Set(before.marked);
      if (block?.agentText) marked.add(id);
      else marked.delete(id);
    }
  }
  for (const id of changes.keys()) root = patch(root, 0, blocks.length, before.positions.get(id)!);
  carryProviderHistory(previous, blocks, changes, before.positions);
  blockIndexes.set(blocks, { positions: before.positions, authors, marked, root });
  return false;
}
/** Cache invalidation only; the permanent authority journal remains the proof. */
/** What a paired device credential may do beyond authentication; see `deviceAuthority`. */
export type DeviceAuthority = {
  kind?: "phone" | "desktop";
  localDesktop: boolean;
  /** Whether this paired credential may read files outside registered projects. */
  readAllFiles?: boolean;
  /** The client key this credential is bound to; absent for devices paired before proofs. */
  binding?: DeviceProofBinding;
  /** Its first proof signed after the client saved it retires the earlier credential. */
  replacementPending?: true;
};

/** Paired desktops read outside registered projects by default unless the owner turns it off. */
function deviceReadAllFiles(row: {
  kind?: unknown;
  management?: unknown;
  read_all_files?: unknown;
}): boolean {
  if (Number(row.management) === 2) return false;
  if (row.read_all_files === 0 || row.read_all_files === 1) return Number(row.read_all_files) === 1;
  return row.kind === "desktop";
}

export type HostAuthorityChange = Readonly<{
  sessionId: string;
  authorityGeneration: number;
  phase: "host-active" | "aborted";
  projectId?: string;
}>;

type SessionStateMetadata = Pick<
  HostSession,
  "projectId" | "revision" | "status" | "authorityGeneration" | "createdAt"
>;

function stateMetadataOf(value: HostSession): SessionStateMetadata {
  return {
    projectId: value.projectId,
    revision: value.revision,
    status: value.status,
    authorityGeneration: value.authorityGeneration,
    createdAt: value.createdAt ?? value.updatedAt,
  };
}

export class HostStore {
  private readonly authorityContexts = new AsyncLocalStorage<ReadonlyMap<string, number>>();
  assertAuthority(sessionId: string, expectedGeneration?: number): Promise<boolean> {
    return this.db.scope(() => assertHostAuthority(this.db, sessionId, expectedGeneration));
  }
  /** Fence check for pure reads: answers from the latest committed head beside the writer queue. */
  assertAuthorityRead(sessionId: string, expectedGeneration?: number): Promise<boolean> {
    return this.db.readScope(() => assertHostAuthority(this.db, sessionId, expectedGeneration));
  }
  private async sessionWrite<T>(
    sessionId: string,
    expectedGeneration: number | undefined,
    work: (generation?: number) => Promise<T>,
    permit = true,
  ): Promise<T> {
    if (permit && !this.transactionActive)
      throw new Error("Host authority write permits require an active storage transaction.");
    const contexts = this.authorityContexts.getStore();
    const inherited = contexts?.get(sessionId);
    if (
      inherited !== undefined &&
      expectedGeneration !== undefined &&
      inherited !== expectedGeneration
    )
      throw new HostAuthorityFenceError();
    const generation = expectedGeneration ?? inherited;
    const execute = () => {
      const next = new Map(contexts);
      if (generation !== undefined) next.set(sessionId, generation);
      return this.authorityContexts.run(next, () => work(generation));
    };
    if (!permit) {
      await assertHostAuthority(this.db, sessionId, generation);
      return execute();
    }
    return withHostAuthorityPermit(this.db, sessionId, generation, execute);
  }
  /** Explicit generation only; never reads a head to invent caller authority. SQL-only callback. */
  withAuthorityGeneration<T>(
    sessionId: string,
    expectedGeneration: number | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.transaction(() => this.sessionWrite(sessionId, expectedGeneration, work));
  }
  readonly db: StoreDatabase;
  private readonly projectIdentityFence = new ProjectIdentityFence();
  /** Project identity writers must acquire their lease before SQL ownership. */
  withProjectIdentityWrite<T>(effect: () => Promise<T>): Promise<T> {
    if (this.db.ownsScope)
      return Promise.reject(
        new Error("Project identity write lease must be acquired before database ownership."),
      );
    return this.projectIdentityFence.write(effect);
  }
  withProjectIdentityRead<T>(
    proofs: { projectId: string; cwd: string }[],
    effect: (valid: () => boolean) => Promise<T>,
  ): Promise<T> {
    return this.projectIdentityFence.read(async (valid) => {
      for (const proof of proofs)
        if ((await this.project(proof.projectId)).cwd !== proof.cwd)
          throw new Error("Room project identity changed.");
      // The proofs come from the desktop, which vouches for the one folder it was asked about.
      const open = () =>
        valid() &&
        !proofs.some(({ projectId, cwd }) => this.mergedFolderProtected({ id: projectId, cwd }));
      if (!open()) throw new Error("Room project identity changed.");
      return effect(open);
    });
  }
  readonly ready: Promise<void>;
  private closePromise?: Promise<void>;
  environmentId = "";
  readonly attachmentDir: string;
  /**
   * The database, its SQLite sidecars and the attachment folder. Only SQLite may open the database
   * files: a plain open and close of one in this process drops every POSIX lock SQLite holds on it,
   * and another process can then rebuild the WAL index under a live mapping (SIGBUS).
   */
  readonly ownedPaths: readonly string[];
  // This process is the only session writer, so recently used snapshots are
  // served from memory instead of re-parsing whole transcripts. Callers must
  // treat returned values as immutable.
  private cache = new Map<string, HostSession>();
  private cacheWeights = new Map<string, number>();
  private stateMetadata = new Map<string, SessionStateMetadata>();
  private receiptWrites = 0;
  // token -> data_version at the moment its device row was last seen.
  private authCache = new Map<string, number>();
  private authGeneration = 0;
  private deviceLastSeen = new Map<string, number>();
  private pendingDeviceSeen = new Map<string, number>();
  private deviceSeenFlush?: Promise<void>;
  private pendingBefore?: Map<string, PendingWrite | undefined>;
  /** Values taken from `pending` whose checkpoint has not committed yet. */
  private readonly flushing = new Map<string, HostSession>();
  private snapshotPending(id: string): void {
    if (!this.pendingBefore || this.pendingBefore.has(id)) return;
    const entry = this.pending.get(id);
    this.pendingBefore.set(
      id,
      entry
        ? { ...entry, events: [...entry.events], changed: new Map(entry.changed), timer: undefined }
        : undefined,
    );
  }
  // Write-behind state, consulted before the cache and SQLite by every read.
  // Kept apart from the LRU cache so eviction can never drop unwritten data.
  private pending = new Map<string, PendingWrite>();
  private inTransaction = false;
  /** Bumped when a transaction's scope is abandoned; stale runs then leave shared state alone. */
  private transactionEpoch = 0;
  private readonly transactionEffects = new TransactionEffects();
  private flushedInTransaction: PendingWrite[] = [];
  /** Snapshot upserts issued so far; lets tests count checkpoints. */
  snapshotWrites = 0;
  /** Incremented whenever session metadata or content changes in this process. */
  private committedChangeVersion = 0;
  private transactionChanges = 0;
  private transactionProjectChanges = new Map<string, number>();
  get changeVersion(): number {
    return this.committedChangeVersion + (this.transactionActive ? this.transactionChanges : 0);
  }
  private bumpChangeVersion(): void {
    if (this.transactionActive) this.transactionChanges++;
    else this.committedChangeVersion++;
  }
  readonly changes = new ChangeSignal();
  /** Moves only when a project is registered; list reads reuse the registry until then. */
  projectRegistryVersion = 0;
  /** Ids of projects merged into another one; clients, links and transcripts still hold them. */
  private projectMoves: Awaited<ReturnType<typeof loadProjectMoves>> = new Map();
  private projectMerge?: Promise<void>;
  /** The registered project an id stands for today. */
  currentProjectId(id: string): string {
    return this.projectMoves.get(id)?.to ?? id;
  }
  /** Replaces the ids of merged projects in the project fields of a request; the rest stays. */
  currentProjectIds<T>(value: T): T {
    return rewriteProjectIds(value, this.projectMoves).value as T;
  }
  /**
   * The projects merged into this one, with the folder spelling each had. Ids and signatures that
   * were derived from a project before the merge are only found again through these.
   */
  mergedProjects(id: string): { id: string; cwd: string }[] {
    return [...this.projectMoves].flatMap(([alias, move]) =>
      move.to === id ? [{ id: alias, cwd: move.folder }] : [],
    );
  }
  /** Whether the desktop locks or hides one of these folders; the server connects it. */
  foldersProtected?: (folders: readonly string[]) => boolean;
  /** Whether a folder merged into this project keeps it from being shown; see `DesktopLive`. */
  mergedFolderProtected(project: { id: string; cwd: string }): boolean {
    const merged = this.mergedProjects(project.id).map(({ cwd }) => cwd);
    return merged.length > 0 && !!this.foldersProtected?.([project.cwd, ...merged]);
  }
  /** A request as it was signed when a project in it still had the id it was merged from. */
  formerRequests<T>(request: T): T[] {
    return [...this.projectMoves].flatMap(([alias, { to }]) => {
      const former = rewriteProjectIds(request, new Map([[to, { to: alias }]]));
      return former.aliases.size ? [former.value as T] : [];
    });
  }
  /** Host state files follow the projects their records belong to. */
  rehomeProjectFiles(): Promise<void> {
    return this.db.storeScope(() =>
      rehomeProjectFiles(this.db, dirname(this.attachmentDir), this.projectMoves),
    );
  }
  /**
   * The project id a command id was derived from when it was accepted: today's one, or the id of
   * a project merged into it. A repeated request then finds its receipt instead of running again.
   */
  async acceptedProjectId(
    projectId: string,
    commandId: (projectId: string) => string,
    accepted: (commandId: string) => Promise<unknown> = (id) => this.receiptStatus(id),
  ): Promise<string> {
    const merged = this.mergedProjects(projectId);
    if (!merged.length || (await accepted(commandId(projectId)))) return projectId;
    for (const { id } of merged) if (await accepted(commandId(id))) return id;
    return projectId;
  }
  /**
   * One registered project per folder, once per process and before a session is bound. Only the
   * running Host gets here: the command line opens this store beside it and must not move records.
   */
  private mergeProjects(): Promise<void> {
    // A failed merge must be able to roll back on its own.
    if (this.transactionActive) return Promise.resolve();
    return (this.projectMerge ??= this.db.storeScope(
      async () => {
        try {
          // oxlint-disable-next-line unicorn/no-useless-spread -- snapshot: flushing awaits, and a write meanwhile may add or remove entries
          for (const id of [...this.pending.keys()]) await this.flushPending(id);
          if (!(await mergeDuplicateProjects(this))) return;
          this.projectMoves = await loadProjectMoves(this.db);
          this.dropCaches();
          this.projectRegistryVersion++;
          this.changes.notify();
        } catch (error) {
          // Everything was rolled back. Duplicate rows still resolve to one project at run time.
          console.error("Duplicate projects were not merged; the next start tries again:", error);
        }
      },
      // Like the migrations in `initialize`, this runs once and nothing else can start before it.
      { deadlineMs: Infinity },
    ));
  }
  captureSnapshot(destination: string): Promise<HostSnapshotManifest> {
    return captureHostSnapshot({
      database: this.db,
      attachmentDir: this.attachmentDir,
      destination,
      environmentId: this.environmentId,
      flush: () => this.flushAll(),
    });
  }
  private changeListeners = new Set<() => void>();
  private authorityListeners = new Set<(event: HostAuthorityChange) => void>();
  subscribeAuthorityChanges(listener: (event: HostAuthorityChange) => void): () => void {
    if (this.closePromise) return () => undefined;
    this.authorityListeners.add(listener);
    return () => {
      this.authorityListeners.delete(listener);
    };
  }
  /** Journal-only seam: enqueue after its terminal CAS and verified installation. */
  authorityDecisionCommitted(event: HostAuthorityChange): void {
    if (!this.transactionActive) throw new Error("Authority notification requires a transaction");
    const safe = Object.freeze({
      sessionId: event.sessionId,
      authorityGeneration: event.authorityGeneration,
      phase: event.phase,
      ...(event.projectId !== undefined ? { projectId: event.projectId } : {}),
    });
    this.afterCommit(() => {
      if (this.closePromise) return;
      for (const listener of Array.from(this.authorityListeners)) {
        if (!this.authorityListeners.has(listener)) continue;
        try {
          listener(safe);
        } catch {
          console.error("Committed authority listener failed.");
        }
      }
    });
  }
  private clearAuthCache(): void {
    this.authCache.clear();
    this.authGeneration++;
    this.afterCommit(() => {
      // A reader may have checked the committed credential while its revocation was open.
      this.authCache.clear();
      this.authGeneration++;
      for (const listener of this.authorizationListeners) listener();
    });
  }
  private authorizationListeners = new Set<() => void>();
  subscribeAuthorizationChanges(listener: () => void): () => void {
    this.authorizationListeners.add(listener);
    return () => {
      this.authorizationListeners.delete(listener);
    };
  }
  private changeWakeQueued = false;
  /** Commit wake only; consumers must reload an authorized authoritative view. */
  subscribeChanges(listener: () => void): () => void {
    if (this.closePromise) return () => undefined;
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }
  private publishChanges(): void {
    if (this.closePromise || this.changeWakeQueued) return;
    this.changeWakeQueued = true;
    queueMicrotask(() => {
      this.changeWakeQueued = false;
      if (this.closePromise) return;
      for (const listener of Array.from(this.changeListeners)) {
        if (!this.changeListeners.has(listener)) continue;
        try {
          listener();
        } catch {
          console.error("Committed storage listener failed.");
        }
      }
    });
  }
  private liveListeners = new Set<() => void>();
  private liveWakeQueued = false;
  /**
   * Like `subscribeChanges`, but also woken by a commit that only changed in-memory session
   * state: a streamed-text ("soft") save reaches SQLite at the next checkpoint, yet a read
   * already sees it. Only the session streams listen; the consumers of `subscribeChanges`
   * (push, management, resume) keep waking on SQL writes alone.
   */
  subscribeLiveChanges(listener: () => void): () => void {
    if (this.closePromise) return () => undefined;
    this.liveListeners.add(listener);
    return () => {
      this.liveListeners.delete(listener);
    };
  }
  private publishLive(): void {
    if (this.closePromise || this.liveWakeQueued) return;
    this.liveWakeQueued = true;
    queueMicrotask(() => {
      this.liveWakeQueued = false;
      if (this.closePromise) return;
      for (const listener of Array.from(this.liveListeners)) {
        if (!this.liveListeners.has(listener)) continue;
        try {
          listener();
        } catch {
          console.error("Committed live listener failed.");
        }
      }
    });
  }
  get unattributedChangeVersion(): number {
    return this.db.unattributedMutationVersion;
  }
  private projectVersions = new Map<string, number>();
  readonly versions = new SessionChangeVersions();
  private summaryRows = new Map<string, SummaryEntry>();
  /** Total cached rows, kept in step with `summaryRows` so eviction never rescans the cache. */
  private summaryRowCount = 0;
  private setSummaryRows(projectId: string, entry: SummaryEntry): void {
    this.dropSummaryRows(projectId);
    this.summaryRows.set(projectId, entry);
    this.summaryRowCount += entry.rows.size;
  }
  private dropSummaryRows(projectId: string): void {
    const entry = this.summaryRows.get(projectId);
    if (!entry) return;
    this.summaryRows.delete(projectId);
    this.summaryRowCount -= entry.rows.size;
  }
  private clearSummaryRows(): void {
    this.summaryRows.clear();
    this.summaryRowCount = 0;
  }
  /** A summary is derived from every block of its session; one save derives it once. */
  // Persisted summary JSON comes from this memo, so saved session values must stay immutable.
  private readonly summaryMemo = new WeakMap<HostSession, HostSessionSummary>();
  private summaryOf(value: HostSession): HostSessionSummary {
    let derived = this.summaryMemo.get(value);
    if (!derived) this.summaryMemo.set(value, (derived = summary(value)));
    return derived;
  }
  /**
   * Committed saves whose cached summary row still waits for its patch, per project. A list
   * served without the database overlays them; the patch used to be ordered before every
   * read by the writer queue, and the cache is now read beside it.
   */
  private readonly unpatchedSummaries = new Map<string, Map<string, HostSession>>();
  /** Counts committed saves, so a list read from SQLite is not cached across one it may miss. */
  private summarySaves = 0;
  private expectSummaryPatch(value: HostSession): void {
    this.summarySaves++;
    let project = this.unpatchedSummaries.get(value.projectId);
    if (!project) this.unpatchedSummaries.set(value.projectId, (project = new Map()));
    project.set(value.session.id, value);
  }
  private settleSummaryPatch(value: HostSession): void {
    const project = this.unpatchedSummaries.get(value.projectId);
    if (project?.get(value.session.id) === value) project.delete(value.session.id);
    if (project && !project.size) this.unpatchedSummaries.delete(value.projectId);
  }
  /** Patch one streamed row instead of reparsing the project's entire history. */
  private async savedSummary(value: HostSession): Promise<void> {
    if (this.closePromise || !this.summaryRows.has(value.projectId)) return;
    if (value.authorityGeneration !== undefined)
      await assertHostAuthority(this.db, value.session.id, value.authorityGeneration);
    if (this.inTransaction) {
      this.afterCommit(() => {
        if (this.closePromise || !this.summaryRows.has(value.projectId)) return;
        // Registered in the tick that publishes the commit: a list served from the cache
        // overlays this save until the queued patch below has applied it.
        this.expectSummaryPatch(value);
        if (this.closePromise) return this.settleSummaryPatch(value);
        return this.db
          .scope(() => {
            if (
              this.summaryRows.has(value.projectId) &&
              this.unpatchedSummaries.get(value.projectId)?.get(value.session.id) === value
            )
              return this.savedSummary(value);
          })
          .finally(() => this.settleSummaryPatch(value));
      });
      return;
    }
    if (this.summaryRows.has(value.projectId))
      this.patchSavedSummary(value, await this.dataVersion());
  }
  private patchSavedSummary(value: HostSession, external: number): void {
    const entry = this.summaryRows.get(value.projectId);
    if (!entry) return;
    const step = this.versions.lastStep(value.session.id);
    if (
      entry.version + step !== this.projectVersion(value.projectId) ||
      entry.external !== external
    ) {
      this.dropSummaryRows(value.projectId);
      return;
    }
    const before = entry.rows.size;
    entry.rows.set(value.session.id, this.summaryOf(value));
    entry.raw.delete(value.session.id);
    this.summaryRowCount += entry.rows.size - before;
    entry.version = this.projectVersion(value.projectId);
    entry.sorted = undefined;
  }
  /** Like `changeVersion`, but only moves for changes inside one project. */
  projectVersion(id: string): number {
    const projectId = this.currentProjectId(id);
    return (
      (this.projectVersions.get(projectId) ?? 0) +
      (this.transactionActive ? (this.transactionProjectChanges.get(projectId) ?? 0) : 0)
    );
  }
  private touchProject(
    projectId: string,
    sessionId?: string,
    moves = true,
    liveOnly = false,
  ): void {
    if (sessionId === undefined) this.versions.addScope(projectId, this.transactionActive);
    if (this.transactionActive) {
      if (moves)
        this.transactionProjectChanges.set(
          projectId,
          (this.transactionProjectChanges.get(projectId) ?? 0) + 1,
        );
    } else {
      if (moves) this.projectVersions.set(projectId, this.projectVersion(projectId) + 1);
      if (liveOnly) this.publishLive();
      else this.publishChanges();
      this.changes.notify();
    }
  }
  private touchSavedSession(value: HostSession, liveOnly = false): void {
    const {
      revision: _r,
      updatedAt: _u,
      createdAt: _c,
      ...visible
    } = sessionAttentionListFields(this.summaryOf(value));
    const moves = this.versions.saved(
      value.session.id,
      JSON.stringify(visible),
      this.transactionActive,
    );
    this.touchProject(value.projectId, value.session.id, moves, liveOnly);
  }
  private readonly sessionReadSignals = new AsyncLocalStorage<AbortSignal>();
  private readonly sessionReadProcesses = new SessionReadProcesses();
  private readonly sessionReadPath: string;
  withReadCancellation<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    return this.sessionReadSignals.run(signal, () => this.db.scope(work, signal));
  }
  constructor(path: string) {
    this.sessionReadPath = path;
    this.attachmentDir = join(dirname(path), "attachments");
    this.ownedPaths =
      path === ":memory:"
        ? [this.attachmentDir]
        : [path, `${path}-wal`, `${path}-shm`, `${path}-journal`, this.attachmentDir];
    this.db = new StoreDatabase(path);
    this.db.onMutation = (sql) => this.externalMutation(sql);
    this.db.onMutationFault = () => {
      this.clearAuthCache();
      this.dropCaches();
      this.projectRegistryVersion++;
    };
    this.db.onCommit = (effect) => this.afterCommit(effect);
    this.db.onScopeAbandoned = () => this.resetAbandonedTransaction();
    this.ready = this.db
      .storeScope(
        async () => {
          await assertProfileNotStaged(dirname(path));
          await this.initialize();
        },
        // Migrations of a large profile are legitimately long; nothing else runs before them.
        { deadlineMs: Infinity },
      )
      .catch((error) => {
        this.db.fail(error);
        throw error;
      });
    void this.ready.catch(() => undefined);
  }
  /** A transaction callback never settled and its scope was released: the SQL rollback
   * happens on owner leave, so only the in-memory transaction state is reset here. */
  private resetAbandonedTransaction(): void {
    this.transactionEpoch++;
    const pendingBefore = this.pendingBefore;
    this.pendingBefore = undefined;
    this.inTransaction = false;
    this.flushing.clear();
    this.transactionChanges = 0;
    this.transactionProjectChanges.clear();
    this.versions.clearPending();
    this.versions.forgetListed();
    this.cache.clear();
    this.clearSummaryRows();
    this.cacheWeights.clear();
    this.stateMetadata.clear();
    this.clearAuthCache();
    this.transactionEffects.commit = [];
    this.flushedInTransaction = [];
    for (const [id, entry] of pendingBefore ?? []) {
      clearTimeout(this.pending.get(id)?.timer);
      this.pending.delete(id);
      if (entry) this.restore(entry);
    }
    this.transactionEffects.rolledBack();
  }
  private externalMutation(sql: string): void {
    if (
      /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|REPLACE\s+INTO)\s+["`[]?projects\b/i.test(
        sql,
      )
    ) {
      this.afterCommit(() => {
        this.projectRegistryVersion++;
        this.changes.notify();
      });
    }
    if (
      /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|REPLACE\s+INTO)\s+["`[]?devices\b/i.test(
        sql,
      )
    ) {
      this.clearAuthCache();
    }
    if (
      !/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|REPLACE\s+INTO)\s+["`[]?(?:sessions|session_state|session_journal|session_journal_blocks)\b/i.test(
        sql,
      )
    )
      return;
    this.dropCaches();
  }
  /** Cache publication failed or the data changed underneath: rebuild from SQLite. */
  private dropCaches(): void {
    this.cache.clear();
    this.cacheWeights.clear();
    this.clearSummaryRows();
    this.stateMetadata.clear();
    this.versions.forgetListed();
    this.bumpChangeVersion();
    for (const project of this.projectVersions.keys()) this.touchProject(project);
  }
  private async initialize(): Promise<void> {
    // WAL with synchronous=NORMAL: a commit survives a host crash; a power loss or
    // OS crash can roll back the last few commits, never corrupt the database.
    // FULL fsynced every streamed checkpoint and kept the disk (and fseventsd) busy.
    await this.db
      .exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS host_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS metadata_voice_work_owner ON metadata(json_extract(value,'$.ownership.id'))
        WHERE key LIKE 'voice-work:%';
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, cwd TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS opened_projects (project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deleted_sessions (id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS prevent_deleted_session_insert BEFORE INSERT ON sessions
        WHEN EXISTS (SELECT 1 FROM deleted_sessions WHERE id=NEW.id)
        BEGIN SELECT RAISE(ABORT, 'Session was deleted; start a new conversation.'); END;
      CREATE TABLE IF NOT EXISTS session_journal (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, revision INTEGER NOT NULL, metadata TEXT NOT NULL, block_ids TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_journal_blocks (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, block_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(session_id,block_id));
      CREATE TABLE IF NOT EXISTS conversation_image_budget (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, used INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, signature TEXT NOT NULL, receipt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_pin_receipts (operation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL, request_hash TEXT NOT NULL, result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS desktop_command_delivery (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, signature TEXT NOT NULL,
        principal_id TEXT NOT NULL, owner_id TEXT NOT NULL, delivery TEXT NOT NULL,
        host_instance TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('accepted','offered_unknown','acknowledged'))
      );
      CREATE TABLE IF NOT EXISTS events (session_id TEXT NOT NULL REFERENCES sessions(id), revision INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(session_id, revision));
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS device_recovery_receipts (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS sync_records (table_name TEXT NOT NULL, id TEXT NOT NULL, value TEXT, rev INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (table_name, id));`);
    await initializeNativeDeliveryStore(this.db);
    await initUsageLedgerTables(this.db);
    // Additive, host-local records: deleting a conversation or project must not
    // cascade into loss of branch ownership, recovery journals or receipts.
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS managed_workspaces (
        id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, project_id TEXT NOT NULL,
        environment_id TEXT NOT NULL, owner_kind TEXT NOT NULL, owner_id TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE, branch_ref TEXT NOT NULL, state TEXT NOT NULL,
        revision INTEGER NOT NULL, payload TEXT NOT NULL,
        UNIQUE(repository_id, environment_id, owner_kind, owner_id),
        UNIQUE(repository_id, branch_ref)
      );
      CREATE INDEX IF NOT EXISTS managed_workspaces_project ON managed_workspaces(project_id, environment_id);
      CREATE INDEX IF NOT EXISTS managed_workspaces_owner ON managed_workspaces(owner_kind, owner_id);
      CREATE TABLE IF NOT EXISTS workspace_operations (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL,
        idempotency_key TEXT NOT NULL, phase TEXT NOT NULL, payload TEXT NOT NULL,
        UNIQUE(workspace_id, kind, idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS workspace_siblings (
        operation_id TEXT NOT NULL, path TEXT NOT NULL, workspace_id TEXT NOT NULL,
        repository TEXT NOT NULL, branch TEXT NOT NULL, base_commit TEXT, committed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(operation_id, path)
      );
      CREATE INDEX IF NOT EXISTS workspace_siblings_workspace ON workspace_siblings(workspace_id);
      CREATE TABLE IF NOT EXISTS workspace_branch_renames (
        workspace_id TEXT PRIMARY KEY, old_branch TEXT NOT NULL, new_branch TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_mutation_receipts (
        scope TEXT NOT NULL, idempotency_key TEXT NOT NULL, signature TEXT NOT NULL,
        response TEXT NOT NULL, created_at INTEGER, PRIMARY KEY(scope, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS workspace_operations_workspace_order
        ON workspace_operations(workspace_id, id);
      CREATE INDEX IF NOT EXISTS workspace_operations_recovery_lookup
        ON workspace_operations(workspace_id, phase, kind);
      CREATE TABLE IF NOT EXISTS workspace_policies (
        project_id TEXT NOT NULL, environment_id TEXT NOT NULL, revision INTEGER NOT NULL,
        payload TEXT NOT NULL, PRIMARY KEY(project_id, environment_id)
      );
      CREATE TABLE IF NOT EXISTS workspace_feature_claims (
        id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, project_id TEXT NOT NULL,
        feature_key TEXT NOT NULL, scope TEXT NOT NULL, workspace_id TEXT NOT NULL,
        payload TEXT NOT NULL, UNIQUE(repository_id, feature_key, scope)
      );
      CREATE INDEX IF NOT EXISTS workspace_feature_claims_workspace ON workspace_feature_claims(workspace_id);
      CREATE TABLE IF NOT EXISTS workspace_execution_activities (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workspace_execution_activities_workspace ON workspace_execution_activities(workspace_id);
      CREATE TABLE IF NOT EXISTS workspace_execution_reservations (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL UNIQUE, operation_id TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL
      );
    `);
    const deviceColumns = await this.db.prepare("PRAGMA table_info(devices)").all();
    if (!deviceColumns.some((column) => column.name === "kind")) {
      await this.db.exec(`BEGIN;
        ALTER TABLE devices ADD COLUMN kind TEXT;
        ALTER TABLE devices ADD COLUMN paired_at INTEGER;
        ALTER TABLE devices ADD COLUMN last_seen_at INTEGER;
        COMMIT;`);
    }
    if (!deviceColumns.some((column) => column.name === "management"))
      await this.db.exec("ALTER TABLE devices ADD COLUMN management INTEGER NOT NULL DEFAULT 0");
    // The client key a credential is bound to (device proof-of-possession).
    if (!deviceColumns.some((column) => column.name === "proof_jkt"))
      await this.db.exec("ALTER TABLE devices ADD COLUMN proof_jkt TEXT");
    if (!deviceColumns.some((column) => column.name === "proof_x"))
      await this.db.exec("ALTER TABLE devices ADD COLUMN proof_x TEXT");
    // Key of the earlier credential this one replaces once it is in use.
    if (!deviceColumns.some((column) => column.name === "replaces_jkt"))
      await this.db.exec("ALTER TABLE devices ADD COLUMN replaces_jkt TEXT");
    // The phone installation a credential was issued to; see `issueDevice`.
    if (!deviceColumns.some((column) => column.name === "install_id"))
      await this.db.exec("ALTER TABLE devices ADD COLUMN install_id TEXT");
    // Hashes of the credentials this one has replaced, separated by spaces.
    if (!deviceColumns.some((column) => column.name === "earlier_hashes"))
      await this.db.exec("ALTER TABLE devices ADD COLUMN earlier_hashes TEXT");
    // Per-device read-only access outside registered projects (NULL falls back to desktop default).
    if (!deviceColumns.some((column) => column.name === "read_all_files"))
      await this.db.exec("ALTER TABLE devices ADD COLUMN read_all_files INTEGER");
    // A revoke and its replacement sweep are separate statements; a crash between them must not
    // leave a hidden credential valid, so every start sweeps again.
    await this.dropOrphanedReplacements();
    const columns = await this.db.prepare("PRAGMA table_info(sessions)").all();
    if (!columns.some((column) => column.name === "summary"))
      await this.db.exec("ALTER TABLE sessions ADD COLUMN summary TEXT");
    // Plain columns mirroring snapshot fields so listings never parse
    // transcripts. save() is the only snapshot writer and keeps them in sync.
    if (!columns.some((column) => column.name === "revision")) {
      // One transaction: a crash midway must not leave a column without
      // the other columns or the backfill.
      await this.db.exec(`BEGIN;
        ALTER TABLE sessions ADD COLUMN revision INTEGER;
        ALTER TABLE sessions ADD COLUMN updated_at INTEGER;
        ALTER TABLE sessions ADD COLUMN status TEXT;
        UPDATE sessions SET
          revision = json_extract(snapshot, '$.revision'),
          updated_at = json_extract(snapshot, '$.updatedAt'),
          status = json_extract(snapshot, '$.status');
        COMMIT;`);
    }
    // What host startup reads from every session, so it never parses a
    // transcript it does not have to rewrite. save() keeps them in sync.
    if (!columns.some((column) => column.name === "provider_session_id")) {
      await this.db.exec(`BEGIN;
        ALTER TABLE sessions ADD COLUMN provider_session_id TEXT;
        ALTER TABLE sessions ADD COLUMN harness TEXT;
        ALTER TABLE sessions ADD COLUMN session_cwd TEXT;
        ALTER TABLE sessions ADD COLUMN shell_running INTEGER NOT NULL DEFAULT 0;
        UPDATE sessions SET
          provider_session_id = NULLIF(json_extract(snapshot, '$.session.providerSessionId'), ''),
          harness = json_extract(snapshot, '$.session.harness'),
          session_cwd = json_extract(snapshot, '$.session.cwd'),
          shell_running = EXISTS (
            SELECT 1 FROM json_each(snapshot, '$.session.blocks')
            WHERE COALESCE(json_extract(value, '$.shell.running'), 0) <> 0 OR json_extract(value, '$.shell.terminationFailed') IS NOT NULL
          );
        COMMIT;`);
    }
    // Receipts only dedupe retried commands, so old ones are dead weight.
    // Existing rows are stamped now, so they get a full retention window.
    const receiptColumns = await this.db.prepare("PRAGMA table_info(receipts)").all();
    if (!receiptColumns.some((column) => column.name === "created_at")) {
      await this.db.exec(`BEGIN;
        ALTER TABLE receipts ADD COLUMN created_at INTEGER;
        UPDATE receipts SET created_at = ${Date.now()};
        COMMIT;`);
    }
    await this.db.exec("CREATE INDEX IF NOT EXISTS receipts_created_at ON receipts(created_at)");
    // The assistant's keep-awake check finds a running turn's receipt by session and run on every
    // request; the expressions match its query text exactly so SQLite uses this index.
    await this.db.exec(
      "CREATE INDEX IF NOT EXISTS receipts_session_run ON receipts(json_extract(receipt,'$.sessionId'), json_extract(receipt,'$.runId'))",
    );
    const workspaceReceiptColumns = await this.db
      .prepare("PRAGMA table_info(workspace_mutation_receipts)")
      .all();
    if (!workspaceReceiptColumns.some((column) => column.name === "created_at")) {
      await this.db.exec(`ALTER TABLE workspace_mutation_receipts ADD COLUMN created_at INTEGER`);
    }
    await this.db.exec(
      "CREATE INDEX IF NOT EXISTS workspace_receipts_created_at ON workspace_mutation_receipts(created_at)",
    );
    // These three receipts are created atomically with their complete SQLite
    // mutations. Legacy rows get a full retention window; operation receipts
    // and unknown delivery evidence have no age-based deletion here.
    if (
      await this.db
        .prepare("SELECT 1 FROM workspace_mutation_receipts WHERE created_at IS NULL LIMIT 1")
        .get()
    ) {
      await this.db
        .prepare(
          `UPDATE workspace_mutation_receipts SET created_at=?
        WHERE created_at IS NULL AND (scope LIKE 'workspace-policy:%' OR
          scope LIKE 'workspace-feature-acquire:%' OR scope LIKE 'workspace-feature-release:%')`,
        )
        .run(Date.now());
    }
    await initializeCommandReceiptRetention(this.db);
    await this.pruneReceipts();
    await this.migrateSessionState();
    // Sync pulls read records by revision range.
    await this.db.exec("CREATE INDEX IF NOT EXISTS sync_records_rev ON sync_records(rev)");
    await this.db
      .prepare("INSERT OR IGNORE INTO metadata VALUES ('environmentId', ?)")
      .run(randomUUID());
    this.environmentId = String(
      (await this.db.prepare("SELECT value FROM metadata WHERE key='environmentId'").get())!.value,
    );
    await initializeHostAuthorityFence(this.db);
    await this.db.exec(PROJECT_MERGE_SCHEMA);
    this.projectMoves = await loadProjectMoves(this.db);
  }
  /** Narrow mirror of the `sessions` columns that checkpoints change. The
   * `sessions` row holds the multi-MB snapshot, and SQLite rewrites a whole
   * row (and its overflow pages) whenever any column in it changes, so
   * streaming checkpoints only touch this table. Hard saves write `sessions`
   * and session_state_update mirrors them here, which keeps the `sessions`
   * columns reasonably current for an older host binary after a rollback.
   * Existing columns are never dropped or renamed. */
  private async migrateSessionState(): Promise<void> {
    await this.db.exec(`CREATE TABLE IF NOT EXISTS session_state (
      id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL,
      summary TEXT,
      revision INTEGER,
      updated_at INTEGER,
      status TEXT,
      provider_session_id TEXT,
      harness TEXT,
      session_cwd TEXT,
      shell_running INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS session_state_project ON session_state(project_id);
    CREATE INDEX IF NOT EXISTS session_state_project_recent ON session_state(project_id, updated_at DESC, id);
    CREATE INDEX IF NOT EXISTS session_state_running ON session_state(status) WHERE status='running';
    CREATE INDEX IF NOT EXISTS session_state_workspace_probe ON session_state(json_extract(summary, '$.workspaceId')) WHERE json_valid(summary);
    CREATE INDEX IF NOT EXISTS session_state_worktree_probe ON session_state(json_extract(summary, '$.worktreeCwd')) WHERE json_valid(summary) AND json_extract(summary, '$.worktreeCwd') IS NOT NULL;`);
    await initializeWorkspaceSessionProbe(this.db);
    // The desktop-ownership columns are gone. SQLite refuses to drop a column an index or
    // trigger still names, so those go first, in one transaction with the drops; the triggers
    // are recreated below without the columns. Each step is skipped once its column is gone.
    const droppedColumns = [
      ...(await this.legacyDesktopColumns("sessions", ["has_desktop"])),
      ...(await this.legacyDesktopColumns("session_state", ["has_desktop", "desktop_updated_at"])),
    ];
    if (droppedColumns.length) {
      await this.db.exec(`BEGIN;
        DROP INDEX IF EXISTS sessions_adopted;
        DROP INDEX IF EXISTS session_state_adopted;
        DROP TRIGGER IF EXISTS session_state_insert;
        DROP TRIGGER IF EXISTS session_state_update;
        ${droppedColumns.map(({ table, column }) => `ALTER TABLE ${table} DROP COLUMN ${column};`).join("\n        ")}
        COMMIT;`);
    }
    // An older host binary only knows `sessions`; these keep the side table
    // current when it writes there after a rollback. The update trigger covers
    // every column a save changes, so saves write `sessions` only.
    await this.db
      .exec(`CREATE TRIGGER IF NOT EXISTS session_state_update AFTER UPDATE OF snapshot, project_id, summary, revision, updated_at, status, provider_session_id, harness, session_cwd, shell_running ON sessions BEGIN
      UPDATE session_state SET project_id=NEW.project_id, summary=NEW.summary, revision=NEW.revision, updated_at=NEW.updated_at, status=NEW.status,
        provider_session_id=NEW.provider_session_id, harness=NEW.harness,
        session_cwd=NEW.session_cwd, shell_running=COALESCE(NEW.shell_running, 0)
      WHERE id=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS session_state_insert AFTER INSERT ON sessions BEGIN
      INSERT OR REPLACE INTO session_state
        (id, project_id, summary, revision, updated_at, status, provider_session_id, harness, session_cwd, shell_running)
      VALUES (NEW.id, NEW.project_id, NEW.summary, NEW.revision, NEW.updated_at, NEW.status,
        NEW.provider_session_id, NEW.harness, NEW.session_cwd, COALESCE(NEW.shell_running, 0));
    END;`);
    // Idempotent: also adopts rows added while the triggers did not exist.
    // Check via primary-key autoindexes first so normal boots never read `sessions` snapshot pages.
    if (
      await this.db
        .prepare(
          "SELECT 1 FROM sessions s LEFT JOIN session_state st ON st.id = s.id WHERE st.id IS NULL LIMIT 1",
        )
        .get()
    ) {
      await this.db.exec(`INSERT OR IGNORE INTO session_state
        (id, project_id, summary, revision, updated_at, status, provider_session_id, harness, session_cwd, shell_running)
        SELECT id, project_id, summary, revision, updated_at, status,
          provider_session_id, harness, session_cwd, shell_running
        FROM sessions WHERE id NOT IN (SELECT id FROM session_state)`);
    }
  }
  /** The retired desktop-ownership columns of `table` that still exist. */
  private async legacyDesktopColumns(table: "sessions" | "session_state", names: string[]) {
    const present = await this.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
    return names
      .filter((column) => present.some((row) => row.name === column))
      .map((column) => ({ table, column }));
  }
  /**
   * `admitBefore` is the caller's original ingress deadline (`monotonicNow()` instant). It is
   * enforced at every point before BEGIN — the FIFO queue, scope entry and the durability
   * selection — so an expired request throws `StoreAdmissionExpiredError` having written
   * nothing. It never interrupts a transaction that already began.
   */
  async transaction<T>(
    fn: () => T | Promise<T>,
    durability?: "critical" | "checkpoint",
    options?: { admitBefore?: number },
  ): Promise<T> {
    const admitBefore = options?.admitBefore;
    this.db.assertAdmissionOpen(admitBefore);
    return this.db.scope(
      () => {
        if (this.inTransaction) {
          // Unspecified nested calls inherit the outer durability; explicit critical stays strict.
          if (durability === "critical") this.db.assertCriticalScope();
          return Promise.resolve().then(fn);
        }
        this.db.assertAdmissionOpen(admitBefore);
        const run = async () => {
          // Each run owns the shared transaction state only while its epoch is current; an
          // abandoned run that resumes later must not touch what the next holder built.
          const epoch = this.transactionEpoch;
          this.db.assertAdmissionOpen(admitBefore);
          await this.db.exec("BEGIN IMMEDIATE");
          const mutationVersion = this.db.dataMutationVersion;
          const pendingBefore = new Map<string, PendingWrite | undefined>();
          this.pendingBefore = pendingBefore;
          this.inTransaction = true;
          this.transactionChanges = 0;
          this.transactionProjectChanges.clear();
          this.versions.clearPending();
          this.flushedInTransaction = [];
          try {
            const value = await fn();
            await this.db.exec("COMMIT");
            if (epoch !== this.transactionEpoch) throw new Error("Transaction was abandoned.");
            this.committedChangeVersion += this.transactionChanges;
            for (const [id, count] of this.transactionProjectChanges)
              this.projectVersions.set(id, (this.projectVersions.get(id) ?? 0) + count);
            const changed = this.transactionProjectChanges.size > 0 || this.versions.pendingChanged;
            this.versions.commit();
            this.pendingBefore = undefined;
            this.inTransaction = false;
            this.transactionChanges = 0;
            this.transactionProjectChanges.clear();
            this.flushedInTransaction = [];
            const effects = this.transactionEffects.committed();
            this.db.outsideScope(() => {
              if (this.db.dataMutationVersion !== mutationVersion) this.publishChanges();
              // A soft save wrote no SQL but moved the session's version: wake its streams now.
              else if (changed) this.publishLive();
              try {
                if (changed) this.changes.notify();
              } catch (error) {
                console.error("Committed change notification failed:", error);
              }
              for (const effect of effects) dispatchCommittedEffect(effect);
            });
            return value;
          } catch (error) {
            if (epoch !== this.transactionEpoch) throw error;
            this.pendingBefore = undefined;
            this.inTransaction = false;
            this.transactionChanges = 0;
            this.transactionProjectChanges.clear();
            this.versions.clearPending();
            this.versions.forgetListed();
            this.cache.clear();
            this.clearSummaryRows();
            this.cacheWeights.clear();
            this.stateMetadata.clear();
            this.clearAuthCache();
            this.transactionEffects.commit = [];
            this.flushedInTransaction = [];
            for (const [id, entry] of pendingBefore) {
              clearTimeout(this.pending.get(id)?.timer);
              this.pending.delete(id);
              if (entry) this.restore(entry);
            }
            try {
              await this.db.exec("ROLLBACK");
            } catch (rollbackError) {
              console.error("Could not roll back host transaction:", rollbackError);
            }
            this.transactionEffects.rolledBack();
            throw error;
          }
        };
        return durability !== "checkpoint" ? this.db.durableScope(run) : run();
      },
      undefined,
      { admitBefore },
    );
  }
  /** Derived readers may use uncommitted rows, but must not publish them in a
   * revision cache: a rollback followed by another write can reuse a revision. */
  get transactionActive(): boolean {
    return this.db.ownsScope && this.inTransaction;
  }
  /** Restore synchronous process-local observations if the owning SQL batch fails. */
  afterRollback(effect: () => void): void {
    if (this.transactionActive) this.transactionEffects.afterRollback(effect);
  }
  /** Provider side effects must never escape an uncommitted command batch. */
  afterCommit(effect: () => void | Promise<void>): void {
    if (this.transactionActive) this.transactionEffects.commit.push(effect);
    else {
      this.db.outsideScope(() => {
        dispatchCommittedEffect(effect);
      });
    }
  }
  /** Counts one generated image against a conversation's budget. The check and the increment share
   * one transaction, and the row cascades with its session. Returns undefined when the budget is spent. */
  reserveConversationImage(sessionId: string, limit: number): Promise<number | undefined> {
    return this.transaction(async () => {
      const row = await this.db
        .prepare("SELECT used FROM conversation_image_budget WHERE session_id=?")
        .get(sessionId);
      const used = row ? Number(row.used) : 0;
      if (used >= limit) return undefined;
      await this.db
        .prepare(
          "INSERT INTO conversation_image_budget (session_id, used) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET used=excluded.used",
        )
        .run(sessionId, used + 1);
      return used + 1;
    });
  }
  conversationImagesUsed(sessionId: string): Promise<number> {
    return this.db.readScope(async () => {
      const row = await this.db
        .prepare("SELECT used FROM conversation_image_budget WHERE session_id=?")
        .get(sessionId);
      return row ? Number(row.used) : 0;
    });
  }
  async managedWorkspace(id: string): Promise<ManagedWorkspace | null> {
    return this.db.readScope(async () => {
      const row = await this.db
        .prepare("SELECT payload FROM managed_workspaces WHERE id=?")
        .get(id);
      return row ? JSON.parse(String(row.payload)) : null;
    });
  }
  /** Sibling (extra-repository) worktrees of a creation. `committed` flips with the prepare result,
   * so an uncommitted row is a rollback candidate after a crash. */
  async saveWorkspaceSibling(record: {
    operationId: string;
    workspaceId: string;
    repository: string;
    path: string;
    branch: string;
    base?: string;
  }): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare(
          `INSERT INTO workspace_siblings (operation_id, path, workspace_id, repository, branch, base_commit, committed)
           VALUES (?, ?, ?, ?, ?, ?, 0)
           ON CONFLICT(operation_id, path) DO UPDATE SET repository=excluded.repository, branch=excluded.branch, base_commit=excluded.base_commit`,
        )
        .run(
          record.operationId,
          record.path,
          record.workspaceId,
          record.repository,
          record.branch,
          record.base ?? null,
        );
    });
  }
  /** `operationId` lists only the rows still uncommitted (the rollback candidates of that attempt). */
  async workspaceSiblings(
    filter: { operationId: string } | { workspaceId: string; committedOnly: true },
  ): Promise<{ repository: string; path: string; branch: string; base?: string }[]> {
    return this.db.readScope(async () => {
      const rows =
        "operationId" in filter
          ? await this.db
              .prepare(
                "SELECT repository, path, branch, base_commit FROM workspace_siblings WHERE operation_id=? AND committed=0 ORDER BY rowid",
              )
              .all(filter.operationId)
          : await this.db
              .prepare(
                "SELECT repository, path, branch, base_commit FROM workspace_siblings WHERE workspace_id=? AND committed=1 ORDER BY rowid",
              )
              .all(filter.workspaceId);
      return rows.map((row) => ({
        repository: String(row.repository),
        path: String(row.path),
        branch: String(row.branch),
        ...(row.base_commit ? { base: String(row.base_commit) } : {}),
      }));
    });
  }
  /** Distinct repositories with committed sibling worktrees, for startup ref cleanup. */
  async committedSiblingRepositories(): Promise<string[]> {
    return this.db.readScope(async () =>
      (
        await this.db
          .prepare("SELECT DISTINCT repository FROM workspace_siblings WHERE committed=1")
          .all()
      ).map((row) => String(row.repository)),
    );
  }
  /** Follows a branch rename in the workspace's committed sibling rows. */
  async renameWorkspaceSiblingBranches(workspaceId: string, from: string, to: string) {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare("UPDATE workspace_siblings SET branch=? WHERE workspace_id=? AND branch=?")
        .run(to, workspaceId, from);
    });
  }
  /** Whether any journal row of the operation is already committed. */
  async hasCommittedSiblings(operationId: string): Promise<boolean> {
    return this.db.readScope(
      async () =>
        !!(await this.db
          .prepare("SELECT 1 AS one FROM workspace_siblings WHERE operation_id=? AND committed=1")
          .get(operationId)),
    );
  }
  async deleteWorkspaceSibling(operationId: string, path: string): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare("DELETE FROM workspace_siblings WHERE operation_id=? AND path=?")
        .run(operationId, path);
    });
  }
  async commitWorkspaceSiblings(operationId: string): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare("UPDATE workspace_siblings SET committed=1 WHERE operation_id=?")
        .run(operationId);
    });
  }
  /** Operations that journaled siblings but never committed their prepare result. */
  async uncommittedSiblingOperations(): Promise<string[]> {
    return this.db.readScope(async () =>
      (
        await this.db
          .prepare("SELECT DISTINCT operation_id FROM workspace_siblings WHERE committed=0")
          .all()
      ).map((row) => String(row.operation_id)),
    );
  }
  /** Durable intent of a branch rename: written before Git runs, cleared with the registry update. */
  async saveWorkspaceBranchRename(workspaceId: string, from: string, to: string): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare(
          `INSERT INTO workspace_branch_renames (workspace_id, old_branch, new_branch) VALUES (?, ?, ?)
           ON CONFLICT(workspace_id) DO UPDATE SET old_branch=excluded.old_branch, new_branch=excluded.new_branch`,
        )
        .run(workspaceId, from, to);
    });
  }
  async pendingWorkspaceBranchRenames(): Promise<
    { workspaceId: string; from: string; to: string }[]
  > {
    return this.db.readScope(async () =>
      (await this.db.prepare("SELECT * FROM workspace_branch_renames").all()).map((row) => ({
        workspaceId: String(row.workspace_id),
        from: String(row.old_branch),
        to: String(row.new_branch),
      })),
    );
  }
  async clearWorkspaceBranchRename(workspaceId: string): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare("DELETE FROM workspace_branch_renames WHERE workspace_id=?")
        .run(workspaceId);
    });
  }
  /** Forgets a workspace whose creation was rolled back, so its writer can create a fresh one.
   * Only for records no one else has seen: the operation journals go with it. */
  async discardRolledBackWorkspace(workspaceId: string): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare("DELETE FROM workspace_operations WHERE workspace_id=?")
        .run(workspaceId);
      await this.db.prepare("DELETE FROM workspace_siblings WHERE workspace_id=?").run(workspaceId);
      await this.db
        .prepare("DELETE FROM workspace_branch_renames WHERE workspace_id=?")
        .run(workspaceId);
      await this.db.prepare("DELETE FROM managed_workspaces WHERE id=?").run(workspaceId);
    });
  }
  async managedWorkspaces(
    filter: {
      projectId?: string;
      repositoryId?: string;
      environmentId?: string;
      ownerKind?: string;
      ownerId?: string;
      states?: WorkspaceState[];
    } = {},
  ): Promise<ManagedWorkspace[]> {
    return this.db.readScope(async () => {
      const clauses: string[] = [],
        values: string[] = [];
      for (const [column, value] of [
        ["project_id", filter.projectId],
        ["repository_id", filter.repositoryId],
        ["environment_id", filter.environmentId],
        ["owner_kind", filter.ownerKind],
        ["owner_id", filter.ownerId],
      ])
        if (value !== undefined) {
          clauses.push(`${column}=?`);
          values.push(value);
        }
      if (filter.states) {
        if (!filter.states.length) return [];
        clauses.push(`state IN (${filter.states.map(() => "?").join(",")})`);
        values.push(...filter.states);
      }
      const rows = await this.db
        .prepare(
          `SELECT payload FROM managed_workspaces${clauses.length ? ` WHERE ${clauses.join(" AND ")}` : ""} ORDER BY id`,
        )
        .all(...values);
      return rows.map((row) => JSON.parse(String(row.payload)));
    });
  }
  async insertManagedWorkspace(workspace: ManagedWorkspace): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare(
          `INSERT INTO managed_workspaces
        (id, repository_id, project_id, environment_id, owner_kind, owner_id, path, branch_ref, state, revision, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          workspace.id,
          workspace.repositoryId,
          workspace.projectId,
          workspace.environmentId,
          workspace.owner.kind,
          workspace.owner.id,
          workspace.path,
          workspace.branchRef,
          workspace.state,
          workspace.revision,
          JSON.stringify(workspace),
        );
    });
  }
  async updateManagedWorkspace(
    workspace: ManagedWorkspace,
    expectedRevision: number,
    options: { retarget?: boolean; renameBranch?: boolean } = {},
  ): Promise<void> {
    return this.db.storeScope(async () => {
      const previous = await this.managedWorkspace(workspace.id);
      if (
        !previous ||
        previous.revision !== expectedRevision ||
        workspace.revision !== expectedRevision + 1
      )
        throw Object.assign(new Error("Workspace revision changed"), {
          code: "WORKSPACE_REVISION_CONFLICT",
        });
      for (const key of [
        "repositoryId",
        "projectId",
        "environmentId",
        "owner",
        "path",
        // Only the temporary-branch rename may change the branch identity.
        ...(options.renameBranch ? [] : (["branchRef"] as const)),
        "baseRef",
        "baseCommit",
      ] as const)
        if (canonicalWorkspaceJson(previous[key]) !== canonicalWorkspaceJson(workspace[key]))
          throw new Error(`Workspace identity is immutable: ${key}`);
      if (
        !options.retarget &&
        (previous.targetBranchRef !== workspace.targetBranchRef ||
          (previous as ManagedWorkspace & { targetDirectory?: string }).targetDirectory !==
            (workspace as ManagedWorkspace & { targetDirectory?: string }).targetDirectory)
      )
        throw new Error("Workspace identity is immutable: targetBranchRef/targetDirectory");
      await this.db.checkAuthorization();
      const result = await this.db
        .prepare(
          "UPDATE managed_workspaces SET state=?, revision=?, payload=? WHERE id=? AND revision=?",
        )
        .run(
          workspace.state,
          workspace.revision,
          JSON.stringify(workspace),
          workspace.id,
          expectedRevision,
        );
      if (!Number(result.changes))
        throw Object.assign(new Error("Workspace revision changed"), {
          code: "WORKSPACE_REVISION_CONFLICT",
        });
    });
  }
  async workspaceOperation(id: string): Promise<WorkspaceOperation | null> {
    return this.db.storeScope(async () => {
      const row = await this.db
        .prepare("SELECT payload FROM workspace_operations WHERE id=?")
        .get(id);
      return row ? JSON.parse(String(row.payload)) : null;
    });
  }
  workspaceActivityPersistence(): WorkspaceActivityPersistence {
    return {
      load: () =>
        this.db.storeScope(async () => {
          const activities = await this.db
            .prepare("SELECT payload FROM workspace_execution_activities ORDER BY id")
            .all();
          const reservations = await this.db
            .prepare("SELECT payload FROM workspace_execution_reservations ORDER BY id")
            .all();
          return {
            activities: activities.map((row) => JSON.parse(String(row.payload))),
            reservations: reservations.map((row) => JSON.parse(String(row.payload))),
          };
        }),
      saveActivity: (activity) =>
        this.transaction(async () => {
          if (
            await this.db
              .prepare("SELECT id FROM workspace_execution_reservations WHERE workspace_id=?")
              .get(activity.workspaceId)
          )
            throw new Error("Workspace is reserved.");
          await this.db
            .prepare(
              "INSERT INTO workspace_execution_activities (id, workspace_id, payload) VALUES (?, ?, ?)",
            )
            .run(activity.id, activity.workspaceId, JSON.stringify(activity));
        }),
      removeActivity: (id) =>
        this.db.storeScope(async () => {
          await this.db.prepare("DELETE FROM workspace_execution_activities WHERE id=?").run(id);
        }),
      saveReservation: (reservation) =>
        this.transaction(async () => {
          if (
            await this.db
              .prepare("SELECT id FROM workspace_execution_activities WHERE workspace_id=?")
              .get(reservation.workspaceId)
          )
            throw new Error("Workspace is still in use or activity is unknown.");
          const previous = await this.db
            .prepare("SELECT payload FROM workspace_execution_reservations WHERE id=?")
            .get(reservation.id);
          if (previous) {
            if (
              canonicalWorkspaceJson(JSON.parse(String(previous.payload))) !==
              canonicalWorkspaceJson(reservation)
            )
              throw new Error("Workspace reservation request changed.");
            return;
          }
          await this.db
            .prepare(
              "INSERT INTO workspace_execution_reservations (id, workspace_id, operation_id, payload) VALUES (?, ?, ?, ?)",
            )
            .run(
              reservation.id,
              reservation.workspaceId,
              reservation.operationId,
              JSON.stringify(reservation),
            );
        }),
      removeReservation: (id) =>
        this.db.storeScope(async () => {
          await this.db.prepare("DELETE FROM workspace_execution_reservations WHERE id=?").run(id);
        }),
    };
  }
  async workspaceOperations(workspaceId?: string): Promise<WorkspaceOperation[]> {
    return this.db.readScope(async () => {
      const rows =
        workspaceId === undefined
          ? await this.db.prepare("SELECT payload FROM workspace_operations ORDER BY id").all()
          : await this.db
              .prepare("SELECT payload FROM workspace_operations WHERE workspace_id=? ORDER BY id")
              .all(workspaceId);
      return rows.map((row) => JSON.parse(String(row.payload)));
    });
  }
  /** Check recovery without transferring or parsing settled operation history. */
  async workspaceHasPendingOperations(
    workspaceId: string,
    except?: string,
    includeUnfinalizedRewinds = true,
  ): Promise<boolean> {
    return this.db.readScope(async () => {
      const row = await this.db
        .prepare(
          `SELECT 1 AS pending FROM workspace_operations
        WHERE workspace_id=? AND CASE
          WHEN json_valid(payload)=0 THEN 1
          WHEN json_extract(payload, '$.phase') IS NOT phase OR
            json_extract(payload, '$.kind') IS NOT kind THEN 1
          WHEN ? IS NOT NULL AND id=? THEN 0
          WHEN phase <> 'complete' THEN 1
          WHEN ? AND kind='rewind' THEN CASE json_type(payload, '$.finalized')
            WHEN 'null' THEN 1 WHEN 'false' THEN 1
            WHEN 'integer' THEN json_extract(payload, '$.finalized')=0
            WHEN 'real' THEN json_extract(payload, '$.finalized')=0
            WHEN 'text' THEN json_extract(payload, '$.finalized')=''
            ELSE json_type(payload, '$.finalized') IS NULL END
          ELSE 0 END LIMIT 1`,
        )
        .get(workspaceId, except ?? null, except ?? null, includeUnfinalizedRewinds ? 1 : 0);
      return !!row;
    });
  }
  async findWorkspaceOperation(request: {
    workspaceId: string;
    kind: WorkspaceOperation["kind"];
    idempotencyKey: string;
  }): Promise<WorkspaceOperation | null> {
    return this.db.readScope(async () => {
      const row = await this.db
        .prepare(
          "SELECT payload FROM workspace_operations WHERE workspace_id=? AND kind=? AND idempotency_key=?",
        )
        .get(request.workspaceId, request.kind, request.idempotencyKey);
      return row ? JSON.parse(String(row.payload)) : null;
    });
  }
  async saveWorkspaceOperation(
    operation: WorkspaceOperation,
    expectedPhase: WorkspaceOperation["phase"] | null,
  ): Promise<void> {
    return this.transaction(async () => {
      await this.db.checkAuthorization();
      if (operation.phase === "blocked" && !operation.resumePhase)
        throw new Error("Blocked workspace operation must retain its recovery phase");
      if (expectedPhase === null) {
        await this.db
          .prepare(
            "INSERT INTO workspace_operations (id, workspace_id, kind, idempotency_key, phase, payload) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(
            operation.id,
            operation.workspaceId,
            operation.kind,
            operation.idempotencyKey,
            operation.phase,
            JSON.stringify(operation),
          );
        return;
      }
      const previous = await this.workspaceOperation(operation.id);
      if (!previous || previous.phase !== expectedPhase)
        throw Object.assign(new Error("Workspace operation phase changed"), {
          code: "WORKSPACE_OPERATION_CONFLICT",
        });
      for (const key of [
        "workspaceId",
        "kind",
        "idempotencyKey",
        "expectedRevision",
        "createdAt",
      ] as const)
        if (previous[key] !== operation[key])
          throw new Error(`Workspace operation identity is immutable: ${key}`);
      // The original creation snapshot or reviewed plan is authority, not
      // progress. Recovery may add rescue data and receipts, never retarget the
      // reserved directory, source baseline or approved Git/conversation state.
      const previousPlan = previous.kind === "create" ? previous.plannedWorkspace : previous.plan;
      const nextPlan = operation.kind === "create" ? operation.plannedWorkspace : operation.plan;
      if (canonicalWorkspaceJson(previousPlan) !== canonicalWorkspaceJson(nextPlan))
        throw new Error("Workspace operation plan is immutable");
      // Once recorded, recovery authority and acknowledgements cannot disappear
      // through a stale same-phase payload. Progress-only fields remain mutable.
      const oldFields = previous as unknown as Record<string, unknown>;
      const newFields = operation as unknown as Record<string, unknown>;
      for (const key of [
        "reservationId",
        "target",
        "requestFingerprint",
        "rescueUserBlockIds",
        "transcriptRescueId",
        "undoTranscriptRescueId",
        "conversationResult",
        "intendedTargetHead",
        "detachedTrackedLinks",
        "receipt",
      ])
        if (
          oldFields[key] !== undefined &&
          canonicalWorkspaceJson(oldFields[key]) !== canonicalWorkspaceJson(newFields[key])
        )
          throw new Error(`Workspace operation recovery identity is immutable: ${key}`);
      if (oldFields.finalized === true && newFields.finalized !== true)
        throw new Error("Workspace operation finalization cannot be reversed");
      await this.db.checkAuthorization();
      const result = await this.db
        .prepare(
          "UPDATE workspace_operations SET phase=?, payload=? WHERE id=? AND phase=? AND payload=?",
        )
        .run(
          operation.phase,
          JSON.stringify(operation),
          operation.id,
          expectedPhase,
          JSON.stringify(previous),
        );
      if (!Number(result.changes))
        throw Object.assign(new Error("Workspace operation phase changed"), {
          code: "WORKSPACE_OPERATION_CONFLICT",
        });
    });
  }
  /** Full receipts have no age-based pruning: retries after retirement or restart must not
   * repeat Git mutations. Compact fences outlive the replay horizon of their key. Scope is a
   * host-selected namespace. `admit` refuses an expired key that has no receipt. */
  async workspaceReceipt<T>(
    scope: string,
    key: string,
    request: unknown,
    options: { admit?: boolean } = {},
  ): Promise<T | null> {
    const read = (value: unknown) =>
      readWorkspaceReceipt<T>(this.db, scope, key, canonicalWorkspaceJson(value), options);
    return this.db.storeScope(async () => {
      try {
        return await read(request);
      } catch (error) {
        for (const former of this.formerRequests(request)) {
          const receipt = await read(former).catch(() => undefined);
          if (receipt !== undefined) return receipt;
        }
        throw error;
      }
    });
  }
  async saveWorkspaceReceipt(
    scope: string,
    key: string,
    request: unknown,
    response: unknown,
  ): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare(
          "INSERT INTO workspace_mutation_receipts (scope, idempotency_key, signature, response, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(scope, key, canonicalWorkspaceJson(request), JSON.stringify(response), Date.now());
    });
  }
  async workspacePolicy(
    projectId: string,
    environmentId: string,
  ): Promise<{ revision: number; policy: WorkspacePolicyOverride } | null> {
    return this.db.readScope(async () => {
      const row = await this.db
        .prepare(
          "SELECT revision, payload FROM workspace_policies WHERE project_id=? AND environment_id=?",
        )
        .get(projectId, environmentId);
      return row
        ? { revision: Number(row.revision), policy: JSON.parse(String(row.payload)) }
        : null;
    });
  }
  async saveWorkspacePolicy(
    projectId: string,
    environmentId: string,
    policy: WorkspacePolicyOverride,
    expectedRevision: number,
  ): Promise<{ revision: number; policy: WorkspacePolicyOverride }> {
    return this.transaction(async () => {
      const previous = await this.workspacePolicy(projectId, environmentId);
      if ((previous?.revision ?? 0) !== expectedRevision)
        throw Object.assign(new Error("Workspace policy revision changed"), {
          code: "WORKSPACE_POLICY_REVISION_CONFLICT",
        });
      const revision = expectedRevision + 1;
      await this.db.checkAuthorization();
      if (previous)
        await this.db
          .prepare(
            "UPDATE workspace_policies SET revision=?, payload=? WHERE project_id=? AND environment_id=?",
          )
          .run(revision, JSON.stringify(policy), projectId, environmentId);
      else
        await this.db
          .prepare(
            "INSERT INTO workspace_policies (project_id, environment_id, revision, payload) VALUES (?, ?, ?, ?)",
          )
          .run(projectId, environmentId, revision, JSON.stringify(policy));
      return { revision, policy };
    });
  }
  async workspaceFeatureClaims(
    filter: {
      projectId?: string;
      repositoryId?: string;
      featureKey?: string;
      workspaceId?: string;
    } = {},
  ): Promise<WorkspaceFeatureClaim[]> {
    return this.db.storeScope(async () => {
      const clauses: string[] = [],
        values: string[] = [];
      for (const [column, value] of [
        ["project_id", filter.projectId],
        ["repository_id", filter.repositoryId],
        ["feature_key", filter.featureKey],
        ["workspace_id", filter.workspaceId],
      ])
        if (value !== undefined) {
          clauses.push(`${column}=?`);
          values.push(value);
        }
      const rows = await this.db
        .prepare(
          `SELECT payload FROM workspace_feature_claims${clauses.length ? ` WHERE ${clauses.join(" AND ")}` : ""} ORDER BY id`,
        )
        .all(...values);
      return rows.map((row) => JSON.parse(String(row.payload)));
    });
  }
  async insertWorkspaceFeatureClaim(claim: WorkspaceFeatureClaim): Promise<void> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      await this.db
        .prepare(
          "INSERT INTO workspace_feature_claims (id, repository_id, project_id, feature_key, scope, workspace_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          claim.id,
          claim.repositoryId,
          claim.projectId,
          claim.featureKey,
          claim.scope ?? "",
          claim.workspaceId,
          JSON.stringify(claim),
        );
    });
  }
  async deleteWorkspaceFeatureClaim(claimId: string, workspaceId: string): Promise<boolean> {
    return this.db.storeScope(async () => {
      await this.db.checkAuthorization();
      return (
        Number(
          (
            await this.db
              .prepare("DELETE FROM workspace_feature_claims WHERE id=? AND workspace_id=?")
              .run(claimId, workspaceId)
          ).changes,
        ) > 0
      );
    });
  }
  async findProject(id: string): Promise<HostProject | undefined> {
    return this.db.readScope(async () => {
      // The reserved row exists for the foreign key; project, Git and path features
      // all resolve through here and must never see it.
      const row = isProjectlessScope(id)
        ? undefined
        : await this.db.prepare("SELECT * FROM projects WHERE id=?").get(this.currentProjectId(id));
      return row as unknown as HostProject | undefined;
    });
  }
  async project(id: string): Promise<HostProject> {
    const row = await this.findProject(id);
    if (!row) throw new Error("Project is not registered on this machine");
    return row;
  }
  async projects(): Promise<HostProject[]> {
    return this.db.readScope(async () => {
      return (await this.db
        .prepare("SELECT * FROM projects WHERE id<>? ORDER BY name, rowid")
        .all(PROJECTLESS_SCOPE.id)) as unknown as HostProject[];
    });
  }
  /** Registered projects with what the directory needs: the ids merged into each, and the folder
   * spellings those had, which a desktop may still report. */
  async directoryProjects(): Promise<
    (HostProject & { explicitlyOpened?: boolean; aliasIds?: string[]; aliasCwds?: string[] })[]
  > {
    return this.db.readScope(async () => {
      const projects = await this.projects();
      const opened = new Set(
        (await this.db.prepare("SELECT project_id FROM opened_projects").all()).map((row) =>
          String(row.project_id),
        ),
      );
      return projects.map((project) => {
        const merged = this.mergedProjects(project.id);
        return {
          ...project,
          ...(opened.has(project.id) ? { explicitlyOpened: true } : {}),
          ...(merged.length
            ? { aliasIds: merged.map(({ id }) => id), aliasCwds: merged.map(({ cwd }) => cwd) }
            : {}),
        };
      });
    });
  }
  /** Only session creation in the reserved scope may call this. */
  async ensureProjectlessScope(): Promise<HostProject> {
    return this.db.storeScope(async () => {
      await this.db
        .prepare("INSERT OR IGNORE INTO projects VALUES (?, ?, ?)")
        .run(PROJECTLESS_SCOPE.id, PROJECTLESS_SCOPE.cwd, PROJECTLESS_SCOPE.name);
      return PROJECTLESS_SCOPE;
    });
  }
  /**
   * Pure reads of stored and unwritten session state beside the writer queue, on one committed
   * snapshot. The unwritten (not yet flushed) sessions are captured before the snapshot, so a
   * flush that commits meanwhile still shows its newer value. While a transaction holds
   * uncommitted in-memory state the snapshot uses the pre-transaction committed pending entries,
   * matching SQLite WAL's committed read snapshot without waiting behind the writer.
   * Inside a writer scope it runs there and sees that scope's own writes.
   */
  readScope<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.db.ownsScope || this.readStates.getStore()) return this.db.readScope(work, signal);
    return this.readStates.run({ pending: this.committedPendingSnapshot() }, () =>
      this.db.readScope(work, signal),
    );
  }
  private readonly readStates = new AsyncLocalStorage<{
    pending: ReadonlyMap<string, HostSession>;
  }>();
  /** Pre-transaction committed view of unwritten sessions, matching a WAL reader's snapshot. */
  private committedPendingSnapshot(): ReadonlyMap<string, HostSession> {
    const snapshot = new Map<string, HostSession>();
    for (const [id, entry] of this.pending) snapshot.set(id, entry.value);
    for (const [id, value] of this.flushing) snapshot.set(id, value);
    if (this.pendingBefore) {
      for (const [id, entry] of this.pendingBefore) {
        if (entry) snapshot.set(id, entry.value);
        else snapshot.delete(id);
      }
    }
    return snapshot;
  }
  /** Unwritten session this read works from: the captured committed set inside a read scope, else live. */
  private readPendingValue(id: string): HostSession | undefined {
    const captured = this.readStates.getStore();
    if (captured) return captured.pending.get(id);
    return this.flushing.get(id) ?? this.pending.get(id)?.value;
  }
  private readPendingEntries(): Iterable<[string, HostSession]> {
    const captured = this.readStates.getStore();
    if (captured) return captured.pending.entries();
    return Array.from(this.pending, ([id, entry]) => [id, entry.value]);
  }
  private matchingFolderProjects(project: HostProject, all: readonly HostProject[]): HostProject[] {
    const path = normalizeProjectPath(project.cwd);
    const folderKey = workFolderKey(project.cwd);
    const matches = all.filter(
      (row) =>
        row.id === project.id ||
        normalizeProjectPath(row.cwd) === path ||
        workFolderKey(row.cwd) === folderKey,
    );
    return matches.length ? matches : [project];
  }
  async canonicalProject(id: string): Promise<HostProject> {
    return this.db.readScope(async () => {
      const project = await this.project(id);
      return selectCanonicalProject(this.matchingFolderProjects(project, await this.projects()));
    });
  }
  /** Canonical project id first, followed by the other ids of the same folder: rows reached
   * through a link to it, and ids merged into one of them. */
  async projectFolderIds(id: string): Promise<string[]> {
    return this.db.readScope(async () => {
      const project = await this.project(id);
      const matches = this.matchingFolderProjects(project, await this.projects());
      const canonical = selectCanonicalProject(matches);
      const ids = [
        canonical.id,
        ...matches.filter((row) => row.id !== canonical.id).map((row) => row.id),
      ];
      return [...ids, ...ids.flatMap((row) => this.mergedProjects(row).map((old) => old.id))];
    });
  }
  /** True when both ids refer to the same registered project folder (including legacy aliases). */
  async sameProject(a: string | undefined, b: string | undefined): Promise<boolean> {
    if (!a || !b) return a === b;
    if (a === b) return true;
    if (isProjectlessScope(a) || isProjectlessScope(b)) return false;
    const [left, right] = await Promise.all([
      this.canonicalProject(a).catch(() => undefined),
      this.canonicalProject(b).catch(() => undefined),
    ]);
    return !!left && !!right && left.id === right.id;
  }
  async addProject(cwd: string, name: string, explicitlyOpened = false): Promise<HostProject> {
    if (cwd.trim().toLowerCase() === PROJECTLESS_SCOPE.cwd)
      throw new Error("This location is reserved for sessions without a project");
    // "~" and relative paths name no folder a turn can run in; POSIX, Windows and UNC forms count.
    if (!/^(?:[\\/]|[A-Za-z]:[\\/])/.test(cwd))
      throw new Error("A project folder must be an absolute path");
    return this.db.storeScope(async () => {
      // Use the same filesystem identity and folder key as desktop session discovery and
      // `projects.directory`, so a folder opened under another spelling stays one project.
      // The unique index on the folder key refuses a second row from any other writer.
      const path = normalizeProjectPath(cwd);
      const folderKey = workFolderKey(cwd);
      const matches = (await this.projects()).filter(
        (project) =>
          normalizeProjectPath(project.cwd) === path || workFolderKey(project.cwd) === folderKey,
      );
      const existing = matches.length ? selectCanonicalProject(matches) : undefined;
      if (!existing)
        await this.db
          .prepare("INSERT OR IGNORE INTO projects VALUES (?, ?, ?)")
          .run(randomUUID(), cwd, name);
      const project =
        existing ??
        ((await this.db
          .prepare("SELECT * FROM projects WHERE cwd=?")
          .get(cwd)) as unknown as HostProject);
      const opened =
        explicitlyOpened &&
        (await this.db.prepare("INSERT OR IGNORE INTO opened_projects VALUES (?)").run(project.id));
      // The store's own writes do not pass through the external mutation hook, so the registry
      // version moves here.
      if (!existing || (opened && opened.changes))
        this.afterCommit(() => {
          this.projectRegistryVersion++;
          this.changes.notify();
        });
      return project;
    });
  }
  /** The subset of `ids` this Host knows as deleted; ids are never reused. */
  async deletedSessionIds(ids: readonly string[]): Promise<string[]> {
    if (!ids.length) return [];
    return this.db.readScope(async () => {
      const rows = await this.db
        .prepare(`SELECT id FROM deleted_sessions WHERE id IN (${ids.map(() => "?").join(",")})`)
        .all(...ids);
      return rows.map((row) => String(row.id));
    });
  }
  /**
   * A project folder moved: the registered project follows it (keeping its id and feature data),
   * or, when the new folder is already registered, its sessions move there. Sessions whose own
   * folder was the old one follow too; a running session is left as it is.
   */
  async rebaseProject(fromCwd: string, toCwd: string): Promise<void> {
    const from = normalizeProjectPath(fromCwd);
    const to = normalizeProjectPath(toCwd);
    const fromKey = workFolderKey(fromCwd);
    const toKey = workFolderKey(toCwd);
    if (from === to && fromKey === toKey) return;
    await this.db.storeScope(async () => {
      const all = await this.projects();
      const sources = all.filter(
        (project) =>
          normalizeProjectPath(project.cwd) === from || workFolderKey(project.cwd) === fromKey,
      );
      if (!sources.length) return;
      const targets = all.filter(
        (project) =>
          normalizeProjectPath(project.cwd) === to || workFolderKey(project.cwd) === toKey,
      );
      let target = targets.length ? selectCanonicalProject(targets) : undefined;
      await this.transaction(async () => {
        if (!target) {
          target = sources[0]!;
          await this.db.prepare("UPDATE projects SET cwd=? WHERE id=?").run(toCwd, target.id);
        }
        this.touchProject(target.id);
        this.afterCommit(() => {
          this.projectRegistryVersion++;
          this.changes.notify();
        });
      });
      const owner = target!;
      // The session snapshot carries its project id, so a move is a save, not a column update.
      for (const project of [owner, ...sources.filter((source) => source.id !== owner.id)]) {
        const rows = await this.db
          .prepare("SELECT id, session_cwd FROM session_state WHERE project_id=?")
          .all(project.id);
        for (const row of rows) {
          const follows =
            row.session_cwd != null && normalizeProjectPath(String(row.session_cwd)) === from;
          if (project.id === owner.id && !follows) continue;
          const id = String(row.id);
          await this.withAuthorityGeneration(id, undefined, async () => {
            const current = await this.session(id);
            if (current.status === "running") return;
            await this.save(
              {
                ...current,
                projectId: owner.id,
                revision: current.revision + 1,
                session: follows ? { ...current.session, cwd: toCwd } : current.session,
              },
              { type: "session.metadata", patch: {} },
            );
          });
        }
      }
    });
  }
  private remember(value: HostSession, weight?: number): HostSession {
    if (weight === undefined && this.cache.get(value.session.id) === value)
      weight = this.cacheWeights.get(value.session.id);
    weight ??= snapshotWeight(value);
    this.cache.delete(value.session.id);
    this.cache.set(value.session.id, value);
    this.cacheWeights.set(value.session.id, weight);
    let bytes = [...this.cache.keys()].reduce(
      (sum, id) => sum + (this.cacheWeights.get(id) ?? 0),
      0,
    );
    while (this.cache.size > CACHED_SESSIONS || bytes > CACHED_SESSION_BYTES) {
      // One active transcript is already owned by the engine. Keeping its
      // immutable reference avoids rehydrating a giant journal every token.
      if (this.cache.size === 1 && value.status === "running") break;
      const id = this.cache.keys().next().value!;
      bytes -= this.cacheWeights.get(id) ?? 0;
      this.cache.delete(id);
      this.cacheWeights.delete(id);
    }
    return value;
  }
  /** Repair missing visual metadata only on fresh reads, before session access checks and sync. */
  private rememberLoaded(value: HostSession): HostSession {
    for (const block of value.session.blocks) {
      const tool = block.tool;
      if (
        block.role !== "tool" ||
        block.inlineVisual ||
        block.streaming ||
        !tool ||
        tool.outputTruncated
      )
        continue;
      const visual = toolInlineVisual(tool.kind, tool.title, tool.status, tool.detail);
      if (visual?.version === 2) block.inlineVisual = visual;
    }
    return this.remember(value);
  }
  private async find(id: string): Promise<HostSession | undefined> {
    const unwritten = this.pending.get(id);
    if (unwritten) {
      if (unwritten.value.authorityGeneration !== undefined)
        await assertHostAuthority(this.db, id, unwritten.value.authorityGeneration);
      return unwritten.value;
    }
    const cached = this.cache.get(id);
    if (cached) {
      if (cached.authorityGeneration !== undefined)
        await assertHostAuthority(this.db, id, cached.authorityGeneration);
      return this.remember(cached);
    }
    const readSignal = this.sessionReadSignals.getStore();
    if (readSignal && this.sessionReadPath !== ":memory:") {
      readSignal.throwIfAborted();
      const value = await this.sessionReadProcesses.read<HostSession | undefined>(
        { kind: "host", path: this.sessionReadPath, sessionId: id },
        readSignal,
      );
      readSignal.throwIfAborted();
      if (!value) return undefined;
      const source = await this.db.prepare("SELECT revision FROM session_state WHERE id=?").get(id);
      if (!source || Number(source.revision) !== value.revision || value.session.id !== id)
        throw new Error("Host session source changed while reading.");
      if (value.authorityGeneration !== undefined)
        await assertHostAuthority(this.db, id, value.authorityGeneration);
      readSignal.throwIfAborted();
      return this.rememberLoaded(value);
    }
    const row = await this.db.prepare("SELECT snapshot FROM sessions WHERE id=?").get(id);
    if (!row) return undefined;
    let value = JSON.parse(String(row.snapshot)) as HostSession;
    const journal = await this.db
      .prepare("SELECT * FROM session_journal WHERE session_id=?")
      .get(id);
    if (journal && Number(journal.revision) > value.revision) {
      const blocks = new Map(value.session.blocks.map((block) => [block.id, block]));
      const revisions = { ...value.blockRevisions };
      for (const changed of await this.db
        .prepare("SELECT * FROM session_journal_blocks WHERE session_id=?")
        .all(id)) {
        blocks.set(String(changed.block_id), JSON.parse(String(changed.payload)));
        revisions[String(changed.block_id)] = Number(changed.revision);
      }
      const metadata = JSON.parse(String(journal.metadata)) as HostSession;
      const ids = JSON.parse(String(journal.block_ids)) as string[];
      value = {
        ...metadata,
        blockRevisions: Object.fromEntries(
          ids.map((blockId) => [blockId, revisions[blockId] ?? value.revision]),
        ),
        session: {
          ...metadata.session,
          blocks: ids.map((blockId) => {
            const block = blocks.get(blockId);
            if (!block) throw new Error("Incomplete session journal");
            return block;
          }),
        },
      };
    }
    return this.rememberLoaded(value);
  }
  /** Cold cancellable reads parse outside the SQL queue; see `prefetchColdSession`. */
  private async cancellableSessionRead<T>(
    id: string,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> {
    const oversized = await prefetchColdSession({
      id,
      signal,
      path: this.sessionReadPath,
      processes: this.sessionReadProcesses,
      db: this.db,
      resident: (key) => this.pending.has(key) || this.cache.has(key),
      admit: (value) => this.rememberLoaded(value),
    });
    // A transcript over the child's reply budget is parsed in the queue, as an
    // unsignalled read is; the signal still cancels the queued work.
    return oversized ? this.db.scope(work, signal) : this.withReadCancellation(signal, work);
  }
  async session(id: string, signal?: AbortSignal): Promise<HostSession> {
    if (signal) return this.cancellableSessionRead(id, signal, () => this.session(id));
    return this.db.storeScope(async () => {
      const value = await this.find(id);
      if (!value) throw new Error("Session not found on this machine");
      return { ...value, unread: sessionUnread(value), snoozedUntil: value.snoozedUntil ?? null };
    });
  }
  /** Authorization must not parse/load a transcript, even on a cold cache. */
  async sessionAuthority(id: string): Promise<{ projectId: string; provider: string } | undefined> {
    return this.readScope(async () => {
      const pending = this.readPendingValue(id);
      if (pending) return { projectId: pending.projectId, provider: pending.session.harness };
      const row = await this.db
        .prepare("SELECT project_id,harness FROM session_state WHERE id=?")
        .get(id);
      return row && { projectId: String(row.project_id), provider: String(row.harness) };
    });
  }
  /**
   * Committed project membership for a session beside the writer queue, without loading or
   * parsing its transcript snapshot. Preserves `readScope` pending/flushing/transaction
   * isolation and enforces host authority fencing when the session carries a generation.
   */
  async sessionProjectMembership(id: string): Promise<{ projectId: string } | undefined> {
    return this.readScope(async () => {
      const pending = this.readPendingValue(id);
      if (pending) {
        if (pending.authorityGeneration !== undefined)
          await assertHostAuthority(this.db, id, pending.authorityGeneration);
        return { projectId: pending.projectId };
      }
      const row = await this.db
        .prepare(
          `SELECT project_id,
            json_extract(summary, '$.authorityGeneration') AS authority_generation
          FROM session_state WHERE id=?`,
        )
        .get(id);
      if (!row) return undefined;
      const authorityGeneration =
        row.authority_generation == null ? undefined : Number(row.authority_generation);
      if (authorityGeneration !== undefined)
        await assertHostAuthority(this.db, id, authorityGeneration);
      return { projectId: String(row.project_id) };
    });
  }
  /** Watch decisions can retire a link, so observe queued writes, but only read one row. */
  async sessionWatchState(id: string) {
    return this.db.storeScope(async () => {
      let resident = this.readPendingValue(id) ?? this.cache.get(id);
      if (!resident) {
        const row = await this.db
          .prepare(`SELECT status,
          json_extract(summary, '$.authorityGeneration') AS generation,
          json_extract(summary, '$.archived') AS archived,
          json_type(summary, '$.delegationParent') AS parent_type
          FROM session_state WHERE id=?`)
          .get(id);
        if (!row) return undefined;
        if (row.parent_type != null) {
          if (row.generation != null)
            await assertHostAuthority(this.db, id, Number(row.generation));
          return {
            status: String(row.status),
            archived: row.archived === 1,
            delegated: row.parent_type !== "null",
          };
        }
        // Legacy summaries cannot distinguish a child session from a standalone one.
        resident = await this.session(id);
      }
      if (resident.authorityGeneration !== undefined)
        await assertHostAuthority(this.db, id, resident.authorityGeneration);
      return {
        status: resident.status,
        archived: resident.archived === true,
        delegated: !!decodeDelegationParent(
          resident.session.modelSettings?.[DELEGATION_PARENT_KEY],
        ),
      };
    });
  }
  /** Lightweight existence/running check for queue RPCs; never loads blocks. */
  async sessionStatus(id: string): Promise<string> {
    return this.readScope(async () => {
      const pending = this.readPendingValue(id);
      if (pending) return pending.status;
      const row = await this.db.prepare("SELECT status FROM session_state WHERE id=?").get(id);
      if (!row) throw sessionNotFound();
      return String(row.status);
    });
  }
  /** Latest turn id of a session from its state row; never loads or parses the transcript. */
  async sessionRunId(id: string): Promise<string | undefined> {
    return this.readScope(async () => {
      const pending = this.readPendingValue(id);
      if (pending) return pending.runId;
      // Legacy rows without a summary fall back to the snapshot inside SQLite.
      const row = await this.db
        .prepare(
          `SELECT CASE WHEN summary IS NULL THEN
            (SELECT json_extract(snapshot, '$.runId') FROM sessions WHERE sessions.id=session_state.id)
            ELSE json_extract(summary, '$.runId') END AS run_id
          FROM session_state WHERE id=?`,
        )
        .get(id);
      if (!row) throw sessionNotFound();
      return typeof row.run_id === "string" && row.run_id ? row.run_id : undefined;
    });
  }
  /** Fresh durable or pending identity for deferred startup binding. */
  async sessionStartupIdentity(id: string): Promise<
    | {
        projectId: string;
        revision: number;
        workspaceId?: string;
        providerSessionId: string | null;
        harness: string | null;
        cwd: string | null;
      }
    | undefined
  > {
    return this.readScope(async () => {
      const pending = this.readPendingValue(id);
      if (pending)
        return {
          projectId: pending.projectId,
          revision: pending.revision,
          workspaceId: pending.session.workspaceId,
          providerSessionId: pending.session.providerSessionId || null,
          harness: pending.session.harness ?? null,
          cwd: pending.session.cwd ?? null,
        };
      const row = await this.db
        .prepare(
          "SELECT project_id,revision,provider_session_id,harness,session_cwd,json_extract(summary,'$.workspaceId') AS workspace_id FROM session_state WHERE id=?",
        )
        .get(id);
      return row
        ? {
            projectId: String(row.project_id),
            revision: Number(row.revision),
            workspaceId: row.workspace_id == null ? undefined : String(row.workspace_id),
            providerSessionId: row.provider_session_id ? String(row.provider_session_id) : null,
            harness: row.harness == null ? null : String(row.harness),
            cwd: row.session_cwd == null ? null : String(row.session_cwd),
          }
        : undefined;
    });
  }
  /**
   * Session summaries of one project. A cached list is served without the database; a miss
   * reads the stored rows on a read connection beside the writer. Only rows that must be
   * rebuilt and written back (legacy projections) take the writer queue.
   */
  async summaries(id: string): Promise<HostSessionSummary[]> {
    const projectId = this.currentProjectId(id);
    if (this.db.ownsScope) return this.summariesLocked(projectId);
    // Everything the cache is keyed by is read before the snapshot: a later change moves
    // one of these, so rows older than their key are never cached.
    const outermost = !this.readStates.getStore();
    const external = await this.db.dataVersion();
    const version = this.projectVersion(projectId);
    const mutations = this.db.dataMutationVersion;
    const saves = this.summarySaves;
    const entry = this.summaryRows.get(projectId);
    // A nested read keeps its outer scope's snapshot; the live cache may already be newer.
    if (outermost && entry?.version === version && entry.external === external) {
      const unpatched = this.unpatchedSummaries.get(projectId);
      if (!unpatched?.size) {
        entry.sorted ??= [...entry.rows.values()].sort(compareSummaryActivity);
        return entry.sorted.slice();
      }
      const rows = new Map(entry.rows);
      for (const [id, value] of unpatched) rows.set(id, this.summaryOf(value));
      return [...rows.values()].sort(compareSummaryActivity);
    }
    const read = () => this.readStoredSummaries(projectId, entry);
    const stored = outermost ? await this.readScope(read) : await read();
    if (!stored) return this.summariesLocked(projectId);
    const { list, raws } = stored;
    list.sort(compareSummaryActivity);
    // Only a read that owned its snapshot is cached, and only when nothing the store knows
    // moved while it ran; a nested read began its snapshot before these stamps.
    const externalAfter = outermost ? await this.db.dataVersion() : undefined;
    if (
      outermost &&
      !this.inTransaction &&
      list.length <= SUMMARY_ROWS &&
      version === this.projectVersion(projectId) &&
      mutations === this.db.dataMutationVersion &&
      saves === this.summarySaves &&
      external === externalAfter
    ) {
      this.setSummaryRows(projectId, {
        version,
        external,
        rows: new Map(list.map((item) => [item.id, item])),
        raw: raws,
        sorted: list,
      });
      while (this.summaryRows.size > SUMMARY_PROJECTS || this.summaryRowCount > SUMMARY_ROWS)
        this.dropSummaryRows(this.summaryRows.keys().next().value!);
    }
    return list.slice();
  }
  /** Current summaries of the stored rows, or `undefined` when any row needs rebuilding. */
  private async readStoredSummaries(
    projectId: string,
    entry: SummaryEntry | undefined,
  ): Promise<{ list: HostSessionSummary[]; raws: Map<string, string> } | undefined> {
    const rows = await this.db
      .prepare("SELECT id, revision, summary FROM session_state WHERE project_id=?")
      .all(projectId);
    const list: HostSessionSummary[] = [];
    const raws = new Map<string, string>();
    for (const row of rows) {
      const id = String(row.id);
      const pending = this.readPendingValue(id);
      if (pending) {
        if (pending.authorityGeneration !== undefined)
          await assertHostAuthority(this.db, id, pending.authorityGeneration);
        list.push(this.summaryOf(pending));
        continue;
      }
      const stored = row.summary == null ? undefined : String(row.summary);
      // An unchanged stored summary reuses the parsed copy the cache already holds.
      const reused =
        stored !== undefined && entry?.raw.get(id) === stored ? entry.rows.get(id) : undefined;
      const cached = reused ?? (stored ? (JSON.parse(stored) as HostSessionSummary) : undefined);
      if (!cached || !hasCurrentSummaryFields(cached)) return undefined;
      raws.set(id, stored!);
      list.push(cached);
    }
    return { list, raws };
  }
  private async summariesLocked(projectId: string): Promise<HostSessionSummary[]> {
    return this.db.storeScope(async () => {
      const external = await this.dataVersion();
      const version = this.projectVersion(projectId);
      const entry = this.summaryRows.get(projectId);
      if (
        !this.inTransaction &&
        entry?.version === this.projectVersion(projectId) &&
        entry.external === external
      ) {
        entry.sorted ??= [...entry.rows.values()].sort(compareSummaryActivity);
        return entry.sorted.slice();
      }
      const rows = await this.db
        .prepare("SELECT id, revision, summary FROM session_state WHERE project_id=?")
        .all(projectId);
      const list: HostSessionSummary[] = [];
      const raws = new Map<string, string>();
      let refreshComplete = true;
      // Bound concurrent transcript reads and write legacy projections in small CAS batches.
      for (let offset = 0; offset < rows.length; offset += 32) {
        const updates: { id: string; revision: number; old: string | null; value: string }[] = [];
        const batch = await Promise.all(
          rows.slice(offset, offset + 32).map(async (row) => {
            const id = String(row.id);
            const unwritten = this.pending.get(id);
            if (unwritten) {
              if (unwritten.value.authorityGeneration !== undefined)
                await assertHostAuthority(this.db, id, unwritten.value.authorityGeneration);
              return summary(unwritten.value);
            }
            const stored = row.summary == null ? undefined : String(row.summary);
            // An unchanged stored summary reuses the parsed copy the cache already holds.
            const reused =
              stored !== undefined && entry?.raw.get(id) === stored
                ? entry?.rows.get(id)
                : undefined;
            const cached =
              reused ?? (stored ? (JSON.parse(stored) as HostSessionSummary) : undefined);
            if (cached && hasCurrentSummaryFields(cached)) {
              if (stored !== undefined) raws.set(id, stored);
              return cached;
            }
            const fresh = summary(await this.session(id));
            const value = JSON.stringify(fresh);
            updates.push({
              id,
              revision: Number(row.revision),
              old: stored ?? null,
              value,
            });
            raws.set(id, value);
            return fresh;
          }),
        );
        list.push(...batch);
        const safe = updates.filter((update) => !this.pending.has(update.id));
        if (safe.length !== updates.length) refreshComplete = false;
        if (safe.length) {
          const placeholders = safe.map(() => "(?,?,?,?)").join(",");
          const result = await this.db
            .prepare(
              `WITH refreshed(id, revision, old_summary, new_summary) AS (VALUES ${placeholders})
            UPDATE session_state SET summary=(SELECT new_summary FROM refreshed WHERE refreshed.id=session_state.id)
            WHERE EXISTS (SELECT 1 FROM refreshed WHERE refreshed.id=session_state.id
              AND refreshed.revision=session_state.revision AND refreshed.old_summary IS session_state.summary)
              AND NOT EXISTS (SELECT 1 FROM host_authority_heads WHERE session_id=session_state.id)`,
            )
            .run(
              ...safe.flatMap((update) => [update.id, update.revision, update.old, update.value]),
            );
          if (Number(result.changes) !== safe.length) refreshComplete = false;
        }
      }
      list.sort(compareSummaryActivity);
      if (
        !this.inTransaction &&
        refreshComplete &&
        list.length <= SUMMARY_ROWS &&
        version === this.projectVersion(projectId) &&
        external === (await this.dataVersion())
      ) {
        this.setSummaryRows(projectId, {
          version,
          external,
          rows: new Map(list.map((item) => [item.id, item])),
          raw: raws,
          sorted: list,
        });
        while (this.summaryRows.size > SUMMARY_PROJECTS || this.summaryRowCount > SUMMARY_ROWS)
          this.dropSummaryRows(this.summaryRows.keys().next().value!);
      }
      return list.slice();
    });
  }
  /** Whether any session of the project is running, without building
   * summaries. Unwritten state wins over the stored row. */
  async hasRunning(projectId: string): Promise<boolean> {
    return this.readScope(async () => {
      const ids = isProjectlessScope(projectId)
        ? [projectId]
        : await this.projectFolderIds(projectId).catch(() => [projectId]);
      const idSet = new Set(ids);
      for (const [, value] of this.readPendingEntries())
        if (idSet.has(value.projectId) && value.status === "running") return true;
      const placeholders = ids.map(() => "?").join(",");
      for (const row of await this.db
        .prepare(
          `SELECT id FROM session_state WHERE project_id IN (${placeholders}) AND status='running'`,
        )
        .all(...ids))
        if (!this.readPendingValue(String(row.id))) return true;
      return false;
    });
  }
  /** Whether a delegated child of this conversation runs now, unwritten state first. */
  async delegatedChildRunning(parentSessionId: string): Promise<boolean> {
    return this.readScope(async () => {
      const rows = await this.db
        .prepare(
          `SELECT id FROM session_state WHERE status='running' AND json_valid(summary)
          AND json_extract(summary, '$.delegationParent.parentSessionId')=?`,
        )
        .all(parentSessionId);
      return rows.some(({ id }) => {
        const pending = this.readPendingValue(String(id));
        return !pending || pending.status === "running";
      });
    });
  }
  /** Exact run identities for admission, with unwritten state taking precedence. */
  async runningSessionRuns(): Promise<{ sessionId: string; projectId: string; runId: string }[]> {
    return this.readScope(async () => {
      // Only legacy rows without a summary need to extract the ID from the snapshot in SQLite.
      const rows = await this.db
        .prepare(
          `SELECT id, project_id, CASE WHEN summary IS NULL THEN
            (SELECT json_extract(snapshot, '$.runId') FROM sessions WHERE sessions.id=st.id)
            ELSE json_extract(summary, '$.runId') END AS run_id
          FROM session_state st WHERE status='running'`,
        )
        .all();
      const runs: { sessionId: string; projectId: string; runId: string }[] = [];
      for (const row of rows) {
        const sessionId = String(row.id);
        if (!this.readPendingValue(sessionId) && typeof row.run_id === "string" && row.run_id)
          runs.push({ sessionId, projectId: String(row.project_id), runId: row.run_id });
      }
      for (const [sessionId, value] of this.readPendingEntries()) {
        if (value.status === "running" && value.runId)
          runs.push({ sessionId, projectId: value.projectId, runId: value.runId });
      }
      return runs;
    });
  }
  /** The session and its sync answer from one writer admission, so both describe one revision. */
  async sessionSync(
    id: string,
    revision?: number,
    signal?: AbortSignal,
  ): Promise<{ current: HostSession; sync: SessionSync }> {
    if (signal)
      return this.cancellableSessionRead(id, signal, () => this.sessionSync(id, revision));
    return this.db.storeScope(async () => {
      const value = await this.session(id);
      if (revision === value.revision)
        return { current: value, sync: { kind: "unchanged", revision } };
      const { blockRevisions, ...snapshot } = value;
      if (revision === undefined || revision > value.revision || !blockRevisions)
        return { current: value, sync: { kind: "snapshot", value: snapshot } };
      const {
        session: { blocks, ...session },
        ...rest
      } = snapshot;
      return {
        current: value,
        sync: {
          kind: "delta",
          base: revision,
          value: { ...rest, session },
          blockIds: blocks.map((block) => block.id),
          blocks: blocks.filter((block) => (blockRevisions[block.id] ?? value.revision) > revision),
        },
      };
    });
  }
  async sync(id: string, revision?: number, signal?: AbortSignal): Promise<SessionSync> {
    return (await this.sessionSync(id, revision, signal)).sync;
  }
  /** Everything startup needs per session, without parsing transcripts. */
  async startupStates(candidateWorkspaceId?: string, candidatePath?: string) {
    await this.mergeProjects();
    return this.db.storeScope(() =>
      startupSessionStates(
        this.db,
        [...this.pending.keys()],
        (id) => this.pending.get(id)?.value,
        (id) => this.session(id),
        candidateWorkspaceId,
        candidatePath,
      ),
    );
  }
  async sessions(projectId?: string): Promise<HostSession[]> {
    return this.db.storeScope(async () => {
      const rows = projectId
        ? await this.db
            .prepare("SELECT id FROM session_state WHERE project_id=?")
            .all(this.currentProjectId(projectId))
        : await this.db.prepare("SELECT id FROM session_state").all();
      return (await Promise.all(rows.map(async (row) => await this.session(String(row.id))))).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
    });
  }
  /** Candidate metadata is bounded before loading any transcript. */
  async recentSessionIds(id: string, limit: number): Promise<string[]> {
    const projectId = this.currentProjectId(id);
    return this.readScope(async () => {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new Error("Invalid candidate limit");
      const pending: HostSession[] = [];
      for (const [, value] of this.readPendingEntries())
        if (value.projectId === projectId) pending.push(value);
      const rows = await this.db
        .prepare(
          "SELECT id,updated_at FROM session_state WHERE project_id=? ORDER BY updated_at DESC,id ASC LIMIT ?",
        )
        .all(projectId, limit + pending.length);
      const candidates = new Map(rows.map((row) => [String(row.id), Number(row.updated_at)]));
      for (const value of pending) candidates.set(value.session.id, value.updatedAt);
      return [...candidates]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, limit)
        .map(([id]) => id);
    });
  }
  /** Sessions whose latest state is still in memory, for readers that query SQLite directly. */
  pendingSessionValues(): HostSession[] {
    return Array.from(this.readPendingEntries(), ([, value]) => value);
  }
  /** Usage reads expose only timing/token metadata. SQLite projects persisted JSON;
   * no transcript text or full snapshot is parsed into JS on this read path. */
  async usageMetadataPage(
    id: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<UsageMetadataPage> {
    const projectId = this.currentProjectId(id);
    return this.db.storeScope(async () => {
      await this.project(projectId);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new Error("Invalid usage page limit");
      const candidates = await this.db
        .prepare(
          "SELECT st.id,CASE WHEN j.revision>s.revision THEN json_extract(j.metadata,'$.session.harness') ELSE st.harness END AS harness FROM session_state st JOIN sessions s ON s.id=st.id LEFT JOIN session_journal j ON j.session_id=st.id WHERE st.project_id=? AND st.id>? ORDER BY st.id LIMIT ?",
        )
        .all(projectId, cursor ?? "", limit + 1);
      const selected = candidates.slice(0, limit);
      const sessions: UsageMetadataPage["sessions"] = [];
      let budget = 32 * 1024 * 1024;
      let skippedSessions = 0;
      const cap = 4000;
      for (const candidate of selected) {
        const sessionId = String(candidate.id);
        const pending = this.pending.get(sessionId)?.value;
        if (pending) {
          const turns: UsageTurnMetadata[] = [];
          let visited = 0;
          for (const block of pending.session.blocks) {
            if (++visited > 10000 || turns.length > cap) break;
            if (block.role !== "user") continue;
            turns.push({
              startedAt: block.startedAt,
              durationMs: block.durationMs,
              draft: block.draft,
              continuationOf: block.continuationOf,
              inputTokens: block.turnMetrics?.inputTokens,
              outputTokens: block.turnMetrics?.outputTokens,
              cacheReadTokens: block.turnMetrics?.cacheReadTokens,
              cacheWriteTokens: block.turnMetrics?.cacheWriteTokens,
            });
          }
          sessions.push({
            sessionId,
            provider: pending.session.harness,
            turns: turns.slice(0, cap),
            turnsTruncated: visited > 10000 || turns.length > cap,
          });
          continue;
        }
        const size = await this.db
          .prepare(
            "SELECT length(CAST(snapshot AS BLOB)) + COALESCE((SELECT SUM(length(CAST(payload AS BLOB))) FROM session_journal_blocks WHERE session_id=?),0) + COALESCE((SELECT length(CAST(metadata AS BLOB))+length(CAST(block_ids AS BLOB)) FROM session_journal WHERE session_id=?),0) AS bytes FROM sessions WHERE id=?",
          )
          .get(sessionId, sessionId, sessionId);
        const bytes = Number(size?.bytes ?? 0);
        if (bytes > 4 * 1024 * 1024 || bytes > budget) {
          skippedSessions++;
          continue;
        }
        budget -= bytes;
        const turns = (await this.db
          .prepare(
            `WITH base AS MATERIALIZED (
          SELECT json_extract(value,'$.id') AS block_id,value AS payload
          FROM sessions,json_each(snapshot,'$.session.blocks') WHERE sessions.id=?
        ), current_journal AS (
          SELECT j.* FROM session_journal j JOIN sessions s ON s.id=j.session_id
          WHERE j.session_id=? AND j.revision>s.revision
        ), effective AS (
          SELECT COALESCE(d.payload,b.payload) AS payload FROM current_journal j,json_each(j.block_ids) ids
          LEFT JOIN session_journal_blocks d ON d.session_id=j.session_id AND d.block_id=ids.value
          LEFT JOIN base b ON b.block_id=ids.value
          UNION ALL SELECT payload FROM base WHERE NOT EXISTS(SELECT 1 FROM current_journal)
        ) SELECT json_extract(payload,'$.startedAt') AS startedAt,json_extract(payload,'$.durationMs') AS durationMs,
          json_extract(payload,'$.draft') AS draft,json_extract(payload,'$.continuationOf') AS continuationOf,
          json_extract(payload,'$.turnMetrics.inputTokens') AS inputTokens,json_extract(payload,'$.turnMetrics.outputTokens') AS outputTokens,
          json_extract(payload,'$.turnMetrics.cacheReadTokens') AS cacheReadTokens,json_extract(payload,'$.turnMetrics.cacheWriteTokens') AS cacheWriteTokens
        FROM effective WHERE json_extract(payload,'$.role')='user' LIMIT ?`,
          )
          .all(sessionId, sessionId, cap + 1)) as unknown as UsageTurnMetadata[];
        sessions.push({
          sessionId,
          provider: String(candidate.harness ?? "unknown"),
          turns: turns.slice(0, cap),
          turnsTruncated: turns.length > cap,
        });
      }
      return {
        sessions,
        scannedSessions: selected.length,
        skippedSessions,
        nextCursor: candidates.length > limit ? String(selected.at(-1)!.id) : null,
      };
    });
  }
  /** Reads the indexed revision column without parsing the transcript snapshot. */
  async sessionRevision(id: string): Promise<number | undefined> {
    return this.db.storeScope(async () => {
      const pending = this.pending.get(id);
      if (pending) return pending.value.revision;
      const cached = this.cache.get(id);
      if (cached) return cached.revision;
      return (await this.sessionStateMetadata(id))?.revision;
    });
  }
  async sessionStateMetadata(id: string): Promise<SessionStateMetadata | undefined> {
    return this.db.storeScope(async () => {
      const resident = this.pending.get(id)?.value ?? this.cache.get(id);
      if (resident) return stateMetadataOf(resident);
      const known = this.stateMetadata.get(id);
      if (known) {
        this.stateMetadata.delete(id);
        this.stateMetadata.set(id, known);
        return known;
      }
      const value = await this.storedStateMetadata(id);
      if (value) this.rememberStateMetadata(id, value);
      return value;
    });
  }
  /**
   * Metadata for pure session reads, beside the writer queue. It answers with the state before
   * an open transaction, and keeps an unwritten value visible until its checkpoint commits.
   * Decisions that must follow queued writes use `sessionStateMetadata`.
   */
  async sessionReadMetadata(id: string): Promise<SessionStateMetadata | undefined> {
    if (this.db.ownsScope) return this.sessionStateMetadata(id);
    const unwritten = this.pendingBefore?.has(id)
      ? this.pendingBefore.get(id)?.value
      : (this.flushing.get(id) ?? this.pending.get(id)?.value);
    return this.db.readScope(() =>
      unwritten ? stateMetadataOf(unwritten) : this.storedStateMetadata(id),
    );
  }
  private async storedStateMetadata(id: string): Promise<SessionStateMetadata | undefined> {
    const row = await this.db
      .prepare(
        `SELECT project_id, revision, status,
          json_extract(summary, '$.authorityGeneration') AS authority_generation,
          COALESCE(json_extract(summary, '$.createdAt'), updated_at) AS created_at
        FROM session_state WHERE id=?`,
      )
      .get(id);
    if (!row) return undefined;
    return {
      projectId: String(row.project_id),
      revision: Number(row.revision),
      status: row.status as HostSession["status"],
      authorityGeneration:
        row.authority_generation == null ? undefined : Number(row.authority_generation),
      createdAt: row.created_at == null ? undefined : Number(row.created_at),
    };
  }
  private rememberStateMetadata(id: string, value: SessionStateMetadata) {
    this.stateMetadata.delete(id);
    this.stateMetadata.set(id, value);
    while (this.stateMetadata.size > 4096)
      this.stateMetadata.delete(this.stateMetadata.keys().next().value!);
  }
  private updateStateMetadata(value: HostSession) {
    const update = () => this.rememberStateMetadata(value.session.id, stateMetadataOf(value));
    if (this.inTransaction) this.transactionEffects.commit.push(update);
    else update();
  }
  /** Returns the saved value, stamped with per-block change revisions.
   * `deferred` marks a save caused purely by streamed deltas: memory is
   * current at once, SQLite catches up at the next checkpoint.
   * `volatile` marks live tool output: memory and readers are current at once, but the
   * save records no event row and arms no checkpoint. Its blocks reach SQLite with the
   * next save that does, or at shutdown; a crash loses them.
   * `revisionGap` lets crash recovery skip the revisions readers may have seen before the
   * crash, so a reader's cursor never names a recovered revision with other content. */
  async save(
    input: HostSession,
    event: unknown,
    options: {
      deferred?: boolean;
      journal?: boolean;
      volatile?: boolean;
      revisionGap?: number;
      blockChanges?: BlockChanges;
    } = {},
  ): Promise<HostSession> {
    // A caller that kept the id of a merged project still writes to the project it is today.
    if (this.projectMoves.has(input.projectId))
      input = { ...input, projectId: this.currentProjectId(input.projectId) };
    const buffered = options.deferred || options.journal || options.volatile;
    const durability = buffered ? "checkpoint" : undefined;
    const save = (): Promise<HostSession> =>
      this.sessionWrite(
        input.session.id,
        input.authorityGeneration,
        async (authorityGeneration) => {
          const previous = await this.find(input.session.id);
          // Refused before anything is buffered or written: a stale revision must
          // never reach the pending rows, where every later write would replay it.
          assertNextRevision(
            input.session.id,
            previous?.revision,
            input.revision,
            options.revisionGap,
          );
          // Legacy mirrors may omit display provenance. They cannot erase
          // or replace a Host-accepted author on the same block identity.
          const previousIndex = previous ? indexBlocks(previous.session.blocks) : undefined;
          let provenanceChanged = false;
          let blocks = input.session.blocks;
          const repaired = new Map<string, Block>();
          let positions: Map<string, number> | undefined;
          const positionOf = (id: string) => {
            const oldPosition = previousIndex!.positions.get(id)!;
            return blocks[oldPosition]?.id === id
              ? oldPosition
              : (positions ??= new Map(blocks.map((block, index) => [block.id, index]))).get(id);
          };
          const repair = (position: number, kept: Partial<Block>) => {
            if (!provenanceChanged) blocks = blocks.slice();
            provenanceChanged = true;
            blocks[position] = { ...blocks[position], ...kept };
            repaired.set(blocks[position].id, blocks[position]);
          };
          for (const [id, author] of previousIndex?.authors ?? []) {
            const position = positionOf(id);
            if (position === undefined) continue;
            const block = blocks[position];
            // By value, not by key order: native storage writes the same author sorted.
            if (block.author && !isDeepStrictEqual(block.author, author))
              throw new Error("Host message authorship cannot be replaced.");
            if (!block.author) repair(position, { author });
          }
          // The same for the mark of text whose author is unknown.
          for (const id of previousIndex?.marked ?? []) {
            const position = positionOf(id);
            if (position !== undefined && !blocks[position].agentText)
              repair(position, { agentText: true });
          }
          let managedBy =
            input.session.managedBy ??
            input.managedBy ??
            previous?.session.managedBy ??
            previous?.managedBy;
          const previousManagement = previous?.session.managedBy ?? previous?.managedBy;
          if (
            previousManagement?.detachedAt !== undefined &&
            managedBy &&
            ((previousManagement.jobId && previousManagement.jobId === managedBy.jobId) ||
              (previousManagement.supervisionId &&
                previousManagement.supervisionId === managedBy.supervisionId))
          )
            managedBy = { ...managedBy, detachedAt: previousManagement.detachedAt };
          const accepted =
            managedBy || provenanceChanged
              ? {
                  ...input,
                  ...(managedBy ? { managedBy } : {}),
                  session: {
                    ...input.session,
                    ...(managedBy ? { managedBy } : {}),
                    blocks: provenanceChanged ? blocks : input.session.blocks,
                  },
                }
              : input;
          const canBuffer = buffered && previous && previous.projectId === input.projectId;
          let changes = options.blockChanges;
          if (provenanceChanged && changes)
            changes = new Map([...changes].map(([id, block]) => [id, repaired.get(id) ?? block]));
          if (canBuffer && !changes) {
            changes = changedBlocks(previous.session.blocks, accepted.session.blocks);
            if (!changes) {
              const position = streamingTextUpdate(
                previous.session.blocks,
                accepted.session.blocks,
              );
              if (position !== undefined) {
                const block = accepted.session.blocks[position];
                changes = new Map([[block.id, block]]);
              }
            }
          }
          // Patch the index before asking for the new shell state or its summary.
          const structural = canBuffer
            ? patchBlockIndex(previous.session.blocks, accepted.session.blocks, changes)
            : false;
          const nextIndex = indexBlocks(accepted.session.blocks);
          const lastActivityAt = nextSessionLastActivity(
            accepted,
            previous,
            event,
            nextIndex,
            previousIndex,
            changes,
          );
          const value = {
            ...accepted,
            lastActivityAt,
            ...sessionAttention(
              accepted,
              previous,
              (event as { type?: string } | null)?.type === "session.metadata",
              changes,
              previousIndex?.positions,
            ),
            ...(authorityGeneration === undefined ? {} : { authorityGeneration }),
            // Older snapshots have no creation time. Preserve their last recorded
            // timestamp when they are first written by this version of the host.
            createdAt:
              input.createdAt ?? previous?.createdAt ?? previous?.updatedAt ?? input.updatedAt,
            blockRevisions: blockRevisions(previous, accepted, changes),
          };
          const id = value.session.id;
          const row = { revision: value.revision, event };
          if (canBuffer) {
            const unwritten = this.pending.get(id);
            // Limit how many revisions recovery can lose. Flush the old entry before
            // accepting another one at the limit, within the same SQL transaction.
            const checkpointRequired =
              unwritten && value.revision - unwritten.durableRevision > UNWRITTEN_REVISION_LIMIT;
            // Whether work runs is read from `session_state` (lifecycle activity, the
            // compaction's quiet check, workspace guards). A save that starts or ends a
            // turn or a shell is written now, so SQLite never calls running work idle.
            const lifecycleMoved =
              previous.status !== value.status ||
              previousIndex!.root.shell > 0 !== indexBlocks(value.session.blocks).root.shell > 0;
            if (!lifecycleMoved) {
              const buffer = () => {
                this.db.assertWriteAdmission();
                this.snapshotPending(id);
                const pending = this.pending.get(id);
                const entry = pending ?? {
                  durableRevision: previous.revision,
                  value,
                  events: [],
                  changed: new Map<string, Block>(),
                  structural: false,
                };
                entry.structural ||= structural;
                if (changes)
                  for (const [id, block] of changes) if (block) entry.changed.set(id, block);
                entry.value = value;
                if (!options.volatile) entry.events.push(row);
                this.pending.set(id, entry);
                this.updateStateMetadata(value);
                if (!options.journal && !options.volatile) this.arm(id, entry);
                this.bumpChangeVersion();
              };
              if (checkpointRequired && !this.transactionActive)
                return this.transaction(save, durability);
              if (this.transactionActive) {
                if (checkpointRequired) await this.flushPending(id);
                buffer();
                this.touchSavedSession(value);
                if (options.journal) await this.flushPending(id);
                await this.savedSummary(value);
              } else {
                const external = this.summaryRows.has(value.projectId)
                  ? await this.dataVersion()
                  : undefined;
                await assertHostAuthority(this.db, id, authorityGeneration);
                this.summaryOf(value);
                buffer();
                this.expectSummaryPatch(value);
                this.settleSummaryPatch(value);
                this.touchSavedSession(value, true);
                if (external !== undefined) this.patchSavedSummary(value, external);
                else this.dropSummaryRows(value.projectId);
              }
              return value;
            }
          }
          // Pending soft state goes out in the same write, so the stored snapshot
          // never goes backwards and event rows stay in revision order.
          if (!this.transactionActive) return this.transaction(save, durability);
          this.bumpChangeVersion();
          if (previous && previous.projectId !== input.projectId)
            this.touchProject(previous.projectId);
          this.touchSavedSession(value);
          const entry = this.take(id);
          const rows = [...(entry?.events ?? []), ...(options.volatile ? [] : [row])];
          // A steer, command or rename inside a running turn commits only what it changed. The
          // full snapshot grows with the conversation (32 MB measured) and froze the Host each
          // time; the settled turn writes it once.
          const journaled =
            previous?.status === "running" &&
            value.status === "running" &&
            previous.projectId === value.projectId;
          try {
            if (journaled) await this.writeJournal(value, rows);
            else await this.write(value, rows);
          } catch (error) {
            if (entry) this.restore(entry);
            throw error;
          }
          const remembered = this.remember(value, journaled ? indexedWeight(value) : undefined);
          this.updateStateMetadata(value);
          await this.savedSummary(value);
          return remembered;
        },
        false,
      );
    const saved = await this.db.storeScope(() =>
      buffered && !options.journal ? save() : this.transaction(save, durability),
    );
    this.mirrorUsageToLedger(saved);
    return saved;
  }
  /** Settled turns reach the usage ledger after the save; a running session is mirrored when it settles. */
  private mirrorUsageToLedger(value: HostSession): void {
    if (value.status === "running" || this.closePromise) return;
    // Outside the save's scope: the ledger write must never join or delay the chat transaction.
    this.db.outsideScope(() => void syncSessionUsageToLedger(this, value).catch(() => undefined));
  }
  /** Writes every session whose latest state is still only in memory. A session that
   * cannot be written never keeps the others from being written; every failure is reported. */
  async flushAll(): Promise<void> {
    return this.db.storeScope(async () => {
      const failures: unknown[] = [];
      const attempt = async (work: () => Promise<void>) => {
        try {
          await work();
        } catch (error) {
          failures.push(error);
        }
      };
      for (const id of [...this.pending.keys()]) await attempt(() => this.flushPending(id));
      for (const row of await this.db.prepare("SELECT session_id FROM session_journal").all())
        await attempt(async () => this.write(await this.session(String(row.session_id)), []));
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Several sessions failed to flush.");
    });
  }
  /** Makes the state that is only in memory durable, one short scope per session. Unlike
   * `flushAll` it leaves journals as they are: folding them rewrites whole conversations, which
   * held the database for 63 s on a 1.4 GB one. A reader must include the journal tables. */
  async flushUnsaved(): Promise<void> {
    const failures: unknown[] = [];
    // oxlint-disable-next-line unicorn/no-useless-spread -- snapshot: flushing awaits, and a write meanwhile may add or remove entries
    for (const id of [...this.pending.keys()])
      await this.db.storeScope(() => this.flushPending(id)).catch((error) => failures.push(error));
    // A checkpoint timer may have taken an entry just before: wait until its write is done.
    await this.db.storeScope(async () => {});
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Several sessions failed to flush.");
  }
  private async flushPending(id: string): Promise<void> {
    const entry = this.take(id);
    if (!entry) return;
    this.flushing.set(id, entry.value);
    try {
      await this.writeJournal(entry.value, entry.events, entry);
    } catch (error) {
      if (error instanceof HostAuthorityFenceError) entry.authorityBlocked = true;
      entry.failures = (entry.failures ?? 0) + 1;
      entry.unwritable = isStorageConstraintFailure(error);
      this.restore(entry);
      throw error;
    } finally {
      this.flushing.delete(id);
    }
    this.remember(entry.value, indexedWeight(entry.value));
  }
  private take(id: string): PendingWrite | undefined {
    this.snapshotPending(id);
    const entry = this.pending.get(id);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    this.pending.delete(id);
    if (this.inTransaction) this.flushedInTransaction.push(entry);
    return entry;
  }
  /** Puts back state whose write failed or was rolled back. */
  private restore(entry: PendingWrite): void {
    const id = entry.value.session.id;
    this.snapshotPending(id);
    const newer = this.pending.get(id);
    if (newer === entry) return;
    if (newer) {
      newer.durableRevision = Math.min(newer.durableRevision, entry.durableRevision);
      newer.events = [...entry.events, ...newer.events];
      newer.changed = new Map([...entry.changed, ...newer.changed]);
      newer.structural ||= entry.structural;
      return;
    }
    this.pending.set(id, entry);
    this.arm(id, entry);
  }
  private arm(id: string, entry: PendingWrite): void {
    const blocked = entry.authorityBlocked || entry.unwritable;
    if (entry.timer || blocked || this.closePromise || this.db.restartRequired) return;
    // Failed checkpoints are retried with growing delays; a refused constraint never is.
    const delay = persistenceRetryDelay(entry.failures ?? 0, CHECKPOINT_MS);
    entry.timer = this.db.outsideScope(() =>
      setTimeout(async () => {
        entry.timer = undefined;
        try {
          await this.db.storeScope(() => this.flushPending(id));
        } catch (error) {
          // Stays pending; a timer must never take the host down.
          const reason = error instanceof Error ? error.message : "unknown error";
          reportPersistenceFailure(
            `Session ${id} checkpoint failed${entry.unwritable ? "; not retrying" : ""}: ${reason}`,
          );
        }
      }, delay),
    );
    entry.timer.unref?.();
  }
  private async write(
    value: HostSession,
    rows: { revision: number; event: unknown }[],
  ): Promise<void> {
    // session_state mirrors this row through session_state_update, so the save
    // writes `sessions` alone and the summary is serialized once.
    const summaryJson = JSON.stringify(this.summaryOf(value));
    const run = async () => {
      await this.db
        .prepare(
          `INSERT INTO sessions (id, project_id, snapshot, summary, revision, updated_at, status, provider_session_id, harness, session_cwd, shell_running) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id, snapshot=excluded.snapshot, summary=excluded.summary, revision=excluded.revision, updated_at=excluded.updated_at, status=excluded.status, provider_session_id=excluded.provider_session_id, harness=excluded.harness, session_cwd=excluded.session_cwd, shell_running=excluded.shell_running`,
        )
        .run(
          value.session.id,
          value.projectId,
          JSON.stringify(
            value.blockRevisions
              ? { ...value, blockRevisions: materializeBlockRevisions(value.blockRevisions) }
              : value,
          ),
          summaryJson,
          value.revision,
          value.updatedAt,
          value.status,
          value.session.providerSessionId || null,
          value.session.harness ?? null,
          value.session.cwd ?? null,
          indexBlocks(value.session.blocks).root.shell > 0 ? 1 : 0,
        );
      const insert = this.db.prepare("INSERT INTO events VALUES (?, ?, ?)");
      const eventRows = rows.map((row) => [
        value.session.id,
        row.revision,
        JSON.stringify(row.event),
      ]);
      await insert.runMany(eventRows);
      await this.db
        .prepare("DELETE FROM events WHERE session_id=? AND revision<?")
        .run(value.session.id, value.revision - 2000);
      await this.capEvents(value.session.id, eventRows);
      await this.db.prepare("DELETE FROM session_journal WHERE session_id=?").run(value.session.id);
      await this.db
        .prepare("DELETE FROM session_journal_blocks WHERE session_id=?")
        .run(value.session.id);
    };
    const guarded = () => this.sessionWrite(value.session.id, value.authorityGeneration, run);
    if (this.inTransaction) await guarded();
    else await this.transaction(guarded);
    this.snapshotWrites++;
  }
  /** Streaming, process-crash-safe provider-event checkpoints and every save inside a
   * running turn serialize changed blocks only. Turn starts and settled turns still commit
   * full compatible snapshots; journal publication remains in the same transaction. */
  private async writeJournal(
    value: HostSession,
    rows: { revision: number; event: unknown }[],
    changes?: PendingWrite,
  ): Promise<void> {
    const id = value.session.id;
    const journal = await this.db
      .prepare("SELECT revision FROM session_journal WHERE session_id=?")
      .get(id);
    const previous =
      journal ?? (await this.db.prepare("SELECT revision FROM session_state WHERE id=?").get(id));
    const revision = Number(previous?.revision ?? -1);
    const run = async () => {
      const { operations, eventRows } = checkpointWrites(
        value,
        rows,
        revision,
        !!journal,
        changes,
        () => JSON.stringify(this.summaryOf(value)),
        () => indexBlocks(value.session.blocks).root.shell > 0,
      );
      await this.db.storeScope(() => this.db.batchWrites(operations));
      await this.capEvents(id, eventRows);
    };
    const guarded = () => this.sessionWrite(value.session.id, value.authorityGeneration, run);
    if (this.inTransaction) await guarded();
    else await this.transaction(guarded, "checkpoint");
  }
  async pinState(
    id: string,
    projectId: string,
    authorityGeneration?: number,
  ): Promise<{ state: "current"; version: number; pinned: boolean }> {
    await this.assertAuthority(id, authorityGeneration);
    const current = await this.session(id);
    if (current.projectId !== projectId) throw new Error("Session does not belong to this project");
    if (!Number.isSafeInteger(current.revision) || current.revision < 0)
      throw new Error("Invalid session revision");
    return { state: "current", version: current.revision, pinned: !!current.pinned };
  }
  async pinReceipt(
    id: string,
    projectId: string,
    operationId: string,
  ): Promise<{
    state: "applied" | "superseded" | "refused";
    version: number;
    pinned: boolean | null;
  } | null> {
    return this.db.scope(async () => {
      const row = await this.db
        .prepare(
          "SELECT result FROM session_pin_receipts WHERE operation_id=? AND session_id=? AND project_id=?",
        )
        .get(operationId, id, projectId);
      return row ? JSON.parse(String(row.result)) : null;
    });
  }
  async pinApply(
    id: string,
    projectId: string,
    operationId: string,
    desiredPinned: boolean,
    expectedVersion: number,
    authorityGeneration?: number,
  ): Promise<{
    state: "applied" | "superseded" | "refused";
    version: number;
    pinned: boolean | null;
  }> {
    const signature = (project: string) =>
      createHash("sha256")
        .update(
          JSON.stringify([
            id,
            project,
            desiredPinned,
            expectedVersion,
            authorityGeneration ?? null,
          ]),
        )
        .digest("hex");
    const hash = signature(projectId);
    return this.transaction(
      () =>
        this.sessionWrite(id, authorityGeneration, async () => {
          const prior = await this.db
            .prepare("SELECT request_hash,result FROM session_pin_receipts WHERE operation_id=?")
            .get(operationId);
          if (prior) {
            if (
              prior.request_hash !== hash &&
              !this.mergedProjects(projectId).some(
                (old) => signature(old.id) === prior.request_hash,
              )
            )
              throw new Error("Pin operation ID reused with different request");
            return JSON.parse(String(prior.result));
          }
          const current = await this.find(id);
          if (current && current.projectId !== projectId)
            throw new Error("Session does not belong to this project");
          let result: {
            state: "applied" | "superseded" | "refused";
            version: number;
            pinned: boolean | null;
          };
          if (!current) result = { state: "refused", version: 0, pinned: null };
          else if (
            !Number.isSafeInteger(current.revision) ||
            current.revision < 0 ||
            current.revision >= Number.MAX_SAFE_INTEGER
          )
            result = { state: "refused", version: 0, pinned: null };
          else if (current.revision !== expectedVersion)
            result = { state: "superseded", version: current.revision, pinned: !!current.pinned };
          else {
            const next = await this.save(
              { ...current, revision: current.revision + 1, pinned: desiredPinned },
              { type: "session.metadata", patch: { pinned: desiredPinned } },
            );
            result = { state: "applied", version: next.revision, pinned: !!next.pinned };
          }
          await this.db
            .prepare(
              "INSERT INTO session_pin_receipts(operation_id,session_id,project_id,request_hash,result) VALUES(?,?,?,?,?)",
            )
            .run(operationId, id, projectId, hash, JSON.stringify(result));
          return result;
        }),
      "critical",
    );
  }
  /**
   * Host-internal: a worktree was removed. The conversation keeps its transcript but no longer
   * points into the folder or at its provider thread (`worktreeRemoved`), and its queue stays
   * paused. A session that already is detached is left alone.
   */
  async detachWorktreeSession(id: string, projectCwd: string, path: string): Promise<void> {
    await this.db.storeScope(() =>
      this.withAuthorityGeneration(id, undefined, async () => {
        const current = await this.session(id);
        const value = current.session;
        if (value.worktreeRemoved) return;
        await this.save(
          {
            ...current,
            revision: current.revision + 1,
            session: {
              ...value,
              // A session bound to a worktree runs in it; the caller matched it to `path`
              // by canonical identity, which a differently spelled `cwd` may not equal textually.
              cwd: value.worktreeCwd || isEqualOrInside(value.cwd, path) ? projectCwd : value.cwd,
              worktreeCwd: value.worktreeCwd || value.cwd,
              worktreeRemoved: true,
              branch: undefined,
              providerSessionId: undefined,
              context: undefined,
              pendingSwitch: undefined,
              pendingQuestion: undefined,
              busy: false,
              queueStatus: "paused",
            },
          },
          { type: "session.metadata", patch: {} },
        );
      }),
    );
  }
  /** Host-internal: moves a session that has no turns yet into its own scratch folder. */
  async setScratchCwd(id: string, cwd: string): Promise<void> {
    await this.db.storeScope(() =>
      this.withAuthorityGeneration(id, undefined, async () => {
        const current = await this.session(id);
        if (current.session.blocks.length)
          throw new Error("Only a session without turns can move to a scratch folder.");
        await this.save(
          { ...current, revision: current.revision + 1, session: { ...current.session, cwd } },
          { type: "session.metadata", patch: {} },
        );
      }),
    );
  }

  async updateSession(
    id: string,
    patch: SessionMetadataPatch,
    authorityGeneration?: number,
  ): Promise<HostSessionSummary> {
    return this.db.storeScope(async () => {
      return await this.withAuthorityGeneration(id, authorityGeneration, async () => {
        const current = await this.session(id);
        const next = await this.save(sessionMetadataUpdate(current, patch), {
          type: "session.metadata",
          patch,
        });
        return summary(next);
      });
    });
  }
  /** Internal Host attribution only. Client-editable metadata never calls this. */
  async markAssistantManagedSession(id: string, jobId: string): Promise<HostSessionSummary> {
    return this.transaction(async () => {
      const row = await this.db
        .prepare("SELECT value FROM assistant_jobs WHERE id=? AND deleted_at IS NULL")
        .get(jobId);
      const job = row ? (JSON.parse(row.value) as AssistantJob) : undefined;
      const current = await this.session(id);
      if (!job || !(await assistantJobSessionBelongs(this, job, id, current.projectId)))
        throw new Error(
          "Session does not belong to the selected assistant job's canonical epic/task scope.",
        );
      const existing = current.session.managedBy ?? current.managedBy;
      if (existing && (!("jobId" in existing) || existing.jobId !== jobId))
        throw new Error("Session already belongs to another assistant scope.");
      const detached = job.kind !== "quick" && job.detachedSessionIds?.includes(id) === true;
      const managedBy = detached
        ? {
            ...(existing ?? { assistant: true as const, jobId, managedAt: Date.now() }),
            detachedAt: existing?.detachedAt ?? Date.now(),
          }
        : (existing ?? { assistant: true as const, jobId, managedAt: Date.now() });
      if (
        current.session.managedBy &&
        current.managedBy &&
        (!detached || (current.session.managedBy.detachedAt && current.managedBy.detachedAt))
      )
        return summary(current);
      const saved = await this.save(
        {
          ...current,
          managedBy,
          session: { ...current.session, managedBy },
          revision: current.revision + 1,
          updatedAt: Math.max(Date.now(), current.updatedAt + 1),
        },
        { type: "session.managed", managedBy },
      );
      return summary(saved);
    }, "critical");
  }
  /** Internal enrollment attribution. A display stamp never substitutes for its live grant. */
  async markAssistantManualSession(id: string, supervisionId: string): Promise<HostSessionSummary> {
    return this.transaction(async () => {
      const row = await this.db
        .prepare("SELECT value FROM assistant_manual_supervision WHERE session_id=? AND id=?")
        .get(id, supervisionId);
      const grant = row
        ? (JSON.parse(row.value) as {
            active: boolean;
            sessionId: string;
            source: {
              projectId: string;
              executionCwd: string;
              authorityGeneration?: number;
              harness: string;
              model: string;
              modelSettings: Record<string, string>;
              runtimeMode: string;
              providerAccountId?: string;
            };
          })
        : undefined;
      const current = await this.session(id),
        session = current.session;
      if (
        !grant?.active ||
        grant.sessionId !== id ||
        grant.source.projectId !== current.projectId ||
        grant.source.executionCwd !== (session.worktreeCwd ?? session.cwd) ||
        grant.source.authorityGeneration !== current.authorityGeneration ||
        grant.source.harness !== session.harness ||
        grant.source.model !== session.model ||
        grant.source.runtimeMode !== session.runtimeMode ||
        grant.source.providerAccountId !== session.providerAccountId ||
        Object.keys(grant.source.modelSettings).length !==
          Object.keys(session.modelSettings).length ||
        Object.entries(grant.source.modelSettings).some(
          ([key, value]) => session.modelSettings[key] !== value,
        )
      )
        throw new Error(
          "The manual supervision grant does not match this exact Host session source.",
        );
      const existing = session.managedBy ?? current.managedBy;
      if (existing && "jobId" in existing)
        throw new Error("A job-owned session cannot receive a manual supervision stamp.");
      if (existing?.supervisionId === supervisionId && session.managedBy && current.managedBy)
        return summary(current);
      const managedBy = { assistant: true as const, supervisionId, managedAt: Date.now() };
      return summary(
        await this.save(
          {
            ...current,
            managedBy,
            session: { ...session, managedBy },
            revision: current.revision + 1,
            updatedAt: Math.max(Date.now(), current.updatedAt + 1),
          },
          { type: "session.manualSupervision", managedBy },
        ),
      );
    }, "critical");
  }
  /** The committed fence generation when Host owns the session (to repair a stale caller value). */
  async currentAuthorityGeneration(id: string): Promise<number | undefined> {
    return this.db.storeScope(async () => {
      const head = await this.db
        .prepare("SELECT generation,phase FROM host_authority_heads WHERE session_id=?")
        .get(id);
      return head?.phase === "host-active" ? Number(head.generation) : undefined;
    });
  }
  /** `staleRunning`: the caller verified no Host run exists, so a stored "running" is stale. */
  async deleteSession(
    id: string,
    authorityGeneration?: number,
    options: { staleRunning?: boolean } = {},
  ): Promise<void> {
    return this.db.storeScope(async () => {
      const purge = async (projectId: string) => {
        // Retained provider snapshots and desktop adoption may arrive after this
        // commit or a restart. Keep deletion authority independently of the row.
        await this.db
          .prepare("INSERT OR IGNORE INTO deleted_sessions (id, deleted_at) VALUES (?, ?)")
          .run(id, Date.now());
        this.take(id);
        await this.db.prepare("DELETE FROM events WHERE session_id=?").run(id);
        await this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
        this.cache.delete(id);
        this.transactionEffects.commit.push(() => {
          this.stateMetadata.delete(id);
          this.versions.retire(id);
        });
        this.bumpChangeVersion();
        this.touchProject(projectId);
      };
      const head = await this.db
        .prepare("SELECT phase FROM host_authority_heads WHERE session_id=?")
        .get(id);
      // A native-owned head cannot be fenced; deleting only drops the Host's copy.
      if (head?.phase === "native-aborted" || head?.phase === "native-fenced") {
        const row = await this.db
          .prepare("SELECT project_id FROM session_state WHERE id=?")
          .get(id);
        if (!row) throw new Error("Session not found on this machine");
        await this.transaction(() => purge(String(row.project_id)));
        return;
      }
      await this.withAuthorityGeneration(id, authorityGeneration, async () => {
        const current = await this.session(id);
        if (current.status === "running" && !options.staleRunning)
          throw new Error("Stop this session before deleting it");
        await purge(current.projectId);
      });
    });
  }
  /**
   * Admission lookup before a command runs: an expired id with no receipt is refused. `request`
   * is what was signed, so a command from before a project merge still finds its receipt.
   */
  async receipt(
    id: string,
    signature: string,
    request?: unknown,
  ): Promise<CommandReceipt | undefined> {
    const read = (signed: string) => readCommandReceipt(this.db, id, signed, { admit: true });
    return this.db.storeScope(async () => {
      try {
        return await read(signature);
      } catch (error) {
        for (const former of this.formerRequests(request)) {
          const signed = createHash("sha256").update(JSON.stringify(former)).digest("hex");
          const receipt = await read(signed).catch(() => undefined);
          if (receipt) return receipt;
        }
        throw error;
      }
    });
  }
  async receiptStatus(
    id: string,
    options: { admit?: boolean } = {},
  ): Promise<CommandReceipt | undefined> {
    return this.db.storeScope(() => readCommandReceipt(this.db, id, undefined, options));
  }
  async recordReceipt(signature: string, receipt: CommandReceipt): Promise<void> {
    return this.db.storeScope(() =>
      this.transaction(async () => {
        this.db.assertCriticalScope();
        await this.db
          .prepare("INSERT INTO receipts (id, signature, receipt, created_at) VALUES (?, ?, ?, ?)")
          .run(receipt.commandId, signature, JSON.stringify(receipt), Date.now());
        if (++this.receiptWrites % RECEIPT_PRUNE_EVERY === 0) await this.pruneReceipts();
      }, "critical"),
    );
  }

  /** Clients retry a command for seconds to minutes, never days. */
  /** Event payload written per session since its byte cap was last applied. */
  private eventBytes = new Map<string, number>();
  /** Drops a session's oldest events until the rest fit the byte cap (always keeping the
   * newest). Only a contiguous newest suffix stays, which is what `events()` replays; a
   * client behind it gets the snapshot. Measured once a session writes `EVENT_PRUNE_AFTER_BYTES`
   * in this run so tiny recovery or metadata writes never scan cold event payload pages;
   * hourly maintenance (`capEventsGlobally`) still enforces the global cap across restarts. */
  private async capEvents(id: string, written: (string | number | null)[][]): Promise<void> {
    const added = written.reduce((sum, row) => sum + String(row[2]).length, 0);
    const since = (this.eventBytes.get(id) ?? 0) + added;
    this.eventBytes.delete(id);
    if (since < EVENT_PRUNE_AFTER_BYTES) {
      this.eventBytes.set(id, since);
      while (this.eventBytes.size > 1024)
        this.eventBytes.delete(this.eventBytes.keys().next().value!);
      return;
    }
    this.eventBytes.set(id, 0);
    while (this.eventBytes.size > 1024)
      this.eventBytes.delete(this.eventBytes.keys().next().value!);
    await trimSessionEvents(this.db, id, EVENT_BYTES_PER_SESSION);
  }
  private maintenance?: { stop(): void };
  private eventCompaction?: { stop(): void };
  /** Serving Host only: hourly bounded retention (host/storage/host-db-maintenance.ts) and the
   * one-time background event log compaction (host/storage/event-compaction-task.ts). */
  startMaintenance(): void {
    this.maintenance ??= scheduleHostDbMaintenance(this);
    this.eventCompaction ??= scheduleEventCompaction(this);
  }
  async pruneReceipts(now = Date.now()): Promise<void> {
    return this.db.storeScope(async () => {
      if (!(await hasReceiptsToPrune(this.db, now - RECEIPT_RETENTION_MS, now))) return;
      await this.transaction(async () => {
        await compactCommandReceipts(this.db, now - RECEIPT_RETENTION_MS);
        await deleteExpiredReceiptFences(this.db, now);
      }, "critical");
    });
  }
  async events(
    id: string,
    after: number,
  ): Promise<{ snapshot?: HostSession; events?: unknown[]; revision: number }> {
    return this.db.storeScope(async () => {
      const snapshot = await this.session(id);
      const rows: { revision: number; event: unknown }[] = (
        await this.db
          .prepare(
            "SELECT revision, payload FROM events WHERE session_id=? AND revision>? ORDER BY revision",
          )
          .all(id, after)
      ).map((row) => ({ revision: Number(row.revision), event: JSON.parse(String(row.payload)) }));
      // Event rows of unwritten soft saves are newer than every stored row.
      for (const row of this.pending.get(id)?.events ?? [])
        if (row.revision > after) rows.push(row);
      // Live tool output moves the revision without an event row, so replay is offered
      // only when the rows cover every revision up to the current one.
      if (
        after > snapshot.revision ||
        (after < snapshot.revision &&
          (rows.length !== snapshot.revision - after ||
            rows.some((row, index) => row.revision !== after + 1 + index)))
      ) {
        return { snapshot, revision: snapshot.revision };
      }
      return { events: rows, revision: snapshot.revision };
    });
  }
  async issueDevice(
    name: string,
    kind?: "phone" | "desktop",
    localDesktop = false,
    proofKey?: DeviceProofBinding,
    /**
     * Ties this credential to an earlier one of the same client, which
     * `completeDeviceReplacement` retires once the client uses this one after saving it. Nothing
     * is retired here, so a client that never receives or never saves this one keeps the earlier.
     *
     * `jkt` is proof: the caller verified a signature by the earlier credential's key. `installId`
     * is only an identifier, used when the keys are gone (Android deletes them with the app). It
     * is accepted without key proof because of what it takes and what it can do. The redemption
     * itself needs the one-time pairing code the owner just approved, which already grants a full
     * credential; the install ID adds nothing to that. It can only retire phone credentials that
     * were issued with the same ID, never a desktop or the Host's own credential, and only after
     * the new credential is in use. The ID is a hash of the Host's environment ID with a value
     * Android scopes to the app's signing key, the device and the user, so another app, another
     * device or another Host cannot derive it. The worst case, a pairing-code holder who also
     * learned another phone's ID, makes that phone pair again; the owner sees and can revoke the
     * credential that did it.
     */
    replacement?: DeviceReplacement,
    options?: { readAllFiles?: boolean },
  ): Promise<{ id: string; token: string }> {
    return this.db.storeScope(async () => {
      const id = randomUUID();
      const token = randomBytes(32).toString("base64url");
      const installId = (kind === "phone" && proofKey && replacement?.installId) || null;
      const readAllFiles = localDesktop
        ? 0
        : options?.readAllFiles !== undefined
          ? options.readAllFiles
            ? 1
            : 0
          : kind === "desktop"
            ? 1
            : 0;
      // The earlier credential found by key proof, else the newest one of the same installation.
      const earlier =
        (proofKey && replacement?.jkt && replacement.jkt !== proofKey.jkt
          ? await this.db
              .prepare(
                "SELECT proof_jkt, replaces_jkt FROM devices WHERE proof_jkt=? AND kind IS ? AND management<>2 LIMIT 1",
              )
              .get(replacement.jkt, kind ?? null)
          : undefined) ??
        (installId
          ? await this.db
              .prepare(
                "SELECT proof_jkt, replaces_jkt FROM devices WHERE install_id=? AND kind='phone' AND management<>2 AND proof_jkt IS NOT NULL AND proof_jkt<>? ORDER BY paired_at DESC LIMIT 1",
              )
              .get(installId, proofKey!.jkt)
          : undefined);
      // An earlier credential that is itself an unconfirmed replacement passes its target on, so
      // completing this one retires the whole chain.
      const replacesJkt = earlier ? (earlier.replaces_jkt ?? earlier.proof_jkt) : null;
      await this.db
        .prepare(
          "INSERT INTO devices (id, name, hash, kind, paired_at, management, proof_jkt, proof_x, replaces_jkt, install_id, read_all_files) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          id,
          name,
          this.hash(token),
          kind ?? null,
          Date.now(),
          localDesktop ? 2 : 0,
          proofKey?.jkt ?? null,
          proofKey?.x ?? null,
          typeof replacesJkt === "string" ? replacesJkt : null,
          installId,
          readAllFiles,
        );
      return { id, token };
    });
  }
  async revokeDevice(id: string): Promise<boolean> {
    return this.transaction(async () => {
      this.clearAuthCache();
      const revoked =
        Number((await this.db.prepare("DELETE FROM devices WHERE id=?").run(id)).changes) > 0;
      await this.dropOrphanedReplacements();
      return revoked;
    });
  }
  /**
   * An unconfirmed replacement is not listed (`pairedDevices`): the credential it replaces stands
   * for that client. Revoking that credential therefore revokes its unconfirmed replacements too,
   * or they would stay valid where the owner cannot see them.
   */
  private async dropOrphanedReplacements(): Promise<void> {
    await this.db
      .prepare(
        "DELETE FROM devices WHERE replaces_jkt IS NOT NULL AND replaces_jkt NOT IN (SELECT proof_jkt FROM devices WHERE proof_jkt IS NOT NULL)",
      )
      .run();
  }
  /**
   * Finishes a re-pairing once the new credential is in use: the caller has just verified a
   * device proof for `token` that the client signed after saving the credential. Retires the same
   * client's earlier credential (the one bound to the key recorded at issuance), its replacements
   * that never came into use and every other phone credential of the same installation, in one
   * transaction. Only rows of the same kind match, and never the Host's own desktop credential.
   * Until this runs the earlier credential keeps working, so a failed pairing or a failed save
   * leaves the client connected.
   */
  async completeDeviceReplacement(token: string): Promise<boolean> {
    return this.transaction(async () => {
      const row = await this.db
        .prepare(
          "SELECT id, kind, replaces_jkt, install_id, earlier_hashes FROM devices WHERE hash=?",
        )
        .get(this.hash(token));
      if (typeof row?.replaces_jkt !== "string") return false;
      this.clearAuthCache();
      const retired =
        "(proof_jkt=? OR replaces_jkt=? OR (kind='phone' AND install_id=?)) AND kind IS ? AND id<>? AND management<>2";
      const values = [
        row.replaces_jkt,
        row.replaces_jkt,
        typeof row.install_id === "string" ? row.install_id : null,
        row.kind ?? null,
        String(row.id),
      ];
      // Work kept for the earlier credentials stays with this client (`deviceCredentials`).
      const rows = await this.db
        .prepare(`SELECT hash, earlier_hashes FROM devices WHERE ${retired}`)
        .all(...values);
      const earlier = [
        row.earlier_hashes,
        ...rows.flatMap((entry) => [entry.hash, entry.earlier_hashes]),
      ];
      await this.db.prepare(`DELETE FROM devices WHERE ${retired}`).run(...values);
      await this.db
        .prepare("UPDATE devices SET replaces_jkt=NULL, earlier_hashes=? WHERE id=?")
        .run(earlier.filter(Boolean).join(" ") || null, String(row.id));
      return true;
    });
  }
  /**
   * Every valid credential, for Host services that keep work per credential. Never send these
   * to a client. `earlier` holds the ones it has replaced (`completeDeviceReplacement`).
   */
  async deviceCredentials(): Promise<{ hash: string; localDesktop: boolean; earlier: string[] }[]> {
    const rows = await this.db.readScope(() =>
      this.db.prepare("SELECT hash, management, earlier_hashes FROM devices").all(),
    );
    return rows.map((row) => ({
      hash: String(row.hash),
      localDesktop: Number(row.management) === 2,
      earlier: typeof row.earlier_hashes === "string" ? row.earlier_hashes.split(" ") : [],
    }));
  }
  /**
   * Owner-facing metadata only: device token hashes must never leave the store. A replacement
   * its client has not confirmed (`replaces_jkt` still set) is left out, so a phone that pairs
   * again is listed once: by its earlier credential until the new one takes over. The caller's
   * own row is always listed.
   */
  async pairedDevices(currentToken: string): Promise<{
    devices: { id: string; name: string; isCurrent: boolean }[];
    devicesTruncated: boolean;
  }> {
    return this.db.readScope(async () => {
      const hash = this.hash(currentToken);
      if (!(await this.db.prepare("SELECT id FROM devices WHERE hash=?").get(hash)))
        throw new Error("Device authorization was revoked");
      const rows = await this.db
        .prepare(
          "SELECT id, name, hash=? AS is_current FROM devices WHERE replaces_jkt IS NULL OR hash=? ORDER BY is_current DESC, id LIMIT 257",
        )
        .all(hash, hash);
      return {
        devices: rows.slice(0, 256).map((row) => ({
          id: String(row.id),
          name:
            replaceControlCharacters(String(row.name), " ").trim().slice(0, 160) || String(row.id),
          isCurrent: Number(row.is_current) === 1,
        })),
        devicesTruncated: rows.length > 256,
      };
    });
  }
  /** Additive credential inventory; pairedDevices keeps its released mobile shape. */
  async pairedDeviceDetails(currentToken: string): Promise<{
    devices: {
      id: string;
      name: string;
      isCurrent: boolean;
      kind?: "phone" | "desktop";
      pairedAt?: number;
      lastSeenAt?: number;
      canManageDevices: boolean;
      canReadAllFiles: boolean;
      isLocalDesktop: boolean;
    }[];
    devicesTruncated: boolean;
  }> {
    if (this.deviceSeenFlush && !this.db.ownsScope && this.db.activeScopeCount <= 1)
      await this.deviceSeenFlush.catch(() => undefined);
    return this.db.readScope(async () => {
      const paired = await this.pairedDevices(currentToken);
      const rows = await this.db
        .prepare(
          "SELECT id, kind, paired_at, last_seen_at, management, read_all_files FROM devices ORDER BY (hash=?) DESC, id LIMIT 256",
        )
        .all(this.hash(currentToken));
      const metadata = new Map(rows.map((row) => [String(row.id), row]));
      return {
        ...paired,
        devices: paired.devices.map((device) => {
          const row = metadata.get(device.id);
          return {
            ...device,
            canManageDevices: Number(row?.management) > 0,
            canReadAllFiles: deviceReadAllFiles(row ?? {}),
            isLocalDesktop: Number(row?.management) === 2,
            ...(row?.kind === "phone" || row?.kind === "desktop" ? { kind: row.kind } : {}),
            ...(typeof row?.paired_at === "number" &&
            Number.isSafeInteger(row.paired_at) &&
            row.paired_at >= 0
              ? { pairedAt: row.paired_at }
              : {}),
            ...(typeof row?.last_seen_at === "number" &&
            Number.isSafeInteger(row.last_seen_at) &&
            row.last_seen_at >= 0
              ? { lastSeenAt: row.last_seen_at }
              : {}),
          };
        }),
      };
    });
  }
  async setDeviceManagement(id: string, currentToken: string, enabled: boolean): Promise<boolean> {
    return this.changeOtherDevice(id, currentToken, enabled ? 1 : 0);
  }
  async setDeviceFileAccess(id: string, currentToken: string, enabled: boolean): Promise<boolean> {
    return this.db.storeScope(async () => {
      const hash = this.hash(currentToken);
      const caller = await this.db
        .prepare("SELECT id, management FROM devices WHERE hash=?")
        .get(hash);
      if (!caller) throw new Error("Device authorization was revoked");
      if (caller.id === id) throw new Error("Use the revoke-self action for this device");
      if (!Number(caller.management)) throw new Error("Device management permission required");
      const result = await this.db
        .prepare(
          "UPDATE devices SET read_all_files=? WHERE id=? AND hash<>? AND management<>2 AND EXISTS (SELECT 1 FROM devices WHERE hash=? AND management>0)",
        )
        .run(enabled ? 1 : 0, id, hash, hash);
      return Number(result.changes) > 0;
    });
  }
  async applyDeviceRecovery(
    request: { requestId: string; deviceId: string; management: boolean | null },
    currentToken: string,
  ): Promise<void> {
    await this.transaction(async () => {
      const caller = await this.db
        .prepare("SELECT management FROM devices WHERE hash=?")
        .get(this.hash(currentToken));
      if (Number(caller?.management) !== 2) throw new Error("Local desktop permission required");
      const receipt = await this.db
        .prepare("INSERT OR IGNORE INTO device_recovery_receipts (id) VALUES (?)")
        .run(request.requestId);
      if (!receipt.changes) return;
      await this.changeOtherDevice(
        request.deviceId,
        currentToken,
        request.management === null ? undefined : Number(request.management),
      );
    }, "critical");
  }
  /** The current device has a separate explicit revoke-self flow. */
  async revokeOtherDevice(id: string, currentToken: string): Promise<boolean> {
    return this.changeOtherDevice(id, currentToken);
  }
  private async changeOtherDevice(
    id: string,
    currentToken: string,
    management?: number,
  ): Promise<boolean> {
    return this.db.storeScope(async () => {
      const hash = this.hash(currentToken);
      const caller = await this.db
        .prepare("SELECT id, management FROM devices WHERE hash=?")
        .get(hash);
      if (!caller) throw new Error("Device authorization was revoked");
      if (caller.id === id) throw new Error("Use the revoke-self action for this device");
      if (!Number(caller.management)) throw new Error("Device management permission required");
      const target = "WHERE id=? AND hash<>? AND management<>2";
      if (management === undefined) {
        return this.transaction(async () => {
          this.clearAuthCache();
          const result = await this.db
            .prepare(
              `DELETE FROM devices ${target} AND EXISTS (SELECT 1 FROM devices WHERE hash=? AND management>0)`,
            )
            .run(id, hash, hash);
          await this.dropOrphanedReplacements();
          return Number(result.changes) > 0;
        });
      }
      const result = await this.db
        .prepare(
          `UPDATE devices SET management=? ${target} AND EXISTS (SELECT 1 FROM devices WHERE hash=? AND management>0)`,
        )
        .run(management, id, hash, hash);
      return Number(result.changes) > 0;
    });
  }
  /** Lets a desktop revoke only the credential it is using. */
  async revokeToken(token: string): Promise<boolean> {
    return this.transaction(async () => {
      this.clearAuthCache();
      const revoked =
        Number(
          (await this.db.prepare("DELETE FROM devices WHERE hash=?").run(this.hash(token))).changes,
        ) > 0;
      await this.dropOrphanedReplacements();
      return revoked;
    });
  }
  authenticateIncomingDevice(token: string): Promise<boolean> {
    return this.authenticated(token);
  }

  private async noteDeviceSeen(hash: string): Promise<void> {
    const now = Date.now();
    const previous = this.deviceLastSeen.get(hash);
    if (previous !== undefined && now - previous < 60_000) return;
    this.deviceLastSeen.set(hash, now);
    while (this.deviceLastSeen.size > 256)
      this.deviceLastSeen.delete(this.deviceLastSeen.keys().next().value!);
    this.pendingDeviceSeen.set(hash, now);
    while (this.pendingDeviceSeen.size > 256)
      this.pendingDeviceSeen.delete(this.pendingDeviceSeen.keys().next().value!);
    if (this.deviceSeenFlush) return this.deviceSeenFlush;
    // Publish the shared promise before the first drain, even when closing or when
    // storeScope rejects synchronously. Same-tick observations join the first batch.
    const flush = Promise.resolve().then(async () => {
      try {
        while (this.pendingDeviceSeen.size > 0 && !this.closePromise) {
          const batch = [...this.pendingDeviceSeen.entries()];
          this.pendingDeviceSeen.clear();
          await this.db.storeScope(() =>
            withShortBusyTimeout(this.db, async () => {
              const stmt = this.db.prepare("UPDATE devices SET last_seen_at=? WHERE hash=?");
              if (batch.length === 1) {
                const [entryHash, seenAt] = batch[0];
                await stmt.run(seenAt, entryHash);
              } else {
                await stmt.runMany(batch.map(([entryHash, seenAt]) => [seenAt, entryHash]));
              }
            }),
          );
        }
      } catch {
        // Activity metadata is best effort; valid credentials still authenticate.
      } finally {
        this.deviceSeenFlush = undefined;
      }
    });
    this.deviceSeenFlush = flush;
    return flush;
  }

  /** Positive credentials are cached for 1.5s. Reads use committed device rows unless
   * the caller owns the writer, which must see its own transaction's changes. */
  async authenticated(token: string): Promise<boolean> {
    const inTransaction = this.transactionActive;
    if (!inTransaction && (this.authCache.get(token) ?? 0) > Date.now()) return true;
    const hash = this.hash(token);
    const lookup = () => this.db.prepare("SELECT id FROM devices WHERE hash=?").get(hash);
    if (inTransaction) return !!(await lookup());
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = Date.now();
      if ((this.authCache.get(token) ?? 0) > now) return true;
      const generation = this.authGeneration;
      // A surrounding reader may still be using a snapshot taken before a revocation.
      const read = () => this.db.readScope(lookup);
      const known = !!(await (this.db.ownsScope ? read() : this.db.outsideScope(read)));
      if (this.authGeneration !== generation) continue;
      if (known && this.closePromise === undefined) {
        this.authCache.set(token, now + 1500);
        while (this.authCache.size > 256)
          this.authCache.delete(this.authCache.keys().next().value!);
        // Presence is best effort and runs outside the credential's read snapshot.
        this.db.outsideScope(() => {
          void this.noteDeviceSeen(hash).catch(() => undefined);
        });
      }
      return known;
    }
    return !!(await this.db.storeScope(lookup));
  }
  /**
   * What a paired device credential may do beyond authentication. Authority comes from the
   * credential, never from the socket address: every forwarder (local-network listener,
   * tunnel, SSH) reaches the Host from loopback. Unknown and revoked credentials have none.
   */
  async deviceAuthority(token: string): Promise<DeviceAuthority | undefined> {
    return this.deviceAuthorityByHash(this.hash(token));
  }
  /** Same as `deviceAuthority` for a principal id, which is the credential's SHA-256 hash. */
  async deviceAuthorityByHash(hash: string): Promise<DeviceAuthority | undefined> {
    // A read on every request: it must not take a writer admission.
    const row = await this.db.readScope(() =>
      this.db
        .prepare(
          "SELECT kind, management, read_all_files, proof_jkt, proof_x, replaces_jkt FROM devices WHERE hash=?",
        )
        .get(hash),
    );
    if (!row) return undefined;
    return {
      ...(row.kind === "phone" || row.kind === "desktop" ? { kind: row.kind } : {}),
      localDesktop: Number(row.management) === 2,
      readAllFiles: deviceReadAllFiles(row),
      ...(typeof row.proof_jkt === "string" && typeof row.proof_x === "string"
        ? { binding: { jkt: row.proof_jkt, x: row.proof_x } }
        : {}),
      ...(typeof row.replaces_jkt === "string" ? { replacementPending: true as const } : {}),
    };
  }
  /**
   * Binds an unbound credential to a client key, once. The same key again is a no-op; another
   * key never replaces the first, and a revoked credential is `unknown`.
   */
  async bindDeviceProofKey(
    token: string,
    key: DeviceProofBinding,
  ): Promise<"bound" | "same" | "different" | "unknown"> {
    return this.db.storeScope(async () => {
      const hash = this.hash(token);
      const row = await this.db.prepare("SELECT proof_jkt FROM devices WHERE hash=?").get(hash);
      if (!row) return "unknown";
      if (typeof row.proof_jkt === "string")
        return row.proof_jkt === key.jkt ? "same" : "different";
      const changed = await this.db
        .prepare("UPDATE devices SET proof_jkt=?, proof_x=? WHERE hash=? AND proof_jkt IS NULL")
        .run(key.jkt, key.x, hash);
      return Number(changed.changes) > 0 ? "bound" : "different";
    });
  }
  /** Moves only when another connection or process committed; read without a queue scope. */
  private dataVersion(): Promise<number> {
    return this.db.dataVersion();
  }
  private hash(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.maintenance?.stop();
    this.eventCompaction?.stop();
    this.changeListeners.clear();
    this.liveListeners.clear();
    this.authorityListeners.clear();
    this.authorizationListeners.clear();
    this.authCache.clear();
    this.deviceLastSeen.clear();
    this.pendingDeviceSeen.clear();
    void this.sessionReadProcesses.close().catch(() => undefined);
    const closing = this.db.close(() => this.flushAll());
    if (this.db.ownsScope) return closing;
    this.closePromise = closing.finally(() => {
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
      }
    });
    return this.closePromise;
  }
}
/** Canonical JSON preserves semantic key ordering across RPC implementations. */
function canonicalWorkspaceJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}
const METADATA_ACTIVITY_EVENTS = new Set([
  "session.metadata",
  "session.managed",
  "session.manualSupervision",
]);

function compareSummaryActivity(a: HostSessionSummary, b: HostSessionSummary): number {
  return (
    (b.lastActivityAt ?? b.updatedAt) - (a.lastActivityAt ?? a.updatedAt) ||
    b.updatedAt - a.updatedAt
  );
}

function representativeBlocks({ root, positions }: BlockIndex): Block[] {
  return [...new Set([root.user, root.executionPrompt, root.error, root.reply, root.notice])]
    .filter((block): block is Block => block !== undefined)
    .sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
}

function timedTurnEnd(blocks: readonly Block[], indexed?: BlockIndex): number {
  const user = indexed
    ? indexed.root.user
    : blocks.findLast((block) => block.role === "user" && !block.draft);
  const candidate =
    user && Number.isSafeInteger(user.startedAt) && user.startedAt! > 0
      ? user
      : indexed
        ? indexed.root.executionPrompt
        : blocks.findLast(
            (block) => block.role === "user" && !block.draft && !block.continuationOf,
          );
  if (!candidate || !Number.isSafeInteger(candidate.startedAt) || candidate.startedAt! <= 0)
    return 0;
  const duration =
    Number.isSafeInteger(candidate.durationMs) && candidate.durationMs! > 0
      ? candidate.durationMs!
      : 0;
  return candidate.startedAt! + duration;
}

/**
 * Computes the monotonic list-ordering timestamp for a save: frozen across pure streaming
 * flushes and metadata writes, advancing only on discrete state transitions (new turn/steer,
 * question/approval arrival or answer, turn completion, failure, interruption).
 */
function nextSessionLastActivity(
  accepted: HostSession,
  previous: HostSession | undefined,
  event: unknown,
  nextIndex: BlockIndex,
  previousIndex: BlockIndex | undefined,
  changes?: BlockChanges,
): number {
  const eventType = (event as { type?: string } | null)?.type;
  const prior = previous ? sessionLastActivity(previous) : 0;
  const base = Math.max(prior, accepted.lastActivityAt ?? 0);
  if (eventType && METADATA_ACTIVITY_EVENTS.has(eventType)) {
    return base > 0 ? Math.min(base, accepted.updatedAt) : sessionLastActivity(accepted);
  }
  let next = Math.max(base, timedTurnEnd(accepted.session.blocks, nextIndex));
  if (!previous) {
    return next > 0 ? Math.min(next, accepted.updatedAt) : accepted.updatedAt;
  }
  const prevIndex = previousIndex ?? indexBlocks(previous.session.blocks);
  const turnChanged = prevIndex.root.user?.id !== nextIndex.root.user?.id;
  const statusChanged = previous.status !== accepted.status;
  const prevNeedsInput = summaryInput(previous, prevIndex.root.approval > 0).needsInput;
  const nextNeedsInput = summaryInput(accepted, nextIndex.root.approval > 0).needsInput;
  const inputChanged =
    prevNeedsInput !== nextNeedsInput ||
    (nextNeedsInput && hasNewNeedsInput(accepted, previous, changes, prevIndex.positions));
  const prevIssue = sessionTurnStatus({
    ...previous.session,
    blocks: representativeBlocks(prevIndex),
    busy: previous.status === "running",
  });
  const nextIssue = sessionTurnStatus({
    ...accepted.session,
    blocks: representativeBlocks(nextIndex),
    busy: accepted.status === "running",
  });
  const issueChanged = prevIssue !== nextIssue && nextIssue !== undefined;
  if (turnChanged || statusChanged || inputChanged || issueChanged) {
    next = Math.max(next, accepted.updatedAt);
  }
  if (next === 0) return accepted.updatedAt;
  return Math.min(next, accepted.updatedAt);
}

/**
 * When the conversation last moved for list ordering: the latest timed turn (start while running,
 * end once finished) or a persisted discrete state transition (question/approval, answer, steer,
 * failure, interruption), never streaming-only `updatedAt`/`runActivity` churn or metadata saves
 * (pin, rename, archive). A session with no timed turn falls back to `updatedAt`; never passes
 * `updatedAt`.
 */
export function sessionLastActivity(value: HostSession): number {
  const running = value.status === "running";
  let latest = running
    ? (value.lastActivityAt ?? 0)
    : Math.max(value.lastActivityAt ?? 0, value.runActivity?.lastActivityAt ?? 0);
  const blocks = value.session.blocks;
  const turn = blocks.findLast((block) => block.role === "user" && !block.draft);
  const timed = timedTurnEnd(blocks);
  if (timed > 0) latest = Math.max(latest, timed);
  else if (latest === 0) return value.updatedAt;
  if (running) {
    if (latest === 0 || (value.lastActivityAt === undefined && sessionNeedsInput(value.session)))
      latest = Math.max(latest, value.updatedAt);
  } else if (!turn?.durationMs && value.lastActivityAt === undefined) {
    latest = Math.max(latest, value.updatedAt);
  }
  return Math.min(latest, value.updatedAt);
}
export function summary(value: HostSession): HostSessionSummary {
  const blocks = value.session.blocks;
  const index = indexBlocks(blocks);
  const { root } = index;
  const representatives = representativeBlocks(index);
  return {
    ...summaryFromBlocks(
      { ...value, session: { ...value.session, blocks: representatives } },
      root,
    ),
    lastActivityAt: sessionLastActivity(value),
    ...cachedSessionListMetrics(value.session),
    delegationParent:
      decodeDelegationParent(value.session.modelSettings?.[DELEGATION_PARENT_KEY]) ?? null,
    draft: root.draft > 0,
    ...(sessionBackgroundOwner(value.session)
      ? { backgroundOwner: sessionBackgroundOwner(value.session) }
      : {}),
    ...(value.session.modelSettings?.[STARTED_BY_KEY]
      ? { startedBy: value.session.modelSettings[STARTED_BY_KEY] }
      : {}),
    ...(value.session.orchestrationLeadId
      ? { orchestrationLeadId: value.session.orchestrationLeadId }
      : {}),
    ...(value.session.inboxAsk ? { inboxAsk: value.session.inboxAsk.key } : {}),
    ...hostTurnWait(value),
    ...summaryInput(value, root.approval > 0),
  };
}
/** `sessionNeedsInput` over the block index. An answer on its way asks for nothing, so the
 * question leaves every device's list as soon as one of them answers it. */
function summaryInput(
  { session }: HostSession,
  approval: boolean,
): Pick<HostSessionSummary, "needsInput" | "inputKind"> {
  if (session.worktreeRemoved) return { needsInput: false };
  if (questionAwaitsAnswer(session.pendingQuestion))
    return { needsInput: true, inputKind: "question" };
  return approval || session.pendingOwnerApproval
    ? { needsInput: true, inputKind: "approval" }
    : { needsInput: false };
}
function summaryFromBlocks(value: HostSession, root: SummaryBlocks): HostSessionSummary {
  const status = sessionTurnStatus({ ...value.session, busy: value.status === "running" });
  const issue = status === "failed" || status === "retrying" ? status : undefined;
  const turn = value.session.blocks.findLast((block) => block.role === "user" && !block.draft);
  return {
    ...((value.session.managedBy ?? value.managedBy)
      ? { managedBy: value.session.managedBy ?? value.managedBy }
      : {}),
    ...(value.authorityGeneration === undefined
      ? {}
      : { authorityGeneration: value.authorityGeneration }),
    ...(issue || status === "usage-limited"
      ? {
          ...(issue ? { issue } : {}),
          issueTurnId: turn?.id,
          issueMessage: (
            value.session.retryMessage ||
            value.session.blocks.findLast((block) => block.notice === "error")?.text ||
            ""
          ).slice(0, 500),
        }
      : {}),
    // The live clock spans automatic follow-ups. Completion still measures one execution.
    widgetContext: sessionWidgetContext(
      value,
      value.status === "running" ? root.lastOwnerMessageAt : root.executionPrompt?.startedAt,
      root.executionPrompt?.durationMs,
      status,
    ),
    projectId: value.projectId,
    revision: value.revision,
    runId: value.runId,
    status: value.status,
    updatedAt: value.updatedAt,
    id: value.session.id,
    workspaceId: value.session.workspaceId,
    cwd: value.session.cwd,
    title: value.session.title,
    harness: value.session.harness as RemoteProvider,
    model: value.session.model,
    runtimeMode: value.session.runtimeMode,
    providerSessionId: value.session.providerSessionId ?? null,
    createdAt: value.createdAt ?? value.updatedAt,
    archived: value.archived,
    pinned: value.pinned,
    ...sessionAttentionSummary(value),
    linkedWorkItem: value.session.linkedWorkItem,
    needsInput: sessionNeedsInput(value.session),
    ...(value.session.modelSettings?.[STARTED_BY_KEY]
      ? { startedBy: value.session.modelSettings[STARTED_BY_KEY] }
      : {}),
    draft: value.session.blocks.some((block) => block.role === "user" && block.draft),
  };
}
