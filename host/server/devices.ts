import { dirname } from "node:path";
import { activeChildSessionPids } from "../../src/integrations/harness/core/child";
import {
  configureClaudeBykitHook,
  configureClaudeChromeAccess,
} from "../../src/integrations/harness/providers/claude/claude";
import { BrowserProfiles } from "../browser/browser-profiles";
import type { PlaywrightLauncher } from "../browser/browser-profile-import";
import { BrowserRuntime } from "../browser/browser-runtime";
import { BrowserRecordingService } from "../browser/browser-recording";
import { findFfmpegOnPath } from "../browser/browser-recording-encode";
import { SessionBrowserRegistry } from "../browser/shared-browser";
import { ConversationPreviewWorkflow } from "../conversation/conversation-preview";
import { DevServersService, type DevServerSessionAttribution } from "../dev-servers/dev-servers";
import { DeviceHost } from "../devices/device-host";
import { DevicePreviews } from "../devices/device-preview";
import { perfMetrics } from "../diagnostics/perf-metrics";
import { ResourceDiagnostics } from "../diagnostics/resource-diagnostics";
import { RuntimeLogMonitors } from "../execution/runtime-log-monitors";
import { RuntimeLogsService } from "../execution/runtime-logs";
import { RuntimeLogWaiter } from "../execution/runtime-log-wait";
import { RuntimeTerminalLogs } from "../execution/runtime-terminal-logs";
import { readBykitAutoUpdate } from "../bykit/bykit-hint";
import { resolveBykitHookCommand } from "../bykit/bykit-hook";
import { setManagedBykitDataDir } from "../bykit/bykit-path";
import { BykitUpdater } from "../bykit/bykit-updater";
import { HeadlessPages } from "../headless/headless-pages";
import { GenericAcpService } from "../providers/generic-acp";
import { HandoffHistoryStore } from "../tasks/handoff-history";
import type { ServerBindings } from "./bindings";
export function createDevicesRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "recordWorkspaceActivity"
    | "terminals"
    | "managedWorkspaces"
    | "inWorkspace"
    | "startWorkspaceActivity"
    | "managed"
  >,
) {
  const featureDirectory = dirname(dependencies.engine.store.attachmentDir);
  const deviceHost = new DeviceHost(featureDirectory);
  const devicePreviews = new DevicePreviews(deviceHost, undefined, (action) =>
    dependencies.engine.store.db.outsideScope(action),
  );
  const genericAcp = new GenericAcpService(featureDirectory);
  const handoffHistory = new HandoffHistoryStore(featureDirectory);
  const diagnostics = new ResourceDiagnostics(Date.now, () => perfMetrics.snapshot());
  const browserRuntime = new BrowserRuntime(featureDirectory);
  const runtimeLogs = new RuntimeLogsService();
  const runtimeLogWaiter = new RuntimeLogWaiter(runtimeLogs);
  const terminalLogs = new RuntimeTerminalLogs(
    runtimeLogs,
    process.env.BYCODA_TERMINAL_LOG_BACKGROUND !== "0",
  );
  const touchTerminalWorkspace = (projectId: string, terminalId: unknown, closedCwd?: string) =>
    dependencies.recordWorkspaceActivity(async () => {
      const terminal = dependencies.terminals
        .list(projectId)
        .terminals.find((entry) => entry.id === terminalId);
      const cwd = terminal?.cwd ?? closedCwd;
      if (!cwd) return;
      const workspaces = await dependencies.managedWorkspaces.list({
        projectId,
        environmentId: dependencies.engine.store.environmentId,
      });
      for (const workspace of workspaces)
        if (dependencies.inWorkspace(cwd, workspace.path))
          await dependencies.managedWorkspaces.touchActivity(workspace.id);
    });
  const logMonitors = new RuntimeLogMonitors(browserRuntime.load, runtimeLogs);
  const profiles = new BrowserProfiles(featureDirectory, {
    // The pinned runtime is the full Playwright module; the shared loader type only names `launch`.
    load: browserRuntime.load as unknown as PlaywrightLauncher,
    loadSignIn: browserRuntime.loadForSignIn,
  });
  configureClaudeChromeAccess(() => profiles.chromeEnabled().catch(() => false));
  const browserRegistry = new SessionBrowserRegistry(browserRuntime.load, Date.now, {
    runtimeLogs,
    profiles,
  });
  const sharedBrowser = Object.assign(browserRegistry, {
    recordings: new BrowserRecordingService({
      browser: browserRegistry,
      dataDir: featureDirectory,
      findFfmpeg: async () => (await browserRuntime.ffmpegPath()) ?? findFfmpegOnPath(),
      ensureFfmpeg: () => browserRuntime.ensureFfmpeg(),
      defaultFps: async () => (await profiles.list()).recordingFps,
    }),
  });
  // Best-effort startup prune of recordings older than 24 hours; a failure never blocks the Host.
  void sharedBrowser.recordings.pruneStale().catch(() => undefined);
  const conversationPreviews = new ConversationPreviewWorkflow();
  setManagedBykitDataDir(featureDirectory);
  configureClaudeBykitHook(() => resolveBykitHookCommand(dependencies.engine.store, "claude"));
  const bykitUpdater = new BykitUpdater({
    dataDir: featureDirectory,
    readAutoUpdate: () => readBykitAutoUpdate(dependencies.engine.store).catch(() => true),
  });
  const headlessPages = new HeadlessPages();
  const devServers = new DevServersService({
    runtimeLogs,
    startActivity: (cwd, ownerId) => dependencies.startWorkspaceActivity(cwd, "devServer", ownerId),
    workspaceIdForDirectory: async (cwd) =>
      (await dependencies.managed.list()).find((value) => dependencies.inWorkspace(cwd, value.path))
        ?.id,
    sessionOwners: async () => {
      const pids = activeChildSessionPids();
      const owners = new Map<number, DevServerSessionAttribution>();
      if (!pids.size) return owners;
      const bySession = new Map<string, DevServerSessionAttribution | undefined>();
      for (const [pid, sessionId] of pids) {
        if (!bySession.has(sessionId)) {
          const found = await dependencies.engine.store.session(sessionId).catch(() => undefined);
          if (!found) {
            bySession.set(sessionId, undefined);
          } else {
            const project = found.projectId
              ? await dependencies.engine.store.project(found.projectId).catch(() => undefined)
              : undefined;
            bySession.set(sessionId, {
              sessionId,
              sessionTitle: found.session.title || undefined,
              projectId: found.projectId || project?.id,
              projectName: project?.name,
              cwd: found.session.worktreeCwd || found.session.cwd || project?.cwd,
            });
          }
        }
        const attribution = bySession.get(sessionId);
        if (attribution) owners.set(pid, attribution);
      }
      return owners;
    },
  });
  return {
    featureDirectory,
    deviceHost,
    devicePreviews,
    genericAcp,
    handoffHistory,
    diagnostics,
    browserRuntime,
    runtimeLogs,
    runtimeLogWaiter,
    terminalLogs,
    touchTerminalWorkspace,
    logMonitors,
    sharedBrowser,
    conversationPreviews,
    bykitUpdater,
    headlessPages,
    devServers,
  };
}
