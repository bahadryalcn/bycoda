import {
  readProviderAccountStyles,
  providerDefaultAccounts,
} from "../providers/provider-account-styles";
import { hostCurrentAccount } from "../providers/current-target";
import { assertHostProviderAccount } from "../providers/provider-accounts";
import { readDisabledModels } from "../providers/disabled-models";
import { readDisabledProviders } from "../providers/disabled-providers";
import { applyDisabledModels } from "../domains/models/disabled-models";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setHarnessModels } from "../../src/features/sessions/model/models";
import { readHarnessAuthStatus } from "../../src/integrations/harness/core/authStatus";
import { resolveAntigravityBinary } from "../../src/integrations/harness/core/child";
import type { ModelsPorts } from "../domains/models/service";
import { STREAM_MODE_LIMITS } from "../../src/integrations/harness/providers/antigravity/antigravityStreamProtocol";
import type { HostModelCatalog } from "../../src/features/connections/model/protocol";
import { ConversationDelegation } from "../delegation/service";
import { hostWarnDeduped } from "../diagnostics/log-dedupe";
import {
  enqueueAgentParentMessage,
  noticeUndelivered,
  noticeWatch,
  removeAgentParentCompletions,
} from "../delegation/message-delivery";
import { ConversationEpicTools } from "../conversation/conversation-epic-tools";
import { ConversationSecretTools } from "../secrets/conversation-secret-tools";
import { SecretStore, osSecretValues } from "../secrets/secret-store";
import { servicePrReader } from "../pull-requests/assistant-pr-reader";
import { PullRequestTools } from "../pull-requests/pull-request-tools";
import { PullRequestWatchEngine, ranOwnEndIn } from "../pull-requests/watch-engine";
import { GithubProvider } from "../pull-requests/github/github-provider";
import { hostPullRequestGit } from "../pull-requests/pull-request-git";
import { hostArchiveLinks } from "../pull-requests/pull-request-links";
import { PullRequestService } from "../pull-requests/pull-request-service";
import { PullRequestStorage } from "../pull-requests/pull-request-storage";
import {
  createGuideCheckout,
  sweepGuideCheckouts,
} from "../pull-requests/review-guide/guide-checkout";
import { ReviewGuideJobs } from "../pull-requests/review-guide/guide-job";
import { runGuide } from "../pull-requests/review-guide/guide-run";
import { ReviewGuideStore } from "../pull-requests/review-guide/guide-store";
import { resolveHostWorktreeAsync } from "../git/git-worktrees";
import { ConversationProjectTools } from "../conversation/conversation-project-tools";
import { ConversationRuntimeReadTools } from "../conversation/conversation-runtime-read-tools";
import { ConversationStewardTools } from "../conversation/conversation-steward-tools";
import { ConversationTaskQueueTools } from "../conversation/conversation-task-queue-tools";
import { branchCache } from "../git/git-actions";
import { GitWatches } from "../git/git-watch";
import { ModelCatalogCache, type ModelCatalogReadOptions } from "../providers/model-catalog-cache";
import { CodexCatalogStore, codexCatalogIdentity } from "../providers/codex-catalog-store";
import { CodexCatalogSignedOut } from "../../src/integrations/harness/providers/codex/codexCatalog";
import { TranscriptPages } from "../sessions/transcriptPage";
import { RevisionWaits } from "../storage/revisionWait";
import { SyncTransfers } from "../sync/sync-transfer";
import { RemoteChanges } from "../workspaces/remoteChanges";
import { AssistantQuotaReader } from "../assistant/models/assistant-quota-reader";
import { readUsageLimits } from "../usage/limits-report";
import { hostUsageLimitsDeps } from "./usage-limits-deps";
import { WorkspaceCommands } from "../workspaces/workspace-commands";
import type { ServerBindings } from "./bindings";
import { discoverHostModels, providerBinaries } from "./support";

/** Longest an agents call waits for the model list of a provider it names. */
const SELECTED_PROVIDER_WAIT_MS = 20_000;

export function createProjectsRuntime(
  dependencies: Pick<
    ServerBindings,
    | "providers"
    | "genericAcp"
    | "engine"
    | "tasks"
    | "managedWorkspaces"
    | "managed"
    | "startWorkspaceActivity"
    | "epics"
    | "stewards"
    | "automations"
    | "featureSession"
    | "conversationDesktop"
    | "assistant"
    | "sessionQueues"
  >,
) {
  // Modes a resolved transport refuses (headless agy cannot ask before editing), so remote
  // pickers grey them out as the desktop does. Refreshed with each provider's discovery.
  const runtimeModeLimits: NonNullable<HostModelCatalog["runtimeModeLimits"]> = {};
  const transportLimits: ReturnType<NonNullable<ModelsPorts["transportLimits"]>> = {};
  const catalogs = new ModelCatalogCache(
    [...new Set([...dependencies.providers, "acp" as const])],
    async () => await providerBinaries(dependencies.providers),
    async (provider, cwd) => {
      if (provider === "antigravity") {
        const binary = await resolveAntigravityBinary().catch(() => undefined);
        if (binary?.transport === "stream-json") {
          runtimeModeLimits.antigravity = STREAM_MODE_LIMITS.runtimeModes;
          transportLimits.antigravity = {
            plan: STREAM_MODE_LIMITS.plan,
            newSessionMode: STREAM_MODE_LIMITS.newSessionMode,
          };
        } else {
          delete runtimeModeLimits.antigravity;
          delete transportLimits.antigravity;
        }
      }
      const discovered =
        provider === "acp"
          ? (await dependencies.genericAcp.list()).map((config) => ({
              id: `acp:${config.id}`,
              nativeId: config.id,
              harness: "acp" as const,
              name: config.name,
              contextWindow: config.contextWindow,
            }))
          : await discoverHostModels(provider, cwd, dependencies.engine.store).catch(
              (error: unknown) => {
                if (error instanceof CodexCatalogSignedOut) return [];
                throw error;
              },
            );
      const models = Array.isArray(discovered) ? discovered : discovered.models;
      if (models.length || provider === "acp") setHarnessModels(provider, models);
      return discovered;
    },
    undefined,
    dependencies.providers.includes("codex")
      ? {
          store: new CodexCatalogStore(
            join(dirname(dependencies.engine.store.attachmentDir), "codex-model-catalog.json"),
            dependencies.engine.store.environmentId,
          ),
          identity: codexCatalogIdentity,
        }
      : undefined,
    // Hermes lists the models of its own sign-ins, never of the folder, and takes long to do so.
    new Set(["hermes"]),
  );
  const transfers = new SyncTransfers();
  const signal = dependencies.engine.store.changes;
  dependencies.tasks.onChange = () => signal.notify();
  const revisionWaits = new RevisionWaits(64, signal);
  const transcriptPages = new TranscriptPages();
  const remoteChanges = new RemoteChanges(signal);
  const gitWatches = new GitWatches({
    onChange: (cwd, change) => {
      if (!change || change.refs) branchCache.clear(cwd);
      signal.notify();
    },
  });
  const workspace = new WorkspaceCommands(
    dependencies.engine.store,
    async (projectId, action) => await dependencies.engine.withIdleProject(projectId, action),
    dependencies.engine.checkpoints,
    {
      registry: dependencies.managedWorkspaces,
      service: dependencies.managed.delivery,
      startMutation: async (cwd) =>
        dependencies.startWorkspaceActivity(cwd, "mutation", "workspace-command"),
    },
  );
  const resolveModelCatalogCwd = async (projectId: unknown): Promise<string> => {
    if (typeof projectId !== "string" || !projectId.trim()) return homedir();
    const project = await dependencies.engine.store.findProject(projectId);
    return project?.cwd ?? homedir();
  };
  const models = async (
    projectId?: unknown,
    progressive = false,
    force = false,
    options?: ModelCatalogReadOptions,
  ): Promise<HostModelCatalog> => {
    const catalog = await catalogs.read(
      await resolveModelCatalogCwd(projectId),
      progressive,
      force,
      options,
    );
    return Object.keys(runtimeModeLimits).length
      ? { ...catalog, runtimeModeLimits: { ...runtimeModeLimits } }
      : catalog;
  };
  const conversationProject = new ConversationProjectTools(
    dependencies.engine.store,
    dependencies.epics,
    dependencies.engine.checkpoints,
    dependencies.providers,
    models,
    {
      stewards: dependencies.stewards,
      automations: dependencies.automations,
      session: dependencies.featureSession,
      checkpoints: async () => dependencies.engine.checkpoints,
    },
  );
  const conversationEpics = new ConversationEpicTools(
    dependencies.engine.store,
    dependencies.epics,
    dependencies.tasks,
    dependencies.featureSession,
  );
  const secretsDirectory = join(dirname(dependencies.engine.store.attachmentDir), "secrets");
  const conversationSecrets = new ConversationSecretTools(
    dependencies.engine.store,
    dependencies.conversationDesktop,
    new SecretStore({
      directory: secretsDirectory,
      values: osSecretValues(secretsDirectory, dependencies.engine.store.environmentId),
    }),
    dependencies.featureSession,
  );
  // One GitHub client, cache and poll for every client and agent read of a pull request.
  const pullRequestStorage = new PullRequestStorage(dependencies.engine.store);
  const pullRequests = new PullRequestService({
    provider: new GithubProvider({ gh: workspace.gh }),
    storage: pullRequestStorage,
    archive: hostArchiveLinks(dependencies.engine.store),
    projects: {
      project: (id) => dependencies.engine.store.project(id),
      resolveWorktree: resolveHostWorktreeAsync,
    },
    sessions: { session: (id) => dependencies.engine.store.session(id) },
    git: hostPullRequestGit,
  });
  const { store } = dependencies.engine;
  // Review guides: one read-only model run per pull request in a throwaway checkout.
  const reviewGuideRoot = join(dirname(store.attachmentDir), "review-guides");
  pullRequests.reviewGuides = new ReviewGuideJobs({
    store: new ReviewGuideStore(pullRequestStorage),
    pullRequests,
    projectCwd: async (id) => (await store.project(id)).cwd,
    remotes: (cwd) => hostPullRequestGit.githubRemotes(cwd),
    checkout: (input) => createGuideCheckout(reviewGuideRoot, input),
    sweep: () => sweepGuideCheckouts(reviewGuideRoot),
    generate: (input) =>
      runGuide(input, {
        providers: dependencies.providers,
        disabledProviders: () => readDisabledProviders(store),
        catalog: async (harness, cwd) =>
          (await catalogs.read(cwd, false, false, { waitFor: [harness] })).models[harness] ?? [],
      }),
  });
  const pullRequestWatches = new PullRequestWatchEngine({
    service: pullRequests,
    engine: dependencies.engine,
    sessions: {
      state: (sessionId) => store.sessionWatchState(sessionId),
      ranOwnEnd: async (sessionId, ref) =>
        ranOwnEndIn((await store.session(sessionId)).session.blocks, ref.number),
    },
    legacyFile: join(dirname(store.attachmentDir), "pull-request-watches.json"),
  });
  // Session lists carry links and holding watches; a change re-reads them.
  pullRequestWatches.onChange = () => signal.notify();
  // Every archive path (owner, settle archive, automatic archive) ends the session's watches.
  const archived = dependencies.engine.onArchived;
  dependencies.engine.onArchived = async (sessionId) => {
    await archived?.(sessionId);
    await pullRequests.sessionArchived(sessionId);
  };
  const pullRequestTools = new PullRequestTools(pullRequests, pullRequestWatches);
  // Pull request and issue automations read through the same gh, never writing.
  dependencies.automations.bindGithub((cwd, args) => workspace.ghCommand(cwd, args));
  // The Room's Host-level watches read through the pull request service, never writing.
  dependencies.assistant.tracked.prWatch.reader = servicePrReader(
    pullRequests,
    hostPullRequestGit,
    async (projectId) => (await store.project(projectId)).cwd,
  );
  const conversationTaskQueue = new ConversationTaskQueueTools(dependencies.tasks);
  const conversationDelegation = new ConversationDelegation({
    engine: dependencies.engine,
    directory: dirname(dependencies.engine.store.attachmentDir),
    featureSession: dependencies.featureSession,
    enqueueParent: async (sessionId, id, text, author) => {
      await enqueueAgentParentMessage(dependencies.sessionQueues, sessionId, id, text, author);
      if (!author) return;
      // The trail for a parent that never continues: when the notice was queued, and
      // whether its consumer (the desktop for a Native parent) had taken it minutes later.
      console.info(`Subagent notice queued for ${sessionId} (${author.reason})`);
      watchNotice(sessionId);
    },
    removeParentCompletions: (sessionId, notices) =>
      removeAgentParentCompletions(dependencies.sessionQueues, sessionId, notices),
    models: async (projectId, waitFor) => ({
      ...applyDisabledModels(
        await models(projectId, false, false, { waitFor, waitMs: SELECTED_PROVIDER_WAIT_MS }),
        await readDisabledModels(dependencies.engine.store),
      ),
      // An unreadable provider list keeps every provider, like model routing.
      disabledProviders: await readDisabledProviders(dependencies.engine.store).catch(
        () => undefined,
      ),
    }),
    providers: dependencies.providers,
    authStatus: readHarnessAuthStatus,
    assertAccount: (provider, account) => assertHostProviderAccount(provider, account),
    // The same provider quota samples that skip spent entries in the model order.
    quota: new AssistantQuotaReader({
      readLimits: () =>
        readUsageLimits(hostUsageLimitsDeps(dependencies.engine.store.environmentId)),
    }),
    defaultAccounts: async () =>
      providerDefaultAccounts(await readProviderAccountStyles(dependencies.engine.store)),
    currentAccount: (input) => hostCurrentAccount(dependencies.engine.store, input),
  });
  const watchNotice = noticeWatch({
    undelivered: (sessionId) => noticeUndelivered(dependencies.sessionQueues, sessionId),
    held: (sessionId) => conversationDelegation.noticeHeld(sessionId),
    warn: hostWarnDeduped,
  });
  dependencies.tasks.repairDelegation = conversationDelegation;
  dependencies.engine.onParentStopped = async (sessionId) =>
    await conversationDelegation.cancelChildren(sessionId);
  const conversationStewards = new ConversationStewardTools(
    dependencies.engine.store,
    dependencies.stewards,
    dependencies.tasks,
  );
  const conversationRuntimeReads = new ConversationRuntimeReadTools(
    dependencies.engine.store,
    dependencies.tasks.limits,
    undefined,
    undefined,
    dependencies.featureSession,
  );
  return {
    catalogs,
    transfers,
    signal,
    revisionWaits,
    transcriptPages,
    remoteChanges,
    gitWatches,
    workspace,
    models,
    modelTransportLimits: () => ({ ...transportLimits }),
    conversationProject,
    conversationEpics,
    conversationSecrets,
    pullRequestWatches,
    pullRequestTools,
    pullRequests,
    conversationTaskQueue,
    conversationDelegation,
    conversationStewards,
    conversationRuntimeReads,
  };
}
