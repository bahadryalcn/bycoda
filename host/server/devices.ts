import { dirname } from "node:path";
import { activeChildSessionPids } from "../../src/integrations/harness/core/child";
import {
  configureClaudeBykitActive,
  configureClaudeBykitHook,
  configureClaudeChromeAccess,
} from "../../src/integrations/harness/providers/claude/claude";
import { conversationToolsBridge } from "../../src/integrations/harness/core/conversationToolsBridge";
import { leanContext } from "../../src/integrations/harness/core/nativeToolLimits";
import { sessionWorkCwd } from "../../src/features/sessions/model/session";
import { BrowserProfiles } from "../browser/browser-profiles";
import type { PlaywrightLauncher } from "../browser/browser-profile-import";
import { BrowserRuntime } from "../browser/browser-runtime";
import { BrowserRecordingService } from "../browser/browser-recording";
import { findFfmpegOnPath } from "../browser/browser-recording-encode";
import { StudioService, findFfprobeOnPath } from "../studio/service";
import type { StudioPlaywrightRuntime } from "../studio/browser/studio-browser";
import { SessionBrowserRegistry } from "../browser/shared-browser";
import { ConversationPreviewWorkflow } from "../conversation/conversation-preview";
import { crewToolAllowed, crewToolProfileOf } from "../crews/crew-tools";
import { DevServersService, type DevServerSessionAttribution } from "../dev-servers/dev-servers";
import { DeviceHost } from "../devices/device-host";
import { DevicePreviews } from "../devices/device-preview";
import { DeviceSourceRouter, refuseRemoteRecording } from "../devices/ssh/device-source-router";
import { SshDeviceSources } from "../devices/ssh/ssh-source-rpc";
import { assertAgentDevicesEnabled } from "../devices/device-agent-access";
import {
  DeviceRecordings,
  registerDeviceRecordings,
  type DeviceRecordingPorts,
} from "../devices/device-recording";
import { perfMetrics } from "../diagnostics/perf-metrics";
import { ResourceDiagnostics } from "../diagnostics/resource-diagnostics";
import { RuntimeLogMonitors } from "../execution/runtime-log-monitors";
import { RuntimeLogsService } from "../execution/runtime-logs";
import { RuntimeLogWaiter } from "../execution/runtime-log-wait";
import { RuntimeTerminalLogs } from "../execution/runtime-terminal-logs";
import { readBykitAutoUpdate, readBykitEnabled } from "../bykit/bykit-hint";
import {
  MINIMUM_BYKIT_HOOK_VERSION,
  resolveBykitHookCommand,
  resolveVerifiedBykitBinary,
} from "../bykit/bykit-hook";
import { setManagedBykitDataDir } from "../bykit/bykit-path";
import { BykitUpdater } from "../bykit/bykit-updater";
import { HeadlessPages } from "../headless/headless-pages";
import { GenericAcpService } from "../providers/generic-acp";
import { claudeConfigDir, connectClaudeSkills } from "../skills/claude-skill-launch";
import { connectAntigravitySkills } from "../skills/antigravity-skill-view";
import { connectHookPlugin } from "../skills/hook-plugin";
import { configureFeatureSkills } from "../skills/skill-policy";
import { skillNamesHint } from "../skills/skill-names-hint";
import { HandoffHistoryStore } from "../tasks/handoff-history";
import type { ServerBindings } from "./bindings";
/**
 * The recording service reads the device host's resolved device, adb path and tool environment.
 * They are private to DeviceHost, so this adapter reads them through one narrow view.
 * shortcut: replace with a public DeviceHost accessor when device-host.ts next changes.
 */
type DeviceHostInternals = {
  device(id: string): Promise<{ id: string; platform: "ios" | "android"; booted: boolean }>;
  androidBinary(tool: "adb"): string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
};
function deviceRecordingPorts(
  deviceHost: DeviceHost,
  dataDir: string,
  engine: Pick<ServerBindings["engine"], "store">,
): DeviceRecordingPorts {
  const host = deviceHost as unknown as DeviceHostInternals;
  return {
    dataDir,
    device: (id) => {
      // Recording has no SSH backend: a composite id fails here, not on a local device.
      refuseRemoteRecording(id);
      return host.device(id);
    },
    platform: () => host.platform,
    adb: () => host.androidBinary("adb"),
    env: () => host.env,
    assertAgentAccess: () => assertAgentDevicesEnabled(engine.store),
  };
}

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
  const localDeviceHost = new DeviceHost(featureDirectory);
  const deviceRecordings = new DeviceRecordings(
    deviceRecordingPorts(localDeviceHost, featureDirectory, dependencies.engine),
  );
  registerDeviceRecordings(dependencies.engine, deviceRecordings);
  // Host shutdown drains the host's devices; running recordings finish and keep their files first.
  const disposeDeviceHost = localDeviceHost.dispose.bind(localDeviceHost);
  localDeviceHost.dispose = async () => {
    await deviceRecordings.dispose();
    await disposeDeviceHost();
  };
  // Devices of saved SSH servers are served by the same code running on the remote machine.
  const deviceHost = new DeviceSourceRouter(
    localDeviceHost,
    new SshDeviceSources(dependencies.engine.store, {
      hasHolders: async (sourceId) =>
        [...(await localDeviceHost.control.holders()).keys()].some((id) =>
          id.startsWith(`${sourceId}:`),
        ),
    }),
  );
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
  const findStudioFfmpeg = async () => (await browserRuntime.ffmpegPath()) ?? findFfmpegOnPath();
  const studio = new StudioService({
    dataDir: featureDirectory,
    profiles,
    loadPlaywright: browserRuntime.load as unknown as () => Promise<StudioPlaywrightRuntime>,
    findFfmpeg: findStudioFfmpeg,
    findFfprobe: async () => findFfprobeOnPath(await findStudioFfmpeg()),
  });
  // Best-effort startup reconciliation for stale Studio jobs from a previous Host crash.
  void studio.initialize().catch(() => undefined);
  const conversationPreviews = new ConversationPreviewWorkflow();
  setManagedBykitDataDir(featureDirectory);
  configureClaudeBykitHook(async (accountId, cwd) =>
    resolveBykitHookCommand(dependencies.engine.store, "claude", {
      claudeConfigDir: await claudeConfigDir(accountId),
      cwd,
    }),
  );
  configureClaudeBykitActive(
    async () =>
      !!(await resolveVerifiedBykitBinary(dependencies.engine.store, MINIMUM_BYKIT_HOOK_VERSION)),
  );
  connectClaudeSkills(featureDirectory);
  connectAntigravitySkills(featureDirectory);
  connectHookPlugin(featureDirectory);
  dependencies.engine.skillNames = async (session) =>
    leanContext(session.modelSettings) ||
    !crewToolAllowed(crewToolProfileOf(session.modelSettings), "skills.read") ||
    !(await conversationToolsBridge(session.id))
      ? ""
      : skillNamesHint({ ...session, cwd: sessionWorkCwd(session), sessionId: session.id });
  // An unreadable setting counts as on, like everywhere else bykit's switch is read.
  configureFeatureSkills(async () =>
    (await readBykitEnabled(dependencies.engine.store).catch(() => true)) ? [] : ["bykit"],
  );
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
    studio,
    conversationPreviews,
    bykitUpdater,
    headlessPages,
    devServers,
  };
}
