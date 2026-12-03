import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Sidebar } from "../../../../src/app/shell/Sidebar";
import { TitleBar } from "../../../../src/app/shell/TitleBar";
import {
  SessionPane,
  type SessionPaneProps,
} from "../../../../src/features/sessions/ui/SessionPane";
import { ModelSourceContext } from "../../../../src/features/sessions/ui/modelSource";
import { newSession, type Session } from "../../../../src/features/sessions/model/session";
import {
  modelsFor,
  resolveModel,
  findModel,
  setHarnessModels,
} from "../../../../src/features/sessions/model/models";
import { registerHarness } from "../../../../src/integrations/harness/core/registry";
import {
  resetSessionsStore,
  useShellSessions,
} from "../../../../src/features/sessions/model/sessionsStore";
import { languageReady } from "../../../../src/shared/i18n";
import {
  applyChatBackground,
  applyChatBackgroundBlur,
  applyThemePreference,
  type SidebarTabId,
} from "../../../../src/features/settings/model/appearance";
import { useRemoteHostSync } from "../../../../src/app/workspace/bridges/useRemoteHostSync";
import { LiveSearchView } from "../../../../src/app/workspace/layout/LiveSearchView";
import { useLockSnapshot } from "../../../../src/features/group-lock/hooks/useGroupLock";
import { useGlobalRecentSessions } from "../../../../src/features/sessions/hooks/useGlobalRecentSessions";
import type { HostSession } from "../../../../src/features/connections/model/protocol";
import "../../../../src/styles/index.css";
import backgroundUrl from "./perf-background.svg?no-inline";
import { setCanvasWorkerEnabled } from "../../../../src/shared/lib/canvas-worker/host";
import { MODEL_ID, PROJECT_CWD } from "./fake-host";
import { Replay, precompute } from "./replay";
import { HARNESS_VERSION, type FixtureConfig } from "./config";
import { buildHost, config as bootConfig, host, native, probe } from "./boot";

// Real Sidebar + TitleBar + SessionPane(RemoteSession) + the app's own Host sync hook (useRemoteHostSync,
// which feeds each snapshot into the shell sessions store like Workspace does). Only the native boundary
// is replaced: see fake-tauri.ts. The Host is a deterministic in-page model (fake-host.ts).

const config: FixtureConfig = bootConfig!;

const unavailable = async () => {
  throw new Error("No live provider in the perf fixture");
};
registerHarness({
  id: "claude",
  live: true,
  canSteer: true,
  sendTurn: unavailable,
  steerTurn: unavailable,
  cancelTurn: unavailable,
  stopSession: unavailable,
  forgetSession: unavailable,
  respondApproval: () => {},
  bindSession: () => {},
});
setHarnessModels("claude", [
  { id: MODEL_ID, nativeId: "render-measure", harness: "claude", name: "Claude fixture model" },
]);
const modelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: () => true,
  probed: () => true,
  refresh: () => {},
};

const shells: Session[] = Array.from({ length: config.openSessions }, (_, index) => {
  const row = host.sessions.get(`perf-session-${index}`)!;
  return { ...newSession("claude", PROJECT_CWD, MODEL_ID), id: row.id, title: row.title };
});
resetSessionsStore(shells);

const historyRows = [...host.sessions.values()]
  .sort((a, b) => b.updatedAt - a.updatedAt)
  .map((row) => ({
    id: row.id,
    cwd: PROJECT_CWD,
    harness: "claude" as const,
    model: MODEL_ID,
    runtimeMode: "supervised" as const,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

const noop = () => {};
const searchRecents = [{ path: PROJECT_CWD, openedAt: 1 }];
const no = () => false;
const paneRecents: never[] = [];
const paneHandlers = {
  onFocus: noop,
  onClose: noop,
  onCwdChange: noop,
  onBranchChange: noop,
  onWorkspaceModeChange: noop,
  onWorktreeBaseChange: noop,
  onModelChange: noop,
  onModelSettingsChange: noop,
  onRuntimeModeChange: noop,
  onSubmit: no,
  onSaveDraft: no,
  onRemoveDraft: no,
  onStop: noop,
  onCompactContext: no,
  onPlaceSessionInFolder: noop,
  onDeleteQueuedMessage: noop,
  onEditQueuedMessage: noop,
  onQueuedMessageEditingChange: noop,
  onSteerQueuedMessage: no,
  onResumeQueue: no,
  onUsageLimitResumeAtReset: noop,
  onUsageLimitDismiss: noop,
  onApproval: noop,
  onQuestionReply: noop,
  onOpenFile: noop,
  onOpenDiff: noop,
  onOpenPlan: noop,
  onBuildPlan: noop,
  onNewTerminal: noop,
} satisfies Partial<SessionPaneProps>;

type Status = {
  version: string;
  bound: string[];
  snapshots: Record<string, { revision: number; blocks: number; history: boolean }>;
  streams: string[];
  /** Change-feed requests the renderer holds open at the Host. */
  polls: number;
  acks: number;
  visible: number[];
  streamStats: typeof native.stats;
  hostCounts: Record<string, number>;
};
const snapshots: Status["snapshots"] = {};
let setVisibleExternal: (visible: number[]) => void = () => {};
let currentVisible = [...config.visible];
let replay: Replay | undefined;
const marks: Record<string, number> = { scriptStart: performance.now() };

declare global {
  interface Window {
    __fixture: {
      status: () => Status;
      show: (visible: number[]) => void;
      prepare: () => void;
      start: () => void;
      replayDone: () => Promise<void>;
      stop: () => void;
      probeBegin: () => void;
      probeEnd: () => unknown;
      marks: () => Record<string, number>;
      resetStats: () => void;
      config: FixtureConfig;
    };
    __renderMeter?: { reset: () => void; snapshot: () => unknown };
  }
}

window.__fixture = {
  config,
  status: () => ({
    version: HARNESS_VERSION,
    bound: [...host.sessions.keys()].filter((id) => !!snapshots[id]),
    snapshots,
    streams: [...host.sessions.keys()].filter((id) => native.hasStream(id)),
    polls: native.pollCount(),
    acks: native.stats.rpc["subscriptions.ack"] ?? 0,
    visible: currentVisible,
    streamStats: native.stats,
    hostCounts: host.counts,
  }),
  show: (visible) => setVisibleExternal(visible),
  prepare: () => {
    if (!config.stream) return;
    const events = precompute(config.stream, buildHost, config.seed);
    for (const [sessionId, list] of events) native.setPrecomputed(sessionId, list);
  },
  start: () => {
    if (!config.stream) throw new Error("no stream plan");
    replay = new Replay(config.stream, host, native, config.seed, (session, token, at) =>
      probe.noteEmit(session, token, at),
    );
    replay.start();
  },
  replayDone: () => replay?.done ?? Promise.resolve(),
  stop: () => {
    replay?.stop();
    native.releaseHeld();
  },
  probeBegin: () => probe.begin(),
  probeEnd: () => probe.end(),
  marks: () => marks,
  resetStats: () => {
    for (const table of [native.stats.ipc, native.stats.rpc, native.stats.unhandled, host.counts])
      for (const key of Object.keys(table)) delete table[key];
    native.stats.eventsDelivered = 0;
    native.stats.batchesDelivered = 0;
    native.stats.maxBatchEvents = 0;
    native.stats.bytesDelivered = 0;
    native.stats.hostSimMs = 0;
    native.stats.desyncs = 0;
  },
};

const projectKey = PROJECT_CWD;
const allowedProjects = new Set([projectKey]);

function Fixture() {
  const sessions = useShellSessions();
  const sync = useRemoteHostSync();
  const lockSnapshot = useLockSnapshot();
  const [visible, setVisible] = useState<number[]>(config.visible);
  const [tab, setTab] = useState<SidebarTabId>("sessions");
  setVisibleExternal = setVisible;
  currentVisible = visible;
  // The catalog poller the Last-sessions page runs; it is the one sidebar part that scales with the Host's session count.
  useGlobalRecentSessions(historyRows, sessions, config.catalog, allowedProjects);
  const onSnapshot = (shellId: string, snapshot?: HostSession) => {
    if (snapshot)
      snapshots[shellId] = {
        revision: snapshot.revision,
        blocks: snapshot.session.blocks.length,
        history: !!snapshot.history,
      };
    marks[`firstSnapshot:${shellId}`] ??= performance.now();
    sync.onRemoteSnapshot(shellId, snapshot);
  };
  const lastSwitch = useRef<string>("");
  // Commit-time marker for chat switches: the probe turns it into click-to-frame latency.
  useEffect(() => {
    const key = visible.join(",");
    if (lastSwitch.current && lastSwitch.current !== key) probe.noteSwitchCommitted();
    lastSwitch.current = key;
  }, [visible]);
  const busy = new Set(sessions.filter((session) => session.busy).map((session) => session.id));
  const activeId = `perf-session-${visible[0] ?? 0}`;
  const grid = config.layout === "grid";
  return (
    <div className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background-base text-content">
      <TitleBar
        tabs={shells.map((shell) => ({
          id: shell.id,
          title: shell.title ?? "Session",
          project: "perf-project",
          more: [],
          sessionCount: 1,
          harnesses: ["claude" as const],
          busyHarnesses: busy.has(shell.id) ? ["claude" as const] : [],
          files: [],
          multiPane: false,
        }))}
        detached
        activeId={activeId}
        cwd={PROJECT_CWD}
        onToggleSidebar={noop}
        onNew={noop}
        onSelect={(id: string) => {
          probe.noteSwitchStarted();
          setVisible([Number(id.slice("perf-session-".length))]);
        }}
        onClose={noop}
        onCloseMany={noop}
        onReorder={noop}
        onReturnToMain={noop}
        layout={{ current: null, canArrange: true, onArrange: noop, onSplit: noop }}
      />
      <div className="flex min-h-0 min-w-0 flex-1">
        <Sidebar
          cwd={PROJECT_CWD}
          open
          projectRailOpen={false}
          compactProjectRail
          sessions={historyRows}
          liveAgents={[]}
          busySessionIds={busy}
          approvalSessionIds={new Set()}
          activeSessionId={activeId}
          status="idle"
          pending={false}
          onSelectSession={(id: string) => {
            if (!id.startsWith("perf-session-")) return;
            const index = Number(id.slice("perf-session-".length));
            if (index >= config.openSessions) return;
            probe.noteSwitchStarted();
            setVisible([index]);
          }}
          onOpenFile={async () => {}}
          tab={tab}
          onTabChange={(next) => setTab(next)}
          filesSearchOpen={false}
          onFilesSearchOpenChange={noop}
          recents={[{ path: PROJECT_CWD, openedAt: 1 }]}
          onSelectProject={noop}
          onOpenProject={noop}
          onToggleProjectRail={noop}
          onOpenLastSessions={noop}
          onShowWorkspace={noop}
          onOpenCrewSession={noop}
          onSearch={noop}
          onSearchConversations={noop}
          onOpenInbox={noop}
          inboxActive={false}
          onGoBack={noop}
          onOpenNotes={noop}
          onOpenServers={noop}
          onOpenTasks={noop}
          notesEnabled
          onOpenSettings={noop}
          onSelectSettingsSection={noop}
          onNew={noop}
        />
        <main className="relative min-h-0 min-w-0 flex-1 bg-(--ui-surface)">
          <ModelSourceContext.Provider value={modelSource}>
            <div className={grid ? "grid h-full grid-cols-2 grid-rows-2 gap-px" : "h-full"}>
              {shells.map((shell, index) => {
                const shown = visible.includes(index);
                const session = sessions.find((entry) => entry.id === shell.id) ?? shell;
                return (
                  <div
                    key={shell.id}
                    data-perf-pane={index}
                    className={shown ? "relative flex h-full min-h-0 min-w-0 flex-col" : "hidden"}
                  >
                    <SessionPane
                      {...(paneHandlers as unknown as SessionPaneProps)}
                      session={session}
                      recents={paneRecents}
                      visible={shown}
                      focused={shown && visible[0] === index}
                      inSplit={grid}
                      composerFocused={false}
                      hideProjectPicker
                      onRemoteSnapshot={onSnapshot}
                    />
                  </div>
                );
              })}
            </div>
          </ModelSourceContext.Provider>
          {config.search ? (
            <div data-perf-search className="absolute inset-0 z-10 bg-(--ui-surface)">
              <LiveSearchView
                open
                presentation="page"
                cwd={PROJECT_CWD}
                recents={searchRecents}
                history={historyRows}
                lockSnapshot={lockSnapshot}
                focusToken={1}
                onClose={noop}
                onOpenFile={async () => {}}
                onOpenSession={noop}
                onOpenProject={noop}
              />
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}

function applyEffects() {
  if (config.effects === "off") return;
  // The app's own chat-background feature (image, blur, effect-ready class); `bg-only` also drops backdrop-filter.
  applyChatBackground(backgroundUrl);
  applyChatBackgroundBlur(12);
  if (config.effects === "bg-only") {
    const style = document.createElement("style");
    style.textContent =
      "*,*::before,*::after{backdrop-filter:none !important;-webkit-backdrop-filter:none !important}";
    document.head.append(style);
  }
}

applyThemePreference("dark");
applyEffects();
setCanvasWorkerEnabled("classic-crew", true);
void languageReady.then(() => {
  marks.mount = performance.now();
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Fixture />
    </QueryClientProvider>,
  );
});
