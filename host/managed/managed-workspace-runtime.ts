import { isSameProject } from "../domains/projects/work-visibility";
import { WorkspaceBootstrapReceipts } from "../workspaces/workspace-bootstrap-receipts";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import {
  canonicalWorkspaceDirectory,
  canonicalWorkspaceEntry,
  workspacePathKey,
} from "../workspaces/workspace-paths";
import type { HostEngine, ManagedTurnHistoryAdapter } from "../engine";
import type { HostStore } from "../store";
import type { ManagedWorkspace, WorkspaceActivity } from "../workspaces/workspace-contracts";
import type { WorkspaceOwnerAuthorization } from "../workspaces/workspace-service-contracts";
import { createManagedWorkspaceRegistry } from "./managed-workspaces";
import { createPreparedWorkspaces, type PreparedWorkspaces } from "./prepared-workspaces";
import { createWorkspacePolicyResolver } from "../workspaces/workspace-policy";
import { createWorkspaceFeatureClaims } from "./feature-claims";
import {
  createExecutionActivityReservations,
  createWorkspaceRemovalService,
  retentionSourceClean,
  type WorkspaceCleanupDependencies,
} from "../workspace-cleanup";
import {
  createWorkspaceRetentionScheduler,
  measureWorkspaceStorage,
  workspaceRetentionEligibility,
} from "../workspaces/workspace-retention";
import { deleteStaleFetchRefs, managedWorkspaceRoot } from "../git/git-worktrees";
import { hostGitRepositoryKey } from "../git/git-mutations";
import { setManagedBranchRegistry } from "../git/git-actions";
import { GitTurnHistory, gitText } from "../git/turn-git-history";
import { HostBranchDeliveryService } from "../git/branch-delivery";
import { GhRuntime } from "../git/gh-runtime";
import { WorkspaceBootstrapService } from "../workspaces/workspace-bootstrap";
import { createManagedNativeTurns } from "./managed-native-turns";
import { createManagedNativeRewind } from "./managed-native-rewind";
import { createManagedNativeActivity } from "./managed-native-activity";
import { removeRetiredNativeBufferFiles } from "../storage/retired-native-buffer-cleanup";
import { createExactGitRewindPolicy } from "../git/exact-git-rewind";

export { workspacePathKey } from "../workspaces/workspace-paths";
export const inManagedWorkspace = (path: string, root: string) =>
  workspacePathKey(path) === workspacePathKey(root) ||
  workspacePathKey(path).startsWith(`${workspacePathKey(root)}${sep}`);

/** A creation that never reached Git waits this long for its owner, then boot closes it. */
const BLOCKED_CREATION_KEPT_MS = 7 * 24 * 60 * 60_000;

/** One execution-host graph. Construct before exposing transports; recover before starts. */
export function createManagedWorkspaceRuntime(
  store: HostStore,
  engine: HostEngine,
  options: {
    probe?(workspace: ManagedWorkspace): Promise<WorkspaceActivity[]>;
    withRemovalLease?: WorkspaceCleanupDependencies["withRemovalLease"];
    unsavedEditors?: WorkspaceCleanupDependencies["unsavedEditors"];
    deferRemovalRecovery?(operationId: string): void;
    retryDeferredRemovals?(): Promise<void>;
    artifactPending?(workspaceId: string, completedDeliveryOperationId?: string): Promise<boolean>;
    canReconcileActivity?(activity: WorkspaceActivity): Promise<boolean>;
    afterNativeReceiptSaved?(): Promise<void>;
  } = {},
) {
  const root = join(dirname(store.attachmentDir), "managed-workspaces");
  const exactGitRewind = createExactGitRewindPolicy(root);
  const policy = createWorkspacePolicyResolver(store);
  setManagedBranchRegistry(async (cwd, branchRef) =>
    (await store.managedWorkspaces({ repositoryId: await hostGitRepositoryKey(cwd) })).some(
      (workspace) => workspace.branchRef === branchRef,
    ),
  );
  let started = false;
  const startupRecovery = new AsyncLocalStorage<boolean>();
  const authorities = new Set<WorkspaceOwnerAuthorization>();
  const physicalFences = new WeakMap<WorkspaceOwnerAuthorization, () => boolean>();
  const authorized = (owner: WorkspaceOwnerAuthorization) => authorities.has(owner);
  const get = async (workspaceId: string) => {
    const workspace = await store.managedWorkspace(workspaceId);
    if (!workspace || workspace.environmentId !== store.environmentId)
      throw new Error("Managed workspace is unavailable on this execution host");
    await store.project(workspace.projectId);
    return { ...workspace, path: await canonicalWorkspaceEntry(workspace.path) };
  };
  const listRaw = async (): Promise<ManagedWorkspace[]> =>
    store.db.readScope(async () => {
      const [projects, workspaces] = await Promise.all([
        store.projects(),
        store.managedWorkspaces({ environmentId: store.environmentId }),
      ]);
      const byProject = new Map<string, ManagedWorkspace[]>();
      for (const workspace of workspaces) {
        const group = byProject.get(workspace.projectId);
        if (group) group.push(workspace);
        else byProject.set(workspace.projectId, [workspace]);
      }
      const ordered: ManagedWorkspace[] = [];
      for (const project of projects) {
        const group = byProject.get(project.id);
        if (group) ordered.push(...group);
      }
      return ordered;
    });
  const list = async () =>
    Promise.all(
      (await listRaw()).map(async (workspace) => {
        try {
          return { ...workspace, path: await canonicalWorkspaceEntry(workspace.path) };
        } catch {
          // Keep unavailable rows visible for recovery. A targeted operation
          // must validate its own entry without blocking unrelated workspaces.
          return workspace;
        }
      }),
    );
  const probe = async (workspaceId: string) =>
    (await options.probe?.(await get(workspaceId))) ?? [];
  const pending = async (workspaceId: string, except?: string) => {
    const candidate = except ? await store.workspaceOperation(except) : null;
    const completedDelivery =
      candidate?.workspaceId === workspaceId &&
      candidate.kind === "delivery" &&
      candidate.phase === "complete" &&
      candidate.merge
        ? candidate
        : undefined;
    return (
      (await store.workspaceHasPendingOperations(workspaceId, except)) ||
      (await options.artifactPending?.(workspaceId, completedDelivery?.id)) === true
    );
  };
  const activity = createExecutionActivityReservations({
    get,
    probe,
    pending,
    persistence: store.workspaceActivityPersistence(),
    operation: (id) => store.workspaceOperation(id),
    canReconcileActivity: (entry) =>
      options.canReconcileActivity?.(entry) ?? Promise.resolve(false),
  });
  const assertWritable = async (workspaceId: string, deliveryRecoveryOperationId?: string) => {
    if (!started && !startupRecovery.getStore())
      throw new Error("Managed workspace startup recovery is pending");
    if (deliveryRecoveryOperationId) {
      const operations = await registry.listOperations(workspaceId);
      const recovering = operations.find(
        (operation) =>
          operation.id === deliveryRecoveryOperationId && operation.kind === "delivery",
      );
      if (
        !recovering ||
        operations.some(
          (operation) =>
            operation.id !== deliveryRecoveryOperationId &&
            (operation.phase !== "complete" ||
              (operation.kind === "rewind" && !(operation as { finalized?: boolean }).finalized)),
        )
      )
        throw new Error("Another workspace recovery is pending; reconcile before writing");
    } else if (await exactGitRewind.enabled()) await rewind.assertWritable(workspaceId);
    else if (
      (await registry.listOperations(workspaceId)).some(
        (operation) => operation.kind !== "rewind" && operation.phase !== "complete",
      )
    )
      throw new Error("Workspace recovery is pending; reconcile before writing");
    if (
      startupRecovery.getStore() &&
      (await activity.list(workspaceId)).some((entry) => entry.ownerId.startsWith("native-turn:"))
    )
      throw new Error(
        "Native execution must reconcile before host startup can settle this session",
      );
  };
  const storageStatus = async (request: { projectId: string; environmentId: string }) => {
    if (request.environmentId !== store.environmentId) throw new Error("Wrong execution host");
    const project = await store.project(request.projectId);
    const currentPolicy = (await policy.resolve(request)).policy;
    const storageRoot = await managedWorkspaceRoot(project.cwd, currentPolicy.root);
    await mkdir(storageRoot, { recursive: true });
    const workspaces = (await list()).filter(
      (workspace) =>
        workspace.directoryState === "present" && inManagedWorkspace(workspace.path, storageRoot),
    );
    return measureWorkspaceStorage({
      root: storageRoot,
      workspaces,
      recoveryRoots: [root],
      disk: currentPolicy.disk,
    });
  };
  const registry = createManagedWorkspaceRegistry(store, policy, {
    assertWritable,
    authorizeOwner: async (owner) => authorized(owner),
    isActive: async (workspace) => (await activity.list(workspace.id)).length > 0,
    // The owning session's own provider activity (its running first turn and branch-naming
    // job) must not block the rename that turn itself asks for.
    isActiveForRename: async (workspace) =>
      (await activity.list(workspace.id)).some(
        (entry) => !(entry.kind === "provider" && entry.ownerId === workspace.owner.id),
      ),
    canRetireMissing: async (workspace) =>
      (await activity.list(workspace.id)).every((entry) => entry.kind === "editor"),
    verifyReservation: (request) => activity.verifyReservation(request),
    beforeMaterialize: async (workspace) => {
      // Creation journals themselves are pending here; do not re-enter the writer fence.
      let status = await storageStatus(workspace);
      if (status.materialization === "paused") {
        const reclaimed = await retention
          .onStoragePressure()
          .catch(() => ({ removed: [], blocked: [] }));
        if (reclaimed.removed.length > 0) status = await storageStatus(workspace);
      }
      if (status.materialization !== "allowed") {
        const reason =
          status.materialization === "paused"
            ? status.materializedBytes !== null && status.materializedBytes > status.budgetBytes
              ? "workspace directory quota exceeded"
              : "minimum free disk space not met"
            : status.materializedBytes === null
              ? "workspace directory size could not be measured; check workspace paths, links, and read permissions"
              : status.freeBytes === null
                ? "free disk space could not be measured"
                : "workspace storage policy could not be verified";
        throw new Error(`Workspace storage admission is ${status.materialization}: ${reason}`);
      }
    },
  });
  const workspace = async (workspaceId: string) => {
    const value = await get(workspaceId);
    if (value.directoryState !== "present")
      throw new Error("Workspace directory is unavailable; resume it first");
    const project = await store.project(value.projectId);
    if (
      (await hostGitRepositoryKey(project.cwd)) !== value.repositoryId ||
      (await hostGitRepositoryKey(value.path)) !== value.repositoryId
    )
      throw new Error("Managed repository identity changed");
    const registrations = await gitText(project.cwd, ["worktree", "list", "--porcelain", "-z"]);
    const registered = registrations.split("\0\0").some((record) => {
      const fields = record.split("\0");
      return (
        fields.some(
          (field) =>
            field.startsWith("worktree ") &&
            workspacePathKey(field.slice(9)) === workspacePathKey(value.path),
        ) &&
        fields.includes(`branch ${value.branchRef}`) &&
        !fields.some((field) => field.startsWith("locked"))
      );
    });
    if (!registered) throw new Error("Owned Git worktree registration changed");
    return value;
  };
  const history = new GitTurnHistory({ root, workspace });
  const nativeActivity = createManagedNativeActivity({
    exactGitRewindEnabled: exactGitRewind.enabled,
    root,
    workspace,
    listWorkspaces: list,
    activity,
    assertWritable,
    authorize: async (owner) => authorized(owner),
  });
  const nativeTurns = createManagedNativeTurns({
    exactGitRewindEnabled: exactGitRewind.enabled,
    workspace,
    history,
    activity,
    assertWritable,
    authorize: async (owner) => authorized(owner),
  });
  const nativeRewind = createManagedNativeRewind({
    assertAuthority: async (sessionId, generation) => {
      await store.assertAuthority(sessionId, generation);
    },
    root,
    history,
    registry,
    activity,
    conversation: engine.conversationRewindAdapter(join(root, "transcripts")),
    authorize: async (owner) => authorized(owner),
    isHostSession: async (id) => !!(await store.sessionAuthority(id)),
    afterReceiptSaved: options.afterNativeReceiptSaved,
  });
  const rewind = nativeRewind.service;
  const delivery = new HostBranchDeliveryService({
    physicalFence: (owner) => {
      if (!authorized(owner) || physicalFences.get(owner)?.() === false)
        throw new Error("Automatic delivery authorization expired before Git mutation.");
    },
    registry,
    reservations: activity,
    gh: new GhRuntime(dirname(store.attachmentDir)),
    targetDirectory: async (value) => {
      const target = (value as ManagedWorkspace & { targetDirectory?: string }).targetDirectory;
      return target ?? (await store.project(value.projectId)).cwd;
    },
    authorize: async (owner) => {
      await store.db.checkAuthorization();
      if (!authorized(owner)) throw new Error("Authenticated owner approval required");
    },
  });
  const currentPolicy = async (value: ManagedWorkspace) => (await policy.resolve(value)).policy;
  const preparedWorkspaces = createPreparedWorkspaces({
    store,
    removable: async (value) =>
      workspaceRetentionEligibility(value, await currentPolicy(value), Date.now(), true).eligible,
    clean: (value) => retentionSourceClean(value.path),
    inside: inManagedWorkspace,
    // The marker is saved, so a later retention pass finds it too. Nothing waits for this one.
    onReleased: (id) => void retention.onLifecycle(id).catch(() => {}),
  });
  const removal = createWorkspaceRemovalService({
    assertAuthorized: () => store.db.checkAuthorization(),
    withRemovalLease: options.withRemovalLease,
    unsavedEditors: options.unsavedEditors,
    recoveryBookkeeping: (work) => store.db.runRecoveryBookkeeping(work),
    registry,
    reservations: activity,
    siblings: (value) => store.workspaceSiblings({ workspaceId: value.id, committedOnly: true }),
    location: async (value) => ({
      projectCwd: (await store.project(value.projectId)).cwd,
      managedRoot: dirname(value.path),
      archiveRoot: join(root, "recovery", value.id),
    }),
    storageStatus,
    retentionEligible: async (value) =>
      workspaceRetentionEligibility(
        value,
        await currentPolicy(value),
        Date.now(),
        await preparedWorkspaces.unused(value),
      ).eligible,
    authorize: async (owner) => authorized(owner),
  });
  const retention = createWorkspaceRetentionScheduler({
    list,
    get,
    policy: currentPolicy,
    removal,
    sourceClean: (workspace) => retentionSourceClean(workspace.path),
    unused: preparedWorkspaces.unused,
    retryDeferredRemovals: options.retryDeferredRemovals,
    onError: () => console.warn("Managed workspace retention is pending"),
  });
  for (const action of ["finish", "close"] as const) {
    const transition = registry[action].bind(registry);
    registry[action] = async (request) => {
      const result = await transition(request);
      // The transition is committed. Cleanup queues behind other retention passes (Git status,
      // directory deletion), so waiting here would push the caller past its request deadline.
      void retention.onLifecycle(result.id).catch(() => {});
      return result;
    };
  }
  const bootstrap = new WorkspaceBootstrapService({
    receipts: new WorkspaceBootstrapReceipts(store),
    resolveWorkspace: async (id) => {
      await assertWritable(id);
      return (await workspace(id)).path;
    },
  });
  const turnHistory: ManagedTurnHistoryAdapter & Pick<PreparedWorkspaces, "releasePrepared"> = {
    releasePrepared: preparedWorkspaces.releasePrepared,
    exactGitRewindEnabled: exactGitRewind.enabled,
    history,
    assertWritable,
    workspaceForSession: async (value) => {
      const id = value.session.workspaceId;
      if (!id) {
        const [cwd, registered] = await Promise.all([
          canonicalWorkspaceDirectory(value.session.worktreeCwd ?? value.session.cwd),
          listRaw(),
        ]);
        const registeredPaths = await Promise.all(
          registered.map((item) => canonicalWorkspaceDirectory(item.path).catch(() => item.path)),
        );
        for (const registeredPath of registeredPaths) {
          if (inManagedWorkspace(cwd, registeredPath))
            throw new Error(
              "This managed directory requires its authoritative workspace identity; create a separate managed workspace",
            );
        }
        return null;
      }
      const registered = await workspace(id);
      if (
        registered.projectId !== value.projectId ||
        (registered.owner.kind === "session" && registered.owner.id !== value.session.id) ||
        !value.session.worktreeCwd ||
        workspacePathKey(await canonicalWorkspaceEntry(value.session.worktreeCwd)) !==
          workspacePathKey(registered.path)
      )
        throw new Error("Session managed workspace identity changed");
      return { workspaceId: id, path: registered.path };
    },
    renameBranch: (request) => registry.renameBranch(request),
    prepareWorkspaceForCreate: async (request) => {
      const resolved = await policy.resolve({
        projectId: request.projectId,
        environmentId: store.environmentId,
        ...(request.workspaceMode ? { choice: { defaultMode: request.workspaceMode } } : {}),
      });
      if (resolved.policy.defaultMode === "current") return null;
      if (!started && !startupRecovery.getStore())
        throw new Error("Managed workspace startup recovery is pending");
      const prepared = await registry.prepare({
        projectId: request.projectId,
        environmentId: store.environmentId,
        owner: { kind: "session", id: request.sessionId },
        idempotencyKey: request.idempotencyKey,
        slug: "session",
        choice: { defaultMode: "worktree" },
      });
      return { workspaceId: prepared.workspace.id };
    },
    workspaceForCreate: async (request) => {
      await preparedWorkspaces.assertAvailable(request.workspaceId);
      if (await exactGitRewind.enabled()) await assertWritable(request.workspaceId);
      const value = await workspace(request.workspaceId);
      if (value.owner.kind === "session" && (await nativeRewind.isNativeSession(value.owner.id)))
        throw new Error("This workspace already belongs to a native transcript");
      if (
        !(await isSameProject(store, value.projectId, request.projectId)) ||
        (request.worktreeCwd &&
          workspacePathKey(await canonicalWorkspaceEntry(request.worktreeCwd)) !==
            workspacePathKey(value.path))
      )
        throw new Error("Session workspace belongs to another project or path");
      return {
        workspaceId: value.id,
        path: value.path,
        branchRef: value.branchRef,
        revision: value.revision,
        sessionId: value.owner.kind === "session" ? value.owner.id : undefined,
      };
    },
    prepareContextualWorkspace: async (request) => {
      const resolved = await policy.resolve({
        projectId: request.source.projectId,
        environmentId: store.environmentId,
      });
      if (resolved.policy.defaultMode === "current")
        return {
          workspaceMode: "current" as const,
          // A managed source's owned directory cannot become an unowned writer.
          path: request.source.session.workspaceId
            ? (await store.project(request.source.projectId)).cwd
            : (request.source.session.worktreeCwd ?? request.source.session.cwd),
        };
      if (!started && !startupRecovery.getStore())
        throw new Error("Managed workspace startup recovery is pending");
      const source = request.source.session.workspaceId
        ? await workspace(request.source.session.workspaceId)
        : undefined;
      if (source && (await exactGitRewind.enabled())) await assertWritable(source.id);
      const baseRef =
        source?.branchRef ??
        (
          await gitText(request.source.session.worktreeCwd ?? request.source.session.cwd, [
            "rev-parse",
            "HEAD",
          ])
        ).trim();
      const prepared = await registry.prepare({
        projectId: request.source.projectId,
        environmentId: store.environmentId,
        owner: { kind: "session", id: request.sessionId },
        idempotencyKey: request.idempotencyKey,
        slug: request.source.session.title ?? "context",
        baseRef,
        choice: { defaultMode: "worktree" },
      });
      return { workspaceId: prepared.workspace.id };
    },
    startActivity: async (value, kind) => {
      const id = value.session.workspaceId;
      if (!id || !(await exactGitRewind.enabled())) return async () => {};
      await assertWritable(id);
      const hasNativeWriter = async () =>
        (await activity.list(id)).some(
          (entry) => entry.kind === "provider" && entry.ownerId.startsWith("native-turn:"),
        );
      if (await hasNativeWriter())
        throw new Error("A native provider is already executing in this workspace");
      const entry = await activity.start({ workspaceId: id, kind, ownerId: value.session.id });
      if (await hasNativeWriter()) {
        await activity.stop(entry.id);
        throw new Error("A native provider is already executing in this workspace");
      }
      return async () => {
        await activity.stop(entry.id);
        await registry.touchActivity(id);
      };
    },
  };
  engine.setManagedTurnHistoryAdapter(turnHistory);
  return {
    /** Which workspace a conversation has, and where a new one made from it works. */
    turnHistory,
    exactGitRewind,
    registry,
    policy,
    activity,
    history,
    rewind,
    delivery,
    removal,
    retention,
    bootstrap,
    nativeTurns,
    nativeRewind,
    nativeActivity,
    claims: createWorkspaceFeatureClaims(store),
    workspace,
    get,
    list,
    assertWritable,
    abandonUnmaterializedCreate: registry.abandonUnmaterializedCreate,
    storageStatus,
    /** Proof is issued only inside an already-authenticated owner transport scope. */
    async withOwner<T>(
      ownerId: string,
      action: (owner: WorkspaceOwnerAuthorization) => Promise<T>,
      physicalFence?: () => boolean,
    ) {
      const owner = {
        ownerId: createHash("sha256").update(ownerId).digest("hex"),
        authorizationId: randomUUID(),
      };
      authorities.add(owner);
      if (physicalFence) physicalFences.set(owner, physicalFence);
      try {
        return await action(owner);
      } finally {
        authorities.delete(owner);
        physicalFences.delete(owner);
      }
    },
    services: {
      registry,
      activity,
      removal,
      delivery,
      retention,
      environmentId: store.environmentId,
      retargetWorkspace: async (
        request: Parameters<typeof registry.retarget>[0],
        owner: WorkspaceOwnerAuthorization,
      ) => {
        if (!authorized(owner)) throw new Error("Authenticated owner approval required");
        return registry.retarget(request, owner);
      },
    },
    /** `step` times each named step; boot passes a phase timer, other callers run plain. */
    async recover(
      reconcileDelivery?: (workspaceId: string) => Promise<unknown>,
      step: <T>(name: string, work: () => Promise<T>) => Promise<T> = (_name, work) => work(),
    ) {
      const initialStartup = !started;
      // Settle only unfenced prior Host turns. The AsyncLocal scope admits startup
      // normalization without exposing managed writes to any transport or caller.
      if (initialStartup)
        await step("startup-turns", () =>
          startupRecovery.run(true, () => engine.recoverManagedStartup()),
        );
      await step("activities", async () => {
        for (const operation of await registry.listOperations())
          if (
            operation.phase !== "complete" ||
            (operation.kind === "rewind" && !(operation as { finalized?: boolean }).finalized)
          )
            await activity.reconcilePreviousActivities({
              workspaceId: operation.workspaceId,
              operationId: operation.id,
            });
        const reconciled = await activity.reconcilePreviousActivities();
        for (const blocked of reconciled.blocked)
          console.warn(
            `Workspace activity ${blocked.activityId} from a previous Host run was kept: ${blocked.reason}`,
          );
      });
      const results = await step("rewind", async () =>
        (await exactGitRewind.enabled()) ? await rewind.recoverPending() : [],
      );
      if (initialStartup)
        await step("fetch-refs", async () => {
          // Best effort and isolated per repository: a crash can leave fetch landing refs behind.
          const repositories = new Set<string>();
          const [projects, siblingRepos] = await Promise.all([
            store.projects(),
            store.committedSiblingRepositories(),
          ]);
          for (const project of projects) repositories.add(project.cwd);
          for (const repo of siblingRepos) repositories.add(repo);
          // Repositories are independent, so a few run at once (the Git pool's own width) instead
          // of one after another; few enough to stay below the pool's queue limit. This stays
          // before `listen`: it deletes every landing ref, including one a live fetch would own.
          const pending = Array.from(repositories);
          await Promise.all(
            Array.from({ length: Math.min(6, pending.length) }, async () => {
              for (let repository = pending.pop(); repository; repository = pending.pop())
                await deleteStaleFetchRefs(repository).catch(() => undefined);
            }),
          );
        });
      // Before the operation loop: a crash mid-rename must settle before anything reads branches.
      await step("branch-renames", () => registry.recoverBranchRenames());
      await step("operations", async () => {
        for (const operation of await registry.listOperations()) {
          if (operation.kind === "rewind") continue;
          try {
            if (
              operation.kind === "create" &&
              operation.phase === "blocked" &&
              // Classification failure keeps the ordinary recovery below.
              (await registry
                .abandonUnmaterializedCreate(operation.workspaceId, false)
                .catch(() => null))
            ) {
              // Its owner had long enough. Settling re-checks that nothing is on disk or in Git;
              // if it refuses, the creation stays as it is below.
              if (
                Date.now() - operation.updatedAt > BLOCKED_CREATION_KEPT_MS &&
                (await registry
                  .abandonUnmaterializedCreate(operation.workspaceId, true)
                  .catch(() => null))
              ) {
                console.info(`Workspace creation ${operation.id} never started and was closed.`);
                continue;
              }
              // Nothing reached Git, so a retry only repeats the failed creation under the
              // repository's Git lock and held the Host's listen for every boot. It stays
              // recorded and fenced until its owner retries the request or cleans it up.
              const error = `Workspace creation is blocked until its owner retries or cleans it up: ${operation.error?.message ?? "materialization failed"}`;
              console.warn(`Workspace creation ${operation.id} was kept: ${error}`);
              results.push({ operationId: operation.id, error });
            } else if (operation.kind === "create" && operation.phase !== "complete")
              await registry.recoverCreate(operation.id);
            else if (operation.kind === "delivery") {
              if (operation.phase !== "complete") await delivery.recover(operation.id);
              await reconcileDelivery?.(operation.workspaceId);
            } else if (operation.kind === "removal" && operation.phase !== "complete")
              await removal.recover(operation.id);
          } catch (error) {
            if (initialStartup && operation.kind === "removal")
              options.deferRemovalRecovery?.(operation.id);
            results.push({
              operationId: operation.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      });
      // One indexed query, not a receipt probe per completed creation.
      await step("sibling-journal", () => registry.recoverSiblings());
      await step("orphan-reservations", () => activity.recoverOrphanReservations());
      // One-time removal of the retired native buffer directories; failures log and retry
      // on the next start, never blocking boot.
      if (initialStartup)
        await step("retired-native-buffer-files", () =>
          removeRetiredNativeBufferFiles(dirname(store.attachmentDir), root),
        );
      started = true;
      if (initialStartup)
        await step("startup-turns-final", () =>
          startupRecovery.run(true, () => engine.recoverManagedStartup()),
        );
      return results;
    },
    async prepareBootstrap(request: Parameters<typeof bootstrap.prepare>[0]) {
      await assertWritable(request.workspaceId);
      const entry = await activity.start({
        workspaceId: request.workspaceId,
        kind: "operation",
        ownerId: request.idempotencyKey,
      });
      try {
        const status = await bootstrap.prepare(request);
        void bootstrap
          .wait(status.id)
          .finally(() => activity.stop(entry.id))
          .catch(() => {});
        return status;
      } catch (error) {
        await activity.stop(entry.id);
        throw error;
      }
    },
  };
}
