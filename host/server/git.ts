import { hostGitExec } from "../git/git-exec-pool";
import { sessionWorkReader } from "../work/session-items";
import { linkTarget } from "../dev-servers/link-target";
import { openDevServerBrowser } from "../dev-servers/dev-server-browser";
import { createDevServersService } from "../domains/dev-servers/service";
import { createFileService } from "../domains/files/service";
import { createHostGitService } from "../domains/git/service";
import { createHostEpicsService } from "../domains/epics/service";
import { createHostNotesService } from "../domains/notes/service";
import { createHostSprintsService } from "../domains/sprints/service";
import { createHostTasksService } from "../domains/tasks/service";
import { createTerminalService } from "../domains/terminals/service";
import { createHostWorkService } from "../domains/work/service";
import { composeWork } from "../work/compose";
import { WorkRequestUsedError } from "../tasks/work-request";
import { ownerSaves, recordMessageTask, withOwnerWords } from "./owner-words";
import type { ComposeWork } from "../sessions/owner-task";
import { createHostBranch, hostBranches, switchHostBranch } from "../git/git-branches";
import { withHostGitMutation } from "../git/git-mutations";
import { generateGitText } from "../git/git-text-generation";
import { hostModelRoutingService } from "../model-routing/runtime";
import { readModelRouting } from "../model-routing/storage";
import { firstProviderOn, readDisabledProviders } from "../providers/disabled-providers";
import { TEXT_HARNESSES } from "../../src/features/source-control/model/gitGenerationChoice";
import type { GitStagedContext, GitRangeContext } from "../../src/platform/tauri/fs";
import {
  createHostWorktree,
  hostWorktreesWithState,
  resolveHostWorktreeAsync,
} from "../git/git-worktrees";
import { HostTasks } from "../tasks/tasks";
import { taskHelpers } from "../delegation/task-helpers";
import {
  createHostPath,
  hostFileDiff,
  hostGitAction,
  hostGitIndex,
  indexHostFiles,
  listHostFiles,
  readHostFile,
  searchHostContent,
  searchHostFiles,
  writeHostFile,
} from "../workspaces/workspace";
import type { ServerBindings } from "./bindings";
import { withWorkFiles, validateWorkFiles } from "../attachments/work-attachments";
import { loadWorkVisibility } from "./work-visibility";
export function createGitRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "attachmentOwnership"
    | "desktop"
    | "providers"
    | "catalogs"
    | "startWorkspaceActivity"
    | "terminals"
    | "touchTerminalWorkspace"
    | "workspace"
    | "featureSession"
    | "hostNotes"
    | "tasks"
    | "epics"
    | "automations"
    | "workspaceForOwnerRpc"
    | "managed"
    | "devServers"
    | "devServerAccess"
    | "tunnels"
    | "sprints"
    | "gitWatches"
    | "conversationDelegation"
  >,
) {
  const visibility = loadWorkVisibility(dependencies);
  const fileService = createFileService({
    project: (id) => dependencies.engine.store.project(id),
    resolveWorkspace: resolveHostWorktreeAsync,
    activity: dependencies.startWorkspaceActivity,
    files: {
      read: readHostFile,
      list: listHostFiles,
      index: indexHostFiles,
      search: searchHostFiles,
      searchContent: searchHostContent,
      create: createHostPath,
      write: writeHostFile,
    },
  });
  const terminalService = createTerminalService({
    project: (id) => dependencies.engine.store.project(id),
    terminals: dependencies.terminals,
    activity: dependencies.touchTerminalWorkspace,
  });
  const gitService = createHostGitService({
    project: (id) => dependencies.engine.store.project(id),
    resolveWorktree: resolveHostWorktreeAsync,
    withIdleProject: (id, work) => dependencies.engine.withIdleProject(id, work),
    withStableCheckout: (id, work) => dependencies.engine.withStableCheckout(id, work),
    serializeMutation: (cwd, work, scope) => withHostGitMutation(cwd, work, undefined, scope),
    startActivity: (cwd) => dependencies.startWorkspaceActivity(cwd, "mutation", "git.action"),
    invalidateRoots: () => dependencies.workspace.invalidateRoots(),
    diff: async (cwd) =>
      (
        await hostGitExec.exec(
          "git",
          ["-c", "core.pager=cat", "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--"],
          { cwd, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 },
        )
      ).stdout,
    // The picker reuses the list until the checkout's watched refs change.
    branches: (cwd) => hostBranches(cwd, (path) => dependencies.gitWatches.read(path)),
    switch: switchHostBranch,
    createBranch: createHostBranch,
    worktrees: hostWorktreesWithState,
    worktreeCreate: createHostWorktree,
    index: hostGitIndex,
    generateText: async (cwd, params, authorize) => {
      const routing = await readModelRouting(dependencies.engine.store);
      let choice = params.choice;
      if (params.kind === "commit" && choice) {
        if (
          !dependencies.providers.includes(choice.harness) ||
          !TEXT_HARNESSES.includes(choice.harness)
        )
          throw new Error("The selected text generation provider is unavailable on this Host");
      } else if (routing.roles["text.git"]) {
        const resolution = await hostModelRoutingService(dependencies.engine.store).resolve({
          role: "text.git",
        });
        if (!resolution.ok) throw new Error(`Git model routing failed: ${resolution.reason}`);
        choice = resolution.target;
      }
      const preferred =
        params.preferred && dependencies.providers.includes(params.preferred)
          ? params.preferred
          : firstProviderOn(
              dependencies.providers,
              // The automatic pick skips providers turned off; an unreadable list skips none.
              choice
                ? undefined
                : await readDisabledProviders(dependencies.engine.store).catch(() => undefined),
              (provider) => TEXT_HARNESSES.includes(provider),
            );
      if (!choice && !preferred)
        throw new Error("No text generation provider is available on this Host");
      return generateGitText(
        cwd,
        { ...params, preferred, choice },
        {
          authorize,
          catalog: async (harness) =>
            (await dependencies.catalogs.read(cwd, false, false, { waitFor: [harness] })).models[
              harness
            ] ?? [],
          context: async (kind) =>
            (await dependencies.workspace.run(
              kind === "commit" ? "git_staged_context" : "git_range_context",
              { cwd },
            )) as GitStagedContext | GitRangeContext,
        },
      );
    },
    fileDiff: hostFileDiff,
    action: hostGitAction,
  });
  const notesService = createHostNotesService({
    visibility,
    session: dependencies.featureSession,
    project: (id) => dependencies.engine.store.project(id),
    notes: dependencies.hostNotes,
  });
  const { store } = dependencies.engine;
  const tasks = createHostTasksService({
    visibility,
    epic: (id) => dependencies.epics.read(id),
    project: (id) => dependencies.engine.store.project(id),
    tasks: dependencies.tasks,
    helpers: async (taskId, failedOnly) =>
      taskHelpers(await dependencies.conversationDelegation.store.list(), { taskId, failedOnly }),
    withAuthorization: (authorized, work) =>
      dependencies.engine.store.db.withAuthorization(authorized, work),
    retarget: (id, target, autoMerge, context) => {
      if (!context.retargetTask)
        throw new Error("Authenticated workspace-owner capability is required");
      return context.retargetTask(id, target, autoMerge) as ReturnType<HostTasks["retarget"]>;
    },
  });
  const tasksService = {
    ...tasks,
    save: withOwnerWords(
      store,
      withWorkFiles(dependencies, "task", tasks.save),
      ownerSaves.task((id) => dependencies.tasks.get(id)),
    ),
  };
  const epics = createHostEpicsService({ epics: dependencies.epics, visibility });
  const epicsService = {
    ...epics,
    create: withOwnerWords(
      store,
      withWorkFiles(dependencies, "epic", epics.create),
      ownerSaves.epic(async (id) => (await dependencies.epics.read(id)) ?? undefined),
    ),
    replan: withOwnerWords(store, epics.replan, ownerSaves.feedback),
  };
  // One creation call routed to the existing owners; each keeps its own checks and receipts.
  const composeWith =
    (createEpic: (raw: unknown) => Promise<{ id: string }>): ComposeWork =>
    (draft, options) =>
      composeWork(
        {
          store: dependencies.engine.store,
          tasks: dependencies.tasks,
          epics: {
            create: createEpic,
            exists: async (id) => Boolean(await dependencies.epics.read(id)),
          },
          automations: {
            save: (raw, sourceSessionId) => dependencies.automations.save(raw, sourceSessionId),
            exists: async (id) =>
              (await dependencies.automations.list()).some((automation) => automation.id === id),
          },
        },
        draft,
        options,
      );
  const compose = composeWith((raw) => dependencies.epics.create(raw));
  const work = createHostWorkService({
    visibility,
    withAuthorization: (authorized, work) =>
      dependencies.engine.store.db.withAuthorization(authorized, work),
    compose,
    createdNothing: (error) => error instanceof WorkRequestUsedError,
  });
  const workService = {
    compose: withOwnerWords(
      store,
      withWorkFiles(dependencies, "draft", work.compose),
      ownerSaves.work,
    ),
    forSession: sessionWorkReader(
      store,
      [dependencies.epics.ready, dependencies.automations.ready],
      visibility,
    ),
  };
  // `createTasksRuntime` has waited for the tasks and epics, so the owner's message never waits
  // for them. The engine holds the writer here, so an epic is only written: its planner starts
  // after the commit.
  const composeMessage = composeWith((raw) => dependencies.epics.admit(raw));
  dependencies.engine.composeWork = async (draft, options) => {
    await validateWorkFiles(dependencies, draft);
    await recordMessageTask(store, draft);
    return composeMessage(draft, options);
  };
  const devServersService = createDevServersService({
    project: (id) => dependencies.engine.store.project(id),
    projects: () => dependencies.engine.store.projects(),
    workspace: async (id) => (await dependencies.workspaceForOwnerRpc(id)) ?? undefined,
    assertWorkspaceWritable: (id) => dependencies.managed.assertWritable(id),
    servers: dependencies.devServers,
    linkTarget: async (url) => {
      await dependencies.tunnels.portAccessReady();
      return linkTarget(url, dependencies.devServerAccess.ownPort, () =>
        dependencies.tunnels.allowsPortTunnels(),
      );
    },
    tunnelAccess: async () => ({ enabled: await dependencies.tunnels.portAccessReady() }),
    setTunnelAccess: async (input, principalId) => {
      const allowed =
        principalId &&
        (await dependencies.engine.store.db
          .prepare("SELECT id FROM devices WHERE hash=? AND management>0")
          .get(principalId));
      if (!allowed) throw new Error("Device management permission required.");
      return dependencies.tunnels.setTunnelAccess(input);
    },
    openExternal: async (url, _context, authorize) => {
      await authorize();
      return openDevServerBrowser(url);
    },
  });
  const sprintsService = createHostSprintsService({
    visibility,
    environmentId: store.environmentId,
    epic: (id) => dependencies.epics.read(id),
    tasks: () => dependencies.tasks.list(undefined, false),
    sprints: dependencies.sprints,
  });
  return {
    fileService,
    terminalService,
    gitService,
    notesService,
    tasksService,
    epicsService,
    devServersService,
    sprintsService,
    workService,
  };
}
