import type {
  Block,
  Session,
  RuntimeMode,
  SecondOpinionMeta,
  UserQuestionReply,
  AgentModel,
  LinkedWorkItem,
} from "../../sessions";
import type { SessionRows } from "../../../shared/model/host-contracts/session-rows";
import type { BuildIdentity, WorkspaceCapability } from "../../workspaces/model/contracts";
export type {
  ManagedWorkspace,
  WorkspacePolicy,
  WorkspaceRpcMethod,
  WorkspaceRpcRequest,
  WorkspaceRpcResponse,
} from "../../workspaces/model/contracts";

/**
 * Bump only for a change an existing client cannot survive: a removed or
 * reshaped method, payload or field. Additive changes (new providers,
 * capabilities, methods, optional fields) never bump it; clients ignore what
 * they do not know so phones and other desktops keep talking to a newer Host.
 */
export const HOST_PROTOCOL_VERSION = 1;

/** The Host advertises this for each installed adapter that can steer its own live turn. */
export const providerSteerCapability = (provider: string) => `sessions.steer.${provider}`;

/**
 * Tells the reader which side to update. `host` is the protocol the Host serves,
 * `client` the one this app speaks. Returns null when they match.
 */
export function protocolMismatchMessage(host: unknown, client: number): string | null {
  if (host === client) return null;
  if (typeof host === "number" && Number.isInteger(host) && host > client)
    return "This Host speaks a newer protocol. Update this app to connect.";
  return "This Host speaks an older protocol. Update the bycoda Host to connect.";
}

export type ContextualSessionInput = {
  sessionId: string;
  sourceBlockId: string;
  expectedRevision: number;
  mode: "handoff" | "secondOpinion";
  harness: RemoteProvider;
  model: string;
  modelSettings: Record<string, string>;
};
export type ContextualSessionPreview = ContextualSessionInput & {
  digest: string;
  sourceProvider: RemoteProvider;
  account: "host-default";
  cwd: string;
  projectId: string;
  runtimeMode: RuntimeMode;
  request: string;
  files: string[];
  turnBlockIds: string[];
  contextText: string;
  secondOpinion?: SecondOpinionMeta;
};
export const REMOTE_PROVIDERS = [
  "codex",
  "claude",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "acp",
] as const;
export type RemoteProvider = (typeof REMOTE_PROVIDERS)[number];
export type HostDescriptor = {
  protocolVersion: number;
  environmentId: string;
  name: string;
  providers: RemoteProvider[];
  capabilities: string[];
  platform?: "win32" | "darwin" | "linux";
  /** Public paired-CA bootstrap; absent while the owner-controlled LAN listener is disabled. */
  mobileTls?: import("../../../shared/model/host-contracts").MobileTlsBootstrap;
  persistence?: import("../../../shared/model/host-contracts").HostPersistenceStatus;
  /** Absent on older hosts; semver alone does not identify the serving source. */
  buildIdentity?: BuildIdentity;
  /** The Host's home-network and Tailscale IPv4 addresses; desktops learn them as SSH routes. */
  addresses?: string[];
  /** The phone routes the Host serves now; paired phones add them as routes. */
  mobileRoutes?: { endpoint: string; lanKey?: string; public?: true }[];
  /** The Host's public tunnel origin for other computers. Phones get public routes only in `mobileRoutes`, when allowed. */
  tunnelRoute?: string;
  /** The caller's own credential, never another device's; absent on Hosts without device proofs. */
  credential?: { kind?: "phone" | "desktop"; localDesktop: boolean; proofBound: boolean };
};
/** A missing capability requires an update; callers must never fall back to the project checkout. */
export function requireWorkspaceCapability(
  host: Pick<HostDescriptor, "capabilities"> | undefined,
  capability: WorkspaceCapability = "workspaces.managed.v1",
): void {
  if (!host?.capabilities.includes(capability))
    throw new Error("Update the execution Host to use managed workspaces. No work was started.");
}
export type HostProject = {
  id: string;
  cwd: string;
  name: string;
  appearance?: HostProjectAppearance;
};
export type HostProjectIconGlyph = { path: string; highlight: string };
export type HostProjectMonogram = {
  code: string;
  shapePath: string;
  fill: string;
  ink: string;
  fontSize: number;
  letterSpacing?: string;
};
/** Display-only identity, exported after desktop privacy filtering. No file paths. */
export type HostProjectAppearance = {
  color?: string;
  icon?: HostProjectIconGlyph;
  /** Desktop-resolved solid monogram so mobile mirrors the exact badge and Change variant. */
  monogram?: HostProjectMonogram;
  /** Bounded PNG thumbnail; never an arbitrary URL or local asset path. */
  logo?: string;
};
/** Read-only desktop organization, scoped to an already visible project. */
export type HostSessionLayout = {
  folders: {
    id: string;
    name: string;
    sessionIds: string[];
    collapsed: boolean;
    ordered?: boolean;
    parentId?: string;
    pinned?: boolean;
    /** Chosen folder color; absent for the default look. */
    color?: string;
    /** Chosen folder icon silhouette; absent for the default folder glyph. */
    icon?: HostProjectIconGlyph;
  }[];
  order: { loose?: string[]; pinned?: string[] };
};
export type HostProjectGroup = {
  id: string;
  name: string;
  color?: string;
  collapsed?: boolean;
  appearance?: HostProjectAppearance;
  /** The listed group this one is nested in; a parent that is not listed is never named. */
  parentId?: string;
  /** Nested groups: how many of the parent's listed projects come before it. */
  memberIndex?: number;
};
/** A privacy-filtered directory. Each registered host ID remains a separate row. */
export type HostProjectDirectory = {
  version: 1;
  privacyReady: boolean;
  projects: (HostProject & {
    groupId?: string;
    registered: boolean;
    sessionLayout?: HostSessionLayout;
    /** Pinned on the desktop rail; `projects` already lists pinned ones first. */
    pinned?: boolean;
    /** Other registered ids of the same folder (legacy path spellings) folded into this row. */
    aliasIds?: string[];
  })[];
  groups: HostProjectGroup[];
  /** Password-locked groups by name; their contents need a grant on this device. */
  lockedGroups?: Omit<HostProjectGroup, "collapsed">[];
  /** Rail order of exactly the ids in `groups` and `lockedGroups`; sent with `lockedGroups`. */
  groupOrder?: string[];
  /** Hidden groups; sent only to a device that passed the hidden-list password. */
  hiddenGroups?: Pick<HostProjectGroup, "id" | "name" | "color">[];
};
/** A project the desktop publishes in a directory. */
export type DesktopDirectoryProject = {
  cwd: string;
  name: string;
  groupId?: string;
  sessionLayout?: HostSessionLayout;
  appearance?: HostProjectAppearance;
  pinned?: boolean;
};
/**
 * Concealed groups the desktop shares with its own local Host only. The Host
 * reveals a locked group to a phone that holds a grant and hidden group names to
 * one that passed the hidden-list password; it never forwards this object.
 */
export type DesktopConcealedGroups = {
  /** Password-locked groups (not hidden). A `parentId` that is also locked must be open first. */
  locked: (HostProjectGroup & { projects: DesktopDirectoryProject[] })[];
  /** Rail order of every group that is not hidden, open and locked together. */
  order: string[];
  /** Hidden groups, names only: unhiding them is the only action, it unlocks nothing. */
  hidden: Pick<HostProjectGroup, "id" | "name" | "color">[];
};
/** Sent only by the local desktop heartbeat; protected paths never reach the phone. */
export type DesktopProjectDirectory = {
  version: 1;
  projects: DesktopDirectoryProject[];
  groups: HostProjectGroup[];
  excludedPaths: string[];
  excludedGroupIds: string[];
  /** The excluded paths that are only archived, not hidden or locked. Missing: nobody can tell. */
  archivedPaths?: string[];
  concealed?: DesktopConcealedGroups;
};
export type HostDirectory = {
  home?: string;
  roots?: { name: string; path: string }[];
  path: string;
  parent: string | null;
  entries: { name: string; path: string }[];
};
export type HostModelCatalog = {
  accounts?: Partial<
    Record<
      "codex" | "claude" | "grok" | "antigravity",
      {
        isDefault?: boolean;
        duplicateOf?: string;
        status?: "ready" | "signed-out" | "disabled" | "unknown";
        id: string;
        label: string;
        color?: string;
        kind?: "personal" | "work";
        derivedKind?: "personal" | "work";
      }[]
    >
  >;
  models: Partial<Record<RemoteProvider, AgentModel[]>>;
  errors: Partial<Record<RemoteProvider, string>>;
  /** Providers still being discovered; available models remain usable. */
  pending?: RemoteProvider[];
  /** Access modes a provider's current transport cannot honour, with why. Pickers show
   * them disabled; absent means every mode is available. */
  runtimeModeLimits?: Partial<Record<RemoteProvider, Partial<Record<RuntimeMode, string>>>>;
};
export type HostWorktree = {
  path: string;
  branch: string | null;
  head: string;
  isMain: boolean;
  missing: boolean;
};
export type HostSession = {
  sourceEpoch?: string;
  /** Host observed provider work for this exact run; metadata saves do not refresh it. */
  runActivity?: { runId: string; lastActivityAt: number };
  /** Host-stamped projection for summary rows; client commands cannot set this. */
  managedBy?: import("../../sessions").AssistantSessionManagement;
  /** Durable execution/history floor for migrated sessions, independent of stream revision. */
  authorityGeneration?: number;
  /** Client view is incomplete; never save this as an authoritative transcript. */
  history?: { before?: number; revision: number; totalBlocks: number };
  /** Client-only: tail is visible while bounded history pages hydrate. */
  historyLoading?: boolean;
  session: Session;
  projectId: string;
  revision: number;
  runId?: string;
  status: "idle" | "running" | "interrupted";
  /** Missing from snapshots written before creation time was stored. */
  createdAt?: number;
  updatedAt: number;
  lastActivityAt?: number;
  archived?: boolean;
  pinned?: boolean;
  /** Host-owned attention metadata; absent on older Hosts. */
  unread?: boolean;
  lastViewedAt?: number;
  lastViewedRevision?: number;
  agentActivityRevision?: number;
  forceUnread?: boolean;
  snoozedUntil?: number | null;
  /** Temporary branch created by the composer for automatic first-turn naming. */
  autoWorktreeBranch?: string;
  /** Sent when a request asks for digests (`sessions.digests`): the head of the
   * whole transcript, over the digests of the full blocks. */
  head?: import("../../sync/model/conversationHead").ConversationHead;
  /** Host-only: the revision at which each block last changed. */
  blockRevisions?: Record<string, number>;
};
export type HostSessionSummary = Omit<HostSession, "session" | "blockRevisions"> & {
  providerHistory?: import("../../sessions").SessionProviderHistory;
  /** Completed submitted turns' working time. Older Hosts omit it. */
  workedMs?: number;
  /** Validated parent link; null marks an ordinary conversation. */
  delegationParent?:
    | import("../../../shared/model/host-contracts/delegation").DelegationParent
    | null;
  /** Background work that created the session; lists hide it unless pinned. */
  backgroundOwner?: import("../../../shared/model/host-contracts/delegation").BackgroundOwner;
  /** The conversation that started this one, by id; the session itself is an ordinary one. */
  startedBy?: string;
  issue?: "retrying" | "failed";
  /** Authenticated local widget details; push transport must never copy question text. */
  widgetContext?: {
    questionPrompt?: string;
    completedAt?: number;
    startedAt?: number;
    failureCategory?: "auth_expired" | "rate_limited" | "crashed" | "stopped" | "failed";
  };
  issueTurnId?: string;
  issueMessage?: string;
  id: string;
  title: string;
  harness: RemoteProvider;
  cwd?: string;
  model?: string;
  runtimeMode?: RuntimeMode;
  providerSessionId?: string | null;
  createdAt?: number;
  linkedWorkItem?: LinkedWorkItem;
  needsInput?: boolean;
  /** What the session waits for; present only while `needsInput` is true. */
  inputKind?: "approval" | "question";
  /** Host-run turn held open by background work, or delegated children still running. */
  waiting?: import("../../sessions").SessionWait;
  /** Pending Host wake sources (pull request watches); each leaves when its watch ends. */
  wakeSources?: import("../../sessions").SessionWakeSource[];
  branch?: string;
  /** Authoritative workspace identity; older snapshots retain their recorded checkout fields. */
  workspaceId?: string;
  workspaceRevision?: number;
  worktreeCwd?: string;
  repo?: string;
  draft?: boolean;
  /** The machine's composer holds text or attachments typed into it and not sent yet. */
  unsentDraft?: boolean;
  /** Internal orchestration worker: the lead conversation that owns it. Lists hide it. */
  orchestrationLeadId?: string;
  /** Crew run that owns this conversation. Lists hide it; it is managed from Crews. */
  crewRunId?: string;
  /** Key of the inbox item this discussion is about. Lists show it only while it works or waits. */
  inboxAsk?: string;
};

export type RemoteAttachment = {
  browserAnnotation?: import("../../../shared/lib/browserAnnotation").BrowserAnnotationAttachment;
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "audio" | "file";
  size: number;
};

/** `sessions.sync` sends only the blocks that changed after the client's
 * revision, so a long transcript is not re-downloaded on every poll. */
export type SessionSync =
  | { kind: "unchanged"; revision: number; sourceEpoch?: string }
  | { kind: "snapshot"; value: HostSession }
  | {
      kind: "delta";
      /** Only the client's loaded window and newly appended blocks are authoritative. */
      partial?: true;
      base: number;
      value: Omit<HostSession, "session" | "blockRevisions"> & {
        session: Omit<Session, "blocks">;
      };
      blockIds: string[];
      blocks: Block[];
    };

/** A sync too large for one response. Its serialized JSON is read in bounded
 * pieces with `sessions.syncChunk`, so every piece describes one revision. */
export type SessionSyncTransfer = {
  kind: "chunked";
  sourceEpoch?: string;
  transfer: string;
  /** UTF-16 length of the serialized `SessionSync`. */
  length: number;
};
export type SessionSyncChunk = { data: string };
export type SessionSyncResponse = SessionSync | SessionSyncTransfer;

/** Compare plain session metadata without JSON serialization dropping fields or coercing values. */
function sameMetadata(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
  } else if (
    Object.getPrototypeOf(a) !== Object.prototype ||
    Object.getPrototypeOf(b) !== Object.prototype
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        sameMetadata((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

/** Preserve unchanged Host fields across JSON reads. Blocks have their own reconciliation. */
export function keepUnchangedFields(previous: Session, next: Session): Session {
  const kept: Record<string, unknown> = { ...next };
  const before = previous as Record<string, unknown>;
  for (const key of Object.keys(kept)) {
    // Rewind entries contain entire earlier transcripts, too.
    if (key === "blocks" || key === "rewindHistory") continue;
    if (typeof kept[key] === "object" && sameMetadata(before[key], kept[key]))
      kept[key] = before[key];
  }
  return kept as Session;
}

/** Throws when the delta does not apply to `known`; request a snapshot then. */
export function applySessionSync(known: HostSession | undefined, sync: SessionSync): HostSession {
  if (sync.kind === "snapshot") return sync.value;
  const sourceEpoch = sync.kind === "delta" ? sync.value.sourceEpoch : sync.sourceEpoch;
  if (known?.sourceEpoch !== sourceEpoch) throw new Error("Session sync source changed");
  if (!known || known.revision !== (sync.kind === "delta" ? sync.base : sync.revision))
    throw new Error("Session sync base does not match");
  if (sync.kind === "unchanged") return known;
  if (sync.partial && !known.history)
    throw new Error("Partial session sync requires a history window");
  if (known.history && !sync.partial)
    throw new Error("Full delta cannot replace a partial history window");
  const blocks = new Map(known.session.blocks.map((block) => [block.id, block]));
  for (const block of sync.blocks) blocks.set(block.id, block);
  return {
    ...sync.value,
    session: keepUnchangedFields(known.session, {
      ...sync.value.session,
      // A block the delta did not resend keeps its object, so identity caches
      // downstream skip it. `remoteContent.revision` names the preview's own
      // revision; the full-content read pins the session's current revision.
      blocks: sync.blockIds.map((id) => {
        const block = blocks.get(id);
        if (!block) throw new Error("Session sync is missing a block");
        return block;
      }),
    }),
  };
}
/**
 * Runs one partial `sessions.sync` for a windowed transcript. The Host starts its
 * delta at the first loaded block it still holds, so the first loaded id names the
 * same window as the full list. A snapshot reply means that block is gone, so the
 * full list is sent once to get exactly the window the Host resolves from it.
 */
export async function requestPartialSync(
  known: HostSession,
  send: (loadedBlockIds: string[]) => Promise<SessionSync>,
): Promise<SessionSync> {
  const ids = known.session.blocks.map((block) => block.id);
  const sync = await send(ids.slice(0, 1));
  if (sync.kind !== "snapshot" || ids.length <= 1) return sync;
  return send(ids);
}
const streamBlockIndexes = new WeakMap<readonly Block[], ReadonlyMap<string, number>>();

/** Indexed windows already share unchanged blocks. Keep their identity through cache commits. */
export function hasStreamBlockIndex(blocks: readonly Block[]): boolean {
  return streamBlockIndexes.has(blocks);
}

/** A prose/metadata delta keeps the tail's order. Carry its index across immutable snapshots. */
function stableStreamBlocks(
  known: readonly Block[],
  ids: readonly string[],
  changed: readonly Block[],
): Block[] | undefined {
  if (!ids.length || ids.length > known.length) return;
  const start = known.length - ids.length;
  for (let at = 0; at < ids.length; at++) if (known[start + at]!.id !== ids[at]) return;
  let index = streamBlockIndexes.get(known);
  if (!index) {
    index = new Map(known.map((block, at) => [block.id, at]));
    streamBlockIndexes.set(known, index);
  }
  // Duplicate IDs need the ordinary Map-based reconciliation semantics.
  if (index.size !== known.length) return;
  let blocks: Block[] | undefined;
  for (const block of changed) {
    const at = index.get(block.id);
    if (at === undefined) return;
    if ((blocks ?? known)[at] !== block) (blocks ??= known.slice())[at] = block;
  }
  if (!blocks) return known as Block[];
  streamBlockIndexes.set(blocks, index);
  return blocks;
}

/**
 * Applies a streamed delta while preserving older loaded history. Stable prose/metadata windows
 * reuse their index; structural changes keep the general overlap and missing-block checks.
 */
export function applyStreamSync(known: HostSession | undefined, sync: SessionSync): HostSession {
  if (sync.kind !== "delta" || !sync.partial) return applySessionSync(known, sync);
  if (!known || known.sourceEpoch !== sync.value.sourceEpoch)
    throw new Error("Session sync source changed");
  if (known.revision !== sync.base) throw new Error("Session sync base does not match");
  const streamIds = sync.blockIds;
  const stable = stableStreamBlocks(known.session.blocks, streamIds, sync.blocks);
  if (stable) {
    const { history: _history, ...value } = sync.value;
    return {
      ...value,
      ...(known.history
        ? {
            history: {
              before: known.history.before || undefined,
              revision: sync.value.revision,
              totalBlocks: sync.value.history?.totalBlocks ?? stable.length,
            },
          }
        : {}),
      session: keepUnchangedFields(known.session, { ...sync.value.session, blocks: stable }),
    };
  }
  const knownIds = known.session.blocks.map((block) => block.id);
  const streamFirst = streamIds.length ? knownIds.indexOf(streamIds[0]!) : -1;
  let ids: string[];
  let before: number | undefined;
  if (streamFirst >= 0) {
    // This client holds older blocks than the stream window: keep them.
    ids = [...knownIds.slice(0, streamFirst), ...streamIds];
    before = known.history?.before;
  } else {
    const knownFirst = knownIds.length ? streamIds.indexOf(knownIds[0]!) : -1;
    if (knownFirst < 0) throw new Error("Session sync window does not overlap the loaded blocks");
    ids = streamIds.slice(knownFirst);
    before = (sync.value.history?.before ?? 0) + knownFirst;
  }
  const blocks = new Map(known.session.blocks.map((block) => [block.id, block]));
  for (const block of sync.blocks) blocks.set(block.id, block);
  const { history: _history, ...value } = sync.value;
  return {
    ...value,
    ...(known.history || streamFirst < 0
      ? {
          history: {
            before: before ? before : undefined,
            revision: sync.value.revision,
            totalBlocks: sync.value.history?.totalBlocks ?? ids.length,
          },
        }
      : {}),
    session: keepUnchangedFields(known.session, {
      ...sync.value.session,
      blocks: ids.map((id) => {
        const block = blocks.get(id);
        if (!block) throw new Error("Session sync is missing a block");
        return block;
      }),
    }),
  };
}
/** Machine-level invalidations share one authenticated control lane. Revisions
 * recover state through sessions.sync; notifications need no unbounded replay log. */
export type MachineChangesRequest = {
  /** Local scheduling hints; native strips these before contacting the host. */
  activeProjects?: { projectId: string; lastActiveAt: number }[];
  activeSessions?: { sessionId: string; lastActiveAt: number }[];
  inlineSync?: boolean;
  /** Optional per-session transcript opt-in; omitted by legacy clients. */
  inlineSessionIds?: string[];
  /** Native per-window registration token, not a host identity. */
  subscriptionId?: string;
  tasksKnown?: string;
  instanceId?: string;
  sessions: { sessionId: string; revision: number; sourceEpoch?: string }[];
  projects: { projectId: string; known?: string }[];
  /** One half of every asked project's list (`sessions.settledRows.v1`); omitted means all rows. */
  rows?: SessionRows;
  /** Checkouts (host paths) whose `.git` the host watches; hosts with `git.watch`. */
  git?: { cwd: string; known?: string }[];
  waitMs?: number;
};
export type MachineChanges = {
  /** Native scheduling scope; absent on older transports that check all demand. */
  checkedSessions?: string[];
  checkedProjects?: string[];
  tasks?: { etag: string };
  instanceId: string;
  reset: boolean;
  sessions: {
    sessionId: string;
    revision: number;
    sourceEpoch?: string;
    deleted?: boolean;
    sync?: SessionSync;
  }[];
  projects: {
    projectId: string;
    etag: string;
    sessions?: HostSessionSummary[];
    base?: string;
    upserts?: HostSessionSummary[];
    removed?: string[];
  }[];
  git?: GitWatchChange[];
};
export type GitWatchChange = {
  cwd: string;
  etag: string;
  index: boolean;
  refs: boolean;
  /** False when the host cannot fully watch the checkout. */
  watching: boolean;
};
/** Owner, runner and project location are independent; tools never transfer ownership. */
export type SessionReference = { environmentId: string; sessionId: string };
export function sessionReferenceKey(reference: SessionReference): string {
  return JSON.stringify([reference.environmentId, reference.sessionId]);
}
export type HostCommand = HostCommandBody & {
  /** Required by the Host for a session with a committed authority floor. */
  authorityGeneration?: number;
  /** Atomic queue validation/consumption on hosts advertising sessions.queue. */
  queued?: {
    id: string;
    clientId: string;
    revision: number;
    selected?: boolean;
    leaseAware?: boolean;
    epoch?: number;
    claimToken?: string;
  };
};
type HostCommandBody =
  | {
      type: "regenerateTitle";
      commandId: string;
      sessionId: string;
      expectedTitle: string;
      harness: RemoteProvider;
      model: string;
      modelSettings?: Record<string, string>;
      providerAccountId?: string;
    }
  | {
      type: "steer";
      commandId: string;
      sessionId: string;
      runId: string;
      text: string;
      attachments?: RemoteAttachment[];
    }
  | {
      type: "create";
      commandId: string;
      projectId: string;
      /** Reserved creation identity, validated by sessions.managedCreation.v1 Hosts. */
      sessionId?: string;
      /** S2 validates ownership and derives execution cwd from the Host registry. */
      workspaceId?: string;
      /** Explicit owner choice; omission on managed Hosts prepares an owned worktree. */
      workspaceMode?: "current" | "worktree";
      worktreeCwd?: string;
      autoWorktreeBranch?: string;
      harness: RemoteProvider;
      providerAccountId?: string;
      model: string;
      modelSettings?: Record<string, string>;
      runtimeMode: RuntimeMode;
      /** The item this discussion is about (capability `sessions.inboxAsk.v1`). Every message gets
       * it and the rule to stay read-only. */
      inboxAsk?: import("../../inbox/public/inboxCard").InboxAskContext;
      /** The GitHub item this conversation works on (capability `sessions.inboxAsk.v1`). */
      linkedWorkItem?: LinkedWorkItem;
      /** Atomic first turn targets the created session. Legacy nested IDs are ignored. */
      firstTurn?: (
        | Omit<Extract<HostCommand, { type: "send" }>, "sessionId">
        | Omit<Extract<HostCommand, { type: "draft" }>, "sessionId">
      ) & { sessionId?: string };
    }
  | {
      type: "configure";
      expectedRevision?: number;
      providerAccountId?: string | null;
      commandId: string;
      sessionId: string;
      /** Supported by hosts advertising sessions.harnessSwitch. */
      harness?: RemoteProvider;
      model: string;
      modelSettings: Record<string, string>;
      runtimeMode: RuntimeMode;
    }
  | (ContextualSessionInput & {
      type: "contextual";
      commandId: string;
      previewDigest: string;
    })
  | {
      type: "compact";
      commandId: string;
      sessionId: string;
      resumeAtReset?: boolean;
    }
  | {
      type: "send";
      commandId: string;
      sessionId: string;
      /** The desktop's "Resume at reset" setting for a limit this turn hits. */
      resumeAtReset?: boolean;
      text: string;
      attachments?: RemoteAttachment[];
      intent?: "default" | "plan" | "build" | "orchestrate";
      draftBlockId?: string;
      planBlockId?: string;
      /** The text is a second-opinion request, not the owner's words: nothing named in it runs
       * (capability `sessions.secondOpinion.v1`, also needed for `source`). */
      secondOpinion?: import("../../sessions").ComposerTurnOptions["secondOpinion"];
      /** Explicitly reviewed note snapshot; only metadata appears on the user block. */
      noteCard?: import("../../notes/notes").NoteComposerCard;
      /** Summary of the conversation this one continues (capability `sessions.handoffCard.v1`).
       * The model reads it once, with this message. */
      handoffCard?: import("../../sessions/public/handoffCard").HandoffComposerCard;
      /** Inbox item the model reads after the message (capability `sessions.inboxCard.v1`).
       * Nothing named in it runs. */
      inboxCard?: import("../../inbox/public/inboxCard").InboxComposerCard;
      /** CI repair instructions and evidence (capability `sessions.ciContext.v1`): the model reads
       * them instead of the visible text, and nothing named in them runs. */
      ciContext?: string;
      /** An AI wrote the text, so it has none of the owner's rights (capability
       * `sessions.agentText.v1`). */
      agentText?: true;
      /** A Room or a `bycoda app` call asked for it (same capability). The Host refuses it in a
       * chat that other work owns. */
      appRequest?: true;
      /** The app sent it without the owner, so it never ends their pause or Stop (capability
       * `sessions.automaticSend.v1`). It says nothing about who wrote the text. */
      automatic?: true;
      /** Exact reviewed base; when present, text is the explicitly approved edited plan. */
      expectedPlanText?: string;
      /** Context delivered to the provider separately from the visible user prompt. */
      contextReplay?: string;
      /** Extra folders on the Host (capability `sessions.additionalDirs.v1`); replaces the session's list. */
      additionalDirs?: string[];
    }
  | {
      type: "draft";
      expectedRevision?: number;
      commandId: string;
      sessionId: string;
      text: string;
      /** As in a send. It also counts when the saved draft is sent. */
      agentText?: true;
      /** As in a send. */
      appRequest?: true;
      attachments?: RemoteAttachment[];
    }
  | {
      type: "removeDraft";
      commandId: string;
      sessionId: string;
      draftBlockId: string;
    }
  | {
      type: "rewind";
      commandId: string;
      sessionId: string;
      blockId: string;
      expectedRevision?: number;
    }
  /** A `!command` from the composer: runs on the host, with no model turn. */
  | { type: "shell"; commandId: string; sessionId: string; line: string }
  | {
      type: "usageLimit";
      commandId: string;
      sessionId: string;
      action: "arm" | "disarm" | "dismiss";
    }
  | { type: "cancel"; commandId: string; sessionId: string; runId: string }
  | {
      type: "stopItem";
      commandId: string;
      sessionId: string;
      runId: string;
      blockId?: string;
      callId?: string;
    }
  | {
      type: "approve";
      commandId: string;
      sessionId: string;
      runId: string;
      requestId: number;
      /** Original source-issued request occurrence; never reconstructed by a client. */
      approvalOccurrenceId?: string;
      decision: "allow" | "deny";
      allowForSession?: true;
    }
  | {
      type: "answer";
      commandId: string;
      sessionId: string;
      runId: string;
      requestId: number;
      reply: UserQuestionReply;
    };
export type CommandReceipt = {
  commandId: string;
  sessionId: string;
  revision: number;
  authorityGeneration?: number;
  /** The exact run accepted for this command, retained across receipt replay. */
  runId?: string;
  /**
   * The Host did everything this command asked, without a turn (`/task`). A missing `runId` alone
   * never means this.
   */
  turn?: "none";
};

/** Credentials never leave the desktop's native connection store. */
export type RemoteMachine = {
  id: string;
  name: string;
  endpoint: string;
  environmentId: string;
  /** Set by native local-host pairing; independent of the editable display name. */
  localHost?: boolean;
  ssh?: {
    target: string;
    identityFile?: string | null;
    port?: number | null;
    remotePort: number;
    /** A second address for the same machine (such as its Tailscale one);
     * the desktop dials whichever answers. */
    alternate?: string | null;
  } | null;
};

/** What an SSH setup job does; each flow has its own ordered steps. */
export type SshSetupFlow = "add" | "update" | "reconnect";
export type SshSetupStep = "connect" | "install" | "update" | "pair" | "open";
export type SshSetup = {
  id: string;
  /** English text of the current step, for logs; the UI names the step from `step`. */
  message: string;
  flow: SshSetupFlow;
  step: SshSetupStep;
  prompt?: { id: string; message: string; confirm: boolean } | null;
  done: boolean;
  error?: string | null;
  machine?: RemoteMachine | null;
  /** Setup registered the machine's login service, so it stays reachable when bycoda is closed. */
  enabledBackgroundService?: boolean;
};

export function isRemoteProvider(value: unknown): value is RemoteProvider {
  return typeof value === "string" && REMOTE_PROVIDERS.some((provider) => provider === value);
}

/**
 * Keeps the providers this build knows and drops the rest. A Host that gained a
 * provider this app has never heard of is still reachable; the unknown provider
 * is simply not offered. Returns undefined when the value is not a list.
 */
export function knownRemoteProviders(value: unknown): RemoteProvider[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(isRemoteProvider);
}

export function requireHostDescriptor(value: HostDescriptor): HostDescriptor {
  const mismatch = protocolMismatchMessage(value?.protocolVersion, HOST_PROTOCOL_VERSION);
  if (mismatch) throw new Error(mismatch);
  const providers = knownRemoteProviders(value.providers);
  if (typeof value.environmentId !== "string" || !value.environmentId || !providers) {
    throw new Error("This machine is running an incompatible bycoda Host");
  }
  return providers.length === value.providers.length ? value : { ...value, providers };
}
