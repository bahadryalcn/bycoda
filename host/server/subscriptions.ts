import { ImagePreviews } from "../attachments/image-preview";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { WS_LIMITS } from "../../src/shared/model/host-contracts";
import { normalizeJsonWire } from "../transport/normalized-wire";
import {
  TranscriptImageGrants,
  createTranscriptImageHandler,
} from "../attachments/transcript-image-http";
import {
  AttachmentUploadGrants,
  createAttachmentUploadHandler,
} from "../attachments/attachment-upload-http";
import {
  HostBulkTransfers,
  automationBulkDeleteKeys,
  createHostBulkHandler,
  crewAgentBulkDeleteKeys,
  crewDefinitionBulkDeleteKeys,
  crewRunBulkDeleteKeys,
  epicBulkDeleteKeys,
  noteBulkDeleteKeys,
  stewardBulkDeleteKeys,
  taskBulkDeleteKeys,
} from "../transport/http/bulk";
import { StreamDeltaEncoder, tailStreamKey, tailStreamSessionId } from "../sync/stream-delta";
import {
  ProjectDeltaEncoder,
  projectStreamKey,
  projectStreamProjectId,
} from "../sync/project-delta";
import { HostSubscriptionHub } from "../transport/ws/subscriptions";
import { withSessionLayouts } from "../session-folders/directory";
import { subscribeLayoutChanges } from "../session-folders/storage";
import type { ServerBindings } from "./bindings";
import { onProviderAccountStatusChange } from "./native";
import { readProviderDefaultsVersion } from "../provider-defaults/storage";
import { branchCache } from "../git/git-actions";
/** Quiet period that merges a burst of catalog or sign-in changes into one models reload. */
const MODELS_INVALIDATE_DEBOUNCE_MS = 250;
/** Well inside DESKTOP_BEAT_STALE_MS so a lapsed desktop snapshot reaches phones promptly. */
const DIRECTORY_AGING_CHECK_MS = 5_000;
export function createSubscriptionsRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "deviceProofGate"
    | "workspace"
    | "deviceHost"
    | "tasks"
    | "epics"
    | "automations"
    | "stewards"
    | "crews"
    | "hostNotes"
    | "projectsService"
    | "projectSessionList"
    | "projectSessionRows"
    | "pullRequestWatches"
    | "pullRequests"
    | "desktop"
    | "sessionRead"
    | "sessionService"
    | "conversationDelegation"
    | "signal"
    | "invalidateSessionSource"
    | "transfers"
    | "modelsService"
    | "catalogs"
    | "accountPlatform"
    | "attachmentOwnership"
    | "bindQuestionUpload"
  >,
) {
  const bulkTransfers = new HostBulkTransfers({
    environmentId: dependencies.engine.store.environmentId,
  });
  const transcriptImageGrants = new TranscriptImageGrants();
  const imagePreviews = new ImagePreviews(
    join(dirname(dependencies.engine.store.attachmentDir), "image-previews"),
  );
  const attachmentUploadGrants = new AttachmentUploadGrants();
  const previousTaskDelete = dependencies.tasks.onDelete;
  const taskDeleted: NonNullable<typeof dependencies.tasks.onDelete> = (task) => {
    for (const key of taskBulkDeleteKeys(task)) bulkTransfers.invalidate(key);
    previousTaskDelete?.(task);
  };
  dependencies.tasks.onDelete = taskDeleted;
  const previousEpicDelete = dependencies.epics.onDelete;
  const epicDeleted: NonNullable<typeof dependencies.epics.onDelete> = (epic) => {
    for (const key of epicBulkDeleteKeys(epic)) bulkTransfers.invalidate(key);
    previousEpicDelete?.(epic);
  };
  dependencies.epics.onDelete = epicDeleted;
  const previousAutomationDelete = dependencies.automations.onDelete;
  const automationDeleted: NonNullable<typeof dependencies.automations.onDelete> = (automation) => {
    for (const key of automationBulkDeleteKeys(automation)) bulkTransfers.invalidate(key);
    previousAutomationDelete?.(automation);
  };
  dependencies.automations.onDelete = automationDeleted;
  const previousStewardDelete = dependencies.stewards.onDelete;
  const stewardDeleted: NonNullable<typeof dependencies.stewards.onDelete> = (steward) => {
    for (const key of stewardBulkDeleteKeys(steward)) bulkTransfers.invalidate(key);
    previousStewardDelete?.(steward);
  };
  dependencies.stewards.onDelete = stewardDeleted;
  const previousCrewDefinitionDeleted = dependencies.crews.onDefinitionDeleted;
  const crewDefinitionDeleted: NonNullable<typeof dependencies.crews.onDefinitionDeleted> = (
    change,
  ) => {
    for (const key of crewDefinitionBulkDeleteKeys(change)) bulkTransfers.invalidate(key);
    return previousCrewDefinitionDeleted?.(change);
  };
  dependencies.crews.onDefinitionDeleted = crewDefinitionDeleted;
  const previousCrewAgentDeleted = dependencies.crews.onAgentDeleted;
  const crewAgentDeleted: NonNullable<typeof dependencies.crews.onAgentDeleted> = (change) => {
    for (const key of crewAgentBulkDeleteKeys(change)) bulkTransfers.invalidate(key);
    return previousCrewAgentDeleted?.(change);
  };
  dependencies.crews.onAgentDeleted = crewAgentDeleted;
  const previousCrewRunDeleted = dependencies.crews.onRunDeleted;
  const crewRunDeleted: NonNullable<typeof dependencies.crews.onRunDeleted> = (change) => {
    for (const key of crewRunBulkDeleteKeys(change)) bulkTransfers.invalidate(key);
    return previousCrewRunDeleted?.(change);
  };
  dependencies.crews.onRunDeleted = crewRunDeleted;
  dependencies.hostNotes.onDelete = (note) => {
    for (const key of noteBulkDeleteKeys(note)) bulkTransfers.invalidate(key);
  };
  const authenticateDevice = async (token: string) =>
    (await dependencies.engine.store.authenticated(token))
      ? createHash("sha256").update(token).digest("hex")
      : null;
  const bulkHandler = createHostBulkHandler({
    transfers: bulkTransfers,
    authenticate: authenticateDevice,
    proof: (request, token) => dependencies.deviceProofGate(request, token),
  });
  const transcriptImageHandler = createTranscriptImageHandler({
    grants: transcriptImageGrants,
    authenticate: authenticateDevice,
    sessionFor: (sessionId, principalId, authorized) =>
      dependencies.sessionService.attachmentView(sessionId, {
        principalId,
        authorized,
      }),
    proof: (request, token) => dependencies.deviceProofGate(request, token),
    projectFile: async (path, principalId) =>
      dependencies.workspace.streamSource(
        path,
        (await dependencies.engine.store.deviceAuthorityByHash(principalId))?.readAllFiles === true,
      ),
  });
  const attachmentUploadHandler = createAttachmentUploadHandler({
    grants: attachmentUploadGrants,
    store: dependencies.engine.store,
    authenticate: authenticateDevice,
    proof: (request, token) => dependencies.deviceProofGate(request, token),
    bindQuestionUpload: (principalId, params) =>
      dependencies.bindQuestionUpload(principalId, params),
    attachmentOwnership: dependencies.attachmentOwnership,
  });
  // Sender state of tail streams (newest page first, compact deltas), per principal and session.
  const streamDeltas = new StreamDeltaEncoder();
  // Sender state of project list streams opened with `delta`, per principal and project.
  const projectDeltas = new ProjectDeltaEncoder();
  const subscriptionHub = new HostSubscriptionHub({
    renewTransfer: (transferId) => bulkTransfers.renew(transferId),
    environmentId: dependencies.engine.store.environmentId,
    load: async (target, principalId, signal, context) =>
      await dependencies.engine.store.db.outsideScope(async () => {
        signal.throwIfAborted();
        if (target.kind === "deviceVideo") {
          let chunk;
          try {
            chunk = await dependencies.deviceHost.streams.read(
              target.deviceId,
              context.revision,
              { authorized: context.authorized },
              { signal },
            );
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("DEVICE_STREAM_UNSUPPORTED:"))
              return null;
            throw error;
          }
          signal.throwIfAborted();
          if (!chunk.base64 && context.revision === chunk.cursor)
            return { kind: "unchanged", revision: chunk.cursor };
          const baseline = chunk.reset || context.revision === undefined;
          const capture = normalizeJsonWire({ ...chunk });
          return {
            kind: baseline ? "snapshot" : "delta",
            revision: chunk.cursor,
            ...(baseline ? {} : { baseRevision: context.revision }),
            capture,
          };
        }
        pruneStreamVersions();
        const resource =
          target.kind === "session" || target.kind === "delegationMessages"
            ? `session:${target.sessionId}`
            : target.kind === "project"
              ? `project:${target.projectId}`
              : target.kind === "models"
                ? `models:${target.projectId ?? ""}`
                : target.kind === "pullRequests"
                  ? `pullRequests:${target.projectId}`
                  : "environment";
        const lease = bulkTransfers.begin(principalId, resource);
        try {
          let value: unknown;
          let revision: number | undefined;
          let baseRevision: number | undefined;
          let sourceEpoch: string | undefined;
          let kind: "snapshot" | "delta" = "snapshot";
          if (target.kind === "environment") {
            // Taken before the reads: an age-out during them still shows on the next tick.
            const freshClients = dependencies.desktop.live.freshDirectoryClients();
            // `projects` stays the legacy list; `directory` is the authoritative groups,
            // privacy proof and desktop-only entries (capability projects.directory.stream.v1).
            value = {
              projects: await dependencies.projectsService.list(),
              providerDefaultsVersion: await readProviderDefaultsVersion(dependencies.engine.store),
              directory: await withSessionLayouts(
                dependencies.engine.store,
                dependencies.desktop.live.projectDirectory(
                  await dependencies.engine.store.directoryProjects(),
                  dependencies.engine.store.environmentId,
                  dependencies.desktop.live.groupLock.access(principalId),
                ),
              ),
            };
            // Only a load that finished vouches for this age; a failed one keeps the timer retrying.
            directoryFreshClients = freshClients;
          } else if (target.kind === "models")
            // Same service and authority as `models.list`; `pending` shrinks as providers land.
            value = await dependencies.engine.store.db.withAuthorization(context.authorized, () =>
              dependencies.modelsService.list(
                { ...(target.projectId ? { projectId: target.projectId } : {}), progressive: true },
                { authorized: context.authorized, principalId, signal },
              ),
            );
          else if (target.kind === "delegationMessages") {
            value = await dependencies.engine.store.db.withAuthorization(
              context.authorized,
              async () => {
                const session = await dependencies.engine.store.withReadCancellation(signal, () =>
                  dependencies.engine.store.sessionStateMetadata(target.sessionId),
                );
                if (!session || !(await context.authorized())) return null;
                return dependencies.conversationDelegation.communication.messagesForSession(
                  target.sessionId,
                  session.projectId,
                );
              },
            );
            if (value === null) return null;
          } else if (target.kind === "project") {
            streamProjectVersions.set(
              target.projectId,
              dependencies.engine.store.projectVersion(target.projectId),
            );
            const current = await (target.rows
              ? dependencies.projectSessionRows(target.projectId, target.rows)
              : dependencies.projectSessionList(target.projectId));
            if (target.delta !== true) value = { etag: current.etag, sessions: current.list };
            else {
              signal.throwIfAborted();
              const read = projectDeltas.encode(
                projectStreamKey(principalId, target.projectId, target.rows),
                current,
                context.revision,
                context.forceSnapshot,
              );
              revision = read.revision;
              if (read.kind === "unchanged") return read;
              value = read.value;
              if (read.kind === "delta") {
                kind = "delta";
                baseRevision = read.base;
              }
            }
          } else if (target.kind === "pullRequests") {
            // The project's refresh ring: what changed, never the pull requests themselves.
            const project = await dependencies.engine.store
              .project(target.projectId)
              .catch(() => undefined);
            if (!project || !(await context.authorized())) return null;
            value = dependencies.pullRequests.refreshSnapshot(target.projectId);
          } else {
            if (
              !(await dependencies.engine.store.withReadCancellation(signal, () =>
                dependencies.engine.store.sessionStateMetadata(target.sessionId),
              ))
            )
              return null;
            const projectRow = await dependencies.sessionRead(signal, () =>
              dependencies.engine.store.db
                .prepare("SELECT project_id FROM session_state WHERE id=?")
                .get(target.sessionId),
            );
            const projectId = projectRow ? String(projectRow.project_id) : undefined;
            streamSessionVersions.set(
              target.sessionId,
              dependencies.engine.store.versions.session(target.sessionId, false),
            );
            if (projectId) {
              streamProjects.set(target.sessionId, projectId);
              if (!streamProjectScopes.has(projectId))
                streamProjectScopes.set(
                  projectId,
                  dependencies.engine.store.versions.scope(projectId, false),
                );
              if (!streamProjectVersions.has(projectId))
                streamProjectVersions.set(
                  projectId,
                  dependencies.engine.store.projectVersion(projectId),
                );
            }
            const rewindKept = target.tail === true && target.rewindKept === true;
            const tailKey =
              target.tail === true
                ? tailStreamKey(principalId, target.sessionId, rewindKept)
                : undefined;
            // An incremental read of a windowed tail stream keeps the window's first block.
            const windowStart =
              tailKey && !context.forceSnapshot
                ? streamDeltas.windowStart(tailKey, context.revision)
                : undefined;
            const read = await dependencies.engine.store.db.withAuthorization(
              context.authorized,
              () =>
                dependencies.sessionService.stream(
                  {
                    sessionId: target.sessionId,
                    revision: context.revision,
                    sourceEpoch: context.sourceEpoch,
                    ...(tailKey ? { tail: true } : {}),
                    ...(windowStart ? { partial: true, loadedBlockIds: [windowStart] } : {}),
                  },
                  { authorized: context.authorized, signal },
                ),
            );
            const sync =
              tailKey && read.kind !== "unchanged"
                ? streamDeltas.encode(tailKey, read, rewindKept)
                : read;
            sourceEpoch = sync.kind === "unchanged" ? sync.sourceEpoch : sync.value.sourceEpoch;
            if (sync.kind === "unchanged")
              return {
                kind: "unchanged" as const,
                revision: sync.revision,
                sourceEpoch: sync.sourceEpoch,
              };
            if (sync.kind === "delta") {
              value = sync;
              kind = "delta";
              baseRevision = sync.base;
            } else value = sync.value;
            revision = sync.value.revision;
          }
          signal.throwIfAborted();
          // The bulk size decision and the hub's fingerprint reuse the captured JSON without
          // parsing it back into objects on the inline path.
          const initial = normalizeJsonWire(value);
          const capture = bulkTransfers.encodeNormalizedCapture(
            lease,
            initial,
            WS_LIMITS.streamChunkBytes - 1024,
          );
          return {
            kind,
            revision,
            baseRevision,
            ...(sourceEpoch ? { sourceEpoch } : {}),
            capture,
          };
        } finally {
          bulkTransfers.release(lease);
        }
      }),
  });
  // The desktop snapshots the last environment load counted; undefined until one succeeds.
  let directoryFreshClients: string | undefined;
  const streamProjects = new Map<string, string>();
  const streamProjectVersions = new Map<string, number>();
  // Session streams refresh from their own save counter, or when an unattributed
  // change hit their project; a sibling's streaming save does neither.
  const streamProjectScopes = new Map<string, number>();
  const streamSessionVersions = new Map<string, number>();
  const pruneStreamVersions = () => {
    const targets = subscriptionHub.targets();
    const sessions = new Set(
      targets.flatMap((target) => (target.kind === "session" ? [target.sessionId] : [])),
    );
    streamDeltas.retain((key) => sessions.has(tailStreamSessionId(key)));
    const deltaProjects = new Set(
      targets.flatMap((target) =>
        target.kind === "project" && target.delta === true ? [target.projectId] : [],
      ),
    );
    projectDeltas.retain((key) => deltaProjects.has(projectStreamProjectId(key)));
    for (const id of streamProjects.keys()) if (!sessions.has(id)) streamProjects.delete(id);
    for (const id of streamSessionVersions.keys())
      if (!sessions.has(id)) streamSessionVersions.delete(id);
    const projects = new Set([
      ...targets.flatMap((target) => (target.kind === "project" ? [target.projectId] : [])),
      ...streamProjects.values(),
    ]);
    for (const id of streamProjectVersions.keys())
      if (!projects.has(id)) streamProjectVersions.delete(id);
    for (const id of streamProjectScopes.keys())
      if (!projects.has(id)) streamProjectScopes.delete(id);
  };
  /** Session streams whose own save counter, or whose project scope, moved since their last load. */
  const wakeSessionStreams = () => {
    for (const [projectId, scope] of streamProjectScopes) {
      const current = dependencies.engine.store.versions.scope(projectId, false);
      if (current === scope) continue;
      streamProjectScopes.set(projectId, current);
      for (const [sessionId, project] of streamProjects)
        if (project === projectId) subscriptionHub.invalidate({ kind: "session", sessionId });
    }
    for (const [sessionId, version] of streamSessionVersions) {
      const current = dependencies.engine.store.versions.session(sessionId, false);
      if (current === version) continue;
      streamSessionVersions.set(sessionId, current);
      subscriptionHub.invalidate({ kind: "session", sessionId });
    }
  };
  let projectRegistryVersion = dependencies.engine.store.projectRegistryVersion;
  const unsubscribeStoreChanges = dependencies.engine.store.subscribeChanges(() => {
    const registryVersion = dependencies.engine.store.projectRegistryVersion;
    if (registryVersion !== projectRegistryVersion) {
      projectRegistryVersion = registryVersion;
      subscriptionHub.invalidate({ kind: "environment" });
    }
    for (const [projectId, version] of streamProjectVersions) {
      const current = dependencies.engine.store.projectVersion(projectId);
      if (current === version) continue;
      streamProjectVersions.set(projectId, current);
      subscriptionHub.invalidate({ kind: "project", projectId });
    }
    wakeSessionStreams();
  });
  // A streamed-text save changes memory, not SQL: its streams must not wait for the checkpoint.
  const unsubscribeLiveChanges = dependencies.engine.store.subscribeLiveChanges(wakeSessionStreams);
  // The desktop project directory lives outside the store: a rail change arrives in a
  // heartbeat and a stale heartbeat only ages out, so neither is a store commit.
  const refreshDirectoryStreams = () => subscriptionHub.invalidate({ kind: "environment" });
  const unsubscribeLayouts = subscribeLayoutChanges(
    dependencies.engine.store,
    refreshDirectoryStreams,
  );
  const previousDirectoryChange = dependencies.desktop.live.onDirectoryChange;
  dependencies.desktop.live.onDirectoryChange = () => {
    previousDirectoryChange?.();
    refreshDirectoryStreams();
  };
  const agingTimer = setInterval(() => {
    // Retired streams drop their version entries here, not only when another stream loads.
    pruneStreamVersions();
    if (!subscriptionHub.targets().some((target) => target.kind === "environment")) return;
    // Reload only when a desktop snapshot crossed the stale threshold since the last load;
    // an unset age (no load finished yet) keeps refreshing, as before.
    if (dependencies.desktop.live.freshDirectoryClients() !== directoryFreshClients)
      refreshDirectoryStreams();
  }, DIRECTORY_AGING_CHECK_MS);
  agingTimer.unref();
  // A paired device reported a draft written or sent: project lists mark those rows.
  const drafts = dependencies.accountPlatform?.drafts;
  if (drafts) {
    const previousDraftChange = drafts.onChange;
    drafts.onChange = () => {
      previousDraftChange?.();
      for (const projectId of streamProjectVersions.keys())
        subscriptionHub.invalidate({ kind: "project", projectId });
    };
  }
  const unsubscribeDelegationMessages =
    dependencies.conversationDelegation.communication.subscribeMessageChanges((sessionId) => {
      subscriptionHub.invalidate({ kind: "delegationMessages", sessionId });
    });
  const refreshProjectStreams = () => {
    for (const target of subscriptionHub.targets())
      if (target.kind === "project") subscriptionHub.invalidate(target);
  };
  // Settling is not a session save: a stream of the active rows learns of it here.
  const lifecycleStore = dependencies.accountPlatform?.lifecycleStore;
  if (lifecycleStore) lifecycleStore.onSettledChange = refreshProjectStreams;
  const previousWatchChange = dependencies.pullRequestWatches.onChange;
  dependencies.pullRequestWatches.onChange = () => {
    previousWatchChange?.();
    refreshProjectStreams();
  };
  const previousPullRequestRefresh = dependencies.pullRequests.onRefresh;
  dependencies.pullRequests.onRefresh = (projectId) => {
    previousPullRequestRefresh?.(projectId);
    subscriptionHub.invalidate({ kind: "pullRequests", projectId });
  };
  const unsubscribeBranchChanges = branchCache.subscribeInvalidation(refreshProjectStreams);
  const unsubscribeChanges = () => {
    unsubscribeStoreChanges();
    unsubscribeLayouts();
    unsubscribeMutationTopics();
    unsubscribeLiveChanges();
    unsubscribeDelegationMessages();
    unsubscribeBranchChanges();
    if (lifecycleStore) lifecycleStore.onSettledChange = undefined;
    dependencies.pullRequestWatches.onChange = previousWatchChange;
    dependencies.pullRequests.onRefresh = previousPullRequestRefresh;
    clearInterval(agingTimer);
    clearTimeout(modelsTimer);
    modelsTimer = undefined;
    unsubscribeAccountStatus();
    dependencies.catalogs.onChange = undefined;
    dependencies.desktop.live.onDirectoryChange = previousDirectoryChange;
  };
  const httpTokenHashes = new WeakMap<object, { token: string; hash: string }>();
  const heldPolls = new Map<{ revoked: boolean }, string>();
  const unsubscribeAuthorization = dependencies.engine.store.subscribeAuthorizationChanges(() => {
    for (const [state, token] of heldPolls)
      void dependencies.engine.store.authenticated(token).then(
        (valid) => {
          state.revoked = !valid;
          if (!valid) dependencies.signal.notify();
        },
        () => {
          state.revoked = true;
          dependencies.signal.notify();
        },
      );
  });
  const unsubscribeAuthority = dependencies.engine.store.subscribeAuthorityChanges((change) => {
    dependencies.invalidateSessionSource(change.sessionId);
    bulkTransfers.invalidate(`session:${change.sessionId}`);
    transcriptImageGrants.invalidateSession(change.sessionId);
    dependencies.transfers.forget(change.sessionId);
    subscriptionHub.resnapshot({ kind: "session", sessionId: change.sessionId });
    subscriptionHub.resnapshot({ kind: "delegationMessages", sessionId: change.sessionId });
    if (change.projectId) {
      bulkTransfers.invalidate(`project:${change.projectId}`);
      subscriptionHub.resnapshot({ kind: "project", projectId: change.projectId });
    }
  });
  // Discovery lands provider by provider and sign-in probes finish in bursts, so a short
  // trailing debounce keeps the hub at one reload per burst.
  let modelsTimer: ReturnType<typeof setTimeout> | undefined;
  const invalidateModelCatalog = () => {
    if (modelsTimer) return;
    modelsTimer = setTimeout(() => {
      modelsTimer = undefined;
      for (const target of subscriptionHub.targets())
        if (target.kind === "models") subscriptionHub.invalidate(target);
    }, MODELS_INVALIDATE_DEBOUNCE_MS);
    modelsTimer.unref();
  };
  dependencies.catalogs.onChange = invalidateModelCatalog;
  const unsubscribeAccountStatus = onProviderAccountStatusChange(invalidateModelCatalog);
  const unsubscribeMutationTopics = dependencies.engine.store.db.subscribeMutationTopics(
    (topics) => {
      const projectsChanged = topics.has("projects");
      if (projectsChanged || topics.has("providerDefaults")) refreshDirectoryStreams();
      if (projectsChanged || topics.has("models")) invalidateModelCatalog();
      const sessionsChanged = topics.has("sessionStorage");
      if (projectsChanged || sessionsChanged || topics.has("crewRuns")) refreshProjectStreams();
      if (sessionsChanged) {
        for (const target of subscriptionHub.targets())
          if (target.kind === "session") subscriptionHub.invalidate(target);
      }
    },
  );
  const invalidateSessionCopies = (sessionId: string, projectId: string) => {
    subscriptionHub.forget({ kind: "session", sessionId });
    subscriptionHub.forget({ kind: "delegationMessages", sessionId });
    bulkTransfers.invalidate(`session:${sessionId}`);
    transcriptImageGrants.invalidateSession(sessionId);
    dependencies.transfers.forget(sessionId);
    bulkTransfers.invalidate(`project:${projectId}`);
    subscriptionHub.resnapshot({ kind: "project", projectId });
  };
  return {
    bulkTransfers,
    transcriptImageGrants,
    imagePreviews,
    attachmentUploadGrants,
    previousTaskDelete,
    taskDeleted,
    previousEpicDelete,
    epicDeleted,
    previousAutomationDelete,
    automationDeleted,
    previousStewardDelete,
    stewardDeleted,
    previousCrewDefinitionDeleted,
    crewDefinitionDeleted,
    previousCrewAgentDeleted,
    crewAgentDeleted,
    previousCrewRunDeleted,
    crewRunDeleted,
    authenticateDevice,
    bulkHandler,
    transcriptImageHandler,
    attachmentUploadHandler,
    subscriptionHub,
    streamProjects,
    streamProjectVersions,
    streamProjectScopes,
    streamSessionVersions,
    pruneStreamVersions,
    unsubscribeChanges,
    httpTokenHashes,
    heldPolls,
    unsubscribeAuthorization,
    unsubscribeAuthority,
    invalidateSessionCopies,
    invalidateModelCatalog,
  };
}
