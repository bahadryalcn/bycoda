import { QueryProvider } from "./app/QueryProvider";
// First: later modules read storage while they load.
import "./app/model/legacyStorageMigration";
import "./app/model/fileUiAdapters";
import "./features/model-routing/public/rendererBootstrap";
import "./features/settings/public/agentDefaultsSync";
import "./features/messaging/public/rendererBootstrap";
import { describeActionFailure } from "./features/connections/public/transientFailure";
import { registerFailurePolicy } from "./shared/ui/reportFailure";
import { readToolWindow } from "./app/model/toolWindows";
import { loadWindowSurface, readHostToolsWindow } from "./app/model/hostToolsWindow";
import { languageReady } from "./shared/i18n";
import React from "react";
import ReactDOM from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { restoreTransferredDrafts } from "./app/model/windowTransfer";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { activateWindowAppearance, initAppearance } from "./features/settings/model/appearance";
import { scheduleBackgroundReclaim } from "./features/settings/runtime/reclaimBackgrounds";
import { initInteractionTint } from "./features/settings/model/interactionTint";
import { initWorkingIndicator } from "./features/settings/model/workingIndicator";
import { initScrollbarStyle } from "./features/settings/model/scrollbarStyle";
import { initGlassBlur } from "./features/settings/model/glassBlur";
import { initSounds, playCue } from "./features/settings/model/sounds";
import { installSshDeviceSourceHandoff } from "./features/settings/model/sshDeviceSources";
import { setToggleCue } from "./shared/ui/settings";
import type { QuitConfirmPayload } from "./app/model/quitConfirmMessage";
import {
  abortQuit,
  askQuitConfirmation,
  workspaceSnapshotWriteBlocked,
  commitQuit,
  loadBootWorkspace,
  reportQuitPoll,
} from "./app/model/appLifecycle";
import { hydrateComposerDrafts } from "./features/sessions/data/composerDraftStore";
import { configureHostCommand, configureHostRequest } from "./platform/tauri/hostCommand";
import { localHostRequest } from "./features/connections/public/localHost";
import { homeDir, pathEnvironment } from "./platform/tauri/fs";
import { setHomeDir, setPathEnvironment } from "./shared/lib/paths";
import { setCanvasWorkerEnabled } from "./shared/lib/canvas-worker/host";
import { consumeInstalledUpdate } from "./app/model/updateNotice";
import { initializeProviderBinaryPaths } from "./features/providers/model/providerBinaryPaths";
// Lets file commands reach a connected machine for `remote://` paths.
import "./features/connections/model/remoteCommands";
import "./features/connections/model/remoteGitWatch";
import "./styles/index.css";
import { installNativeContextMenuGuard } from "./shared/lib/nativeContextMenu";
import { installInputModality } from "./shared/ui/inputModality";
import { pauseHiddenAnimations } from "./shared/lib/pauseHiddenAnimations";

const removeContextMenuGuard = installNativeContextMenuGuard();
if (import.meta.hot) import.meta.hot.dispose(removeContextMenuGuard);
const removeInputModality = installInputModality();
if (import.meta.hot) import.meta.hot.dispose(removeInputModality);
// Installed before the first render, so no animation starts unseen.
const stopPausingAnimations = pauseHiddenAnimations();
if (import.meta.hot) import.meta.hot.dispose(stopPausingAnimations);
// The renderer runs no provider: CLI probes, catalogs and sign-in checks go to this computer's Host.
configureHostCommand((command, args) =>
  localHostRequest("harness.command", { command, args: args ?? {} }, true),
);
configureHostRequest((method, params) => localHostRequest(method, params ?? {}, true));
import { bootstrap } from "./app/model/bootstrap";
import { ensureBootLocalHost } from "./app/model/bootLocalHost";
import { BootFailure } from "./app/shell/BootFailure";
import { RecoveryBoundary } from "./shared/ui/RecoveryBoundary";
import { BootGate } from "./app/shell/BootGate";
import { BOOT_SLOW_AFTER_MS, BootLoading } from "./app/shell/BootLoading";
import { NoteDraftRecoveryNotice } from "./features/notes/ui/NoteDraftRecoveryNotice";
import { PrivacyLaunchGate } from "./features/group-lock/ui/PrivacyLaunchGate";

import { startPerformanceSpan, recordPerformanceEvent } from "./shared/lib/performanceTrace";
import { initPerformanceTracing } from "./shared/lib/performanceTraceSettings";
import { withTimeout } from "./shared/lib/withTimeout";

/** Non-data boot reads (home dir, language) must not hold the splash forever; data reads never use this. */
const BOOT_STEP_TIMEOUT_MS = BOOT_SLOW_AFTER_MS;
function bootStep<T>(promise: Promise<T>, fallback: T, label: string): Promise<T> {
  return withTimeout(promise, BOOT_STEP_TIMEOUT_MS, label).catch((error: unknown) => {
    // Only a timeout falls back; a real failure keeps its existing recovery path.
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    console.warn(`[bycoda] ${label} is slow; continuing without it`, error);
    return fallback;
  });
}

// Opt in with VITE_REACT_SCAN=1 when starting Vite. The outer DEV guard lets
// production builds remove both this branch and the diagnostic dependency.
if (import.meta.env.DEV && import.meta.env.VITE_REACT_SCAN === "1") {
  void import("react-scan")
    .then(({ scan }) => scan({ enabled: true }))
    .catch((error: unknown) => console.warn("[bycoda] React Scan failed to load", error));
}

// Must run before the startup span so an enabled trace captures this boot.
initPerformanceTracing();
performance.mark("bycoda:bootstrap");
const finishStartup = startPerformanceSpan("startup");
// Resolve the role before starting imports: tool windows never evaluate App.
// Loading the chosen surface still overlaps the local boot IPC.
const hostToolsWindow = readHostToolsWindow();
const surfaceLoaded = loadWindowSurface(
  hostToolsWindow,
  async () => ({ kind: "workspace" as const, App: (await import("./app/App")).default }),
  async () => ({
    kind: "host-tools" as const,
    HostToolsWindow: (await import("./features/host-tools/HostToolsWindow")).default,
  }),
);

initAppearance();
initInteractionTint();
initWorkingIndicator();
initScrollbarStyle();
initGlassBlur();
initSounds();
// A restarted local Host forgets SSH device source endpoints; resupply them on every reconnect.
installSshDeviceSourceHandoff();
setToggleCue(() => playCue("switch"));
// Prime the real home directory before the first render so every `~/` file
// reference resolves consistently. The IPC call is local and failures remain
// best-effort, falling back to inference from a session's cwd.
const homeDirPrimed = Promise.allSettled([
  homeDir().then(setHomeDir),
  pathEnvironment().then(setPathEnvironment),
]);
void initializeProviderBinaryPaths().catch(() => undefined);

function dismissBootSplash() {
  const splash = document.getElementById("boot-splash");
  if (!splash || splash.dataset.dismissed === "1") return;
  splash.dataset.dismissed = "1";
  const fade = () => {
    activateWindowAppearance();
    splash.classList.add("boot-splash-out");
    window.setTimeout(() => {
      splash.remove();
      performance.mark("bycoda:ui-ready");
      performance.measure("bycoda:navigation-to-ui", {
        start: 0,
        end: "bycoda:ui-ready",
      });
    }, 180);
  };
  // useLayoutEffect runs before paint. Two frames later the app is on
  // screen, so the fade reveals UI instead of the desktop blur.
  requestAnimationFrame(() => {
    requestAnimationFrame(fade);
  });
}

void listen<number>("quit_poll", (event) => {
  void reportQuitPoll(event.payload);
});
// Scoped to this window on purpose: a global `listen` is registered as `Any`,
// which Tauri matches for every event regardless of the emitter's target, so
// one dialog would become one per window.
void getCurrentWebviewWindow().listen<QuitConfirmPayload>("quit_confirm", (event) => {
  const { id, inFlight, ...host } = event.payload;
  void askQuitConfirmation(id, inFlight, host);
});
void listen<number>("quit_commit", (event) => {
  void commitQuit(event.payload);
});
void listen("quit_aborted", () => {
  abortQuit();
});

// Trial: the classic crew paints in a worker (CREW_RENDERER_ID in crewCanvasHost.ts,
// not imported here to keep the painter out of the boot chunk). A worker that fails
// to start falls back to the main-thread painter. Remove this line to switch it off.
setCanvasWorkerEnabled("classic-crew", true);
registerFailurePolicy(describeActionFailure);

const appRoot = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
// Show a bounded, safe shell while workspace and durable drafts hydrate.
// Composer remains unmounted until its draft cache is ready, preventing a
// blank draft write from racing the saved draft read.
appRoot.render(
  <BootGate transferred={false} onMounted={dismissBootSplash}>
    <BootLoading onRetry={() => window.location.reload()} />
  </BootGate>,
);
performance.mark("bycoda:shell-ready");
recordPerformanceEvent("startup", { items: 1 });

const bootToolWindow = readToolWindow();
void bootstrap(
  async () => {
    const shellPrerequisites = Promise.all([
      bootStep<unknown>(homeDirPrimed, undefined, "home directory"),
      surfaceLoaded,
      bootStep(languageReady, undefined, "language load"),
    ]);
    if (!hostToolsWindow && !bootToolWindow) {
      await ensureBootLocalHost();
    }
    const [[homeResult, surface, languageResult], workspace, drafts] = await Promise.all([
      shellPrerequisites,
      hostToolsWindow
        ? Promise.resolve({ windowTransfer: null, resumed: null, history: [], historyCwd: null })
        : // Data-bearing read: never replaced by an empty fallback, because the
          // snapshot sync would then persist the empty workspace over the saved one.
          // The shell shows its status and Retry once this has been slow for BOOT_SLOW_AFTER_MS.
          loadBootWorkspace(),
      // Saved drafts are in the cache before the first composer mounts. An empty
      // fallback here would let a blank draft write replace the saved draft.
      hostToolsWindow ? Promise.resolve() : hydrateComposerDrafts(),
    ]);
    return [homeResult, undefined, workspace, drafts, surface, languageResult] as const;
  },
  ([, , { windowTransfer, resumed, history, historyCwd }, , surface]) => {
    performance.mark("bycoda:workspace-ready");
    performance.mark("bycoda:input-ready");
    finishStartup();
    const toolWindow = readToolWindow();
    // One line that says what this window restored from, for the next report of
    // "it opened on the wrong project".
    console.info("[boot] opening workspace", {
      source: windowTransfer ? "window-transfer" : resumed ? "snapshot" : "fallback",
      activeTabId: resumed?.activeTabId ?? null,
      projectCwd: resumed?.projectCwd ?? windowTransfer?.projectCwd ?? null,
      tabs: resumed?.tabs.length ?? null,
      saveBlocked: workspaceSnapshotWriteBlocked(),
    });
    // Only the main workspace window sweeps, so a tool window never races its siblings.
    if (!windowTransfer && !toolWindow && !hostToolsWindow) scheduleBackgroundReclaim();
    const installedUpdate =
      windowTransfer || toolWindow || hostToolsWindow ? null : consumeInstalledUpdate();
    if (windowTransfer) restoreTransferredDrafts(windowTransfer);
    appRoot.render(
      <React.StrictMode>
        <RecoveryBoundary fullScreen>
          <QueryProvider>
            <BootGate transferred={!!windowTransfer} onMounted={dismissBootSplash}>
              {(transferReady) => (
                <PrivacyLaunchGate>
                  {surface.kind === "host-tools" && hostToolsWindow ? (
                    <surface.HostToolsWindow {...hostToolsWindow} />
                  ) : (
                    <>
                      {surface.kind === "workspace" ? (
                        <surface.App
                          windowTransfer={windowTransfer}
                          toolWindow={toolWindow}
                          windowTransferPending={!transferReady}
                          resumed={resumed}
                          installedUpdate={installedUpdate}
                          history={history}
                          historyCwd={historyCwd}
                        />
                      ) : null}
                    </>
                  )}
                  <NoteDraftRecoveryNotice />
                </PrivacyLaunchGate>
              )}
            </BootGate>
          </QueryProvider>
        </RecoveryBoundary>
      </React.StrictMode>,
    );
  },
  (error) => {
    document.getElementById("boot-splash")?.remove();
    appRoot.render(<BootFailure error={error} onRetry={() => window.location.reload()} />);
  },
);
