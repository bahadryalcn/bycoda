import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { moveDraft } from "../../../src/app/workspace/projects/draftMove";
import { useSessionMachineActions } from "../../../src/app/workspace/projects/useSessionMachineActions";
import { addProjectToMachine } from "../../../src/features/connections/model/addProjectToMachine";
import {
  loadRemoteCapabilities,
  remoteMachineFor,
} from "../../../src/features/connections/model/connections";
import {
  ensureLocalHost,
  ensureLocalHostProject,
} from "../../../src/features/connections/model/localHost";
import "../../../src/features/connections/model/remoteCommands";
import {
  startProjectClone,
  useProjectMoves,
} from "../../../src/features/connections/model/projectClones";
import { AddProjectToMachineHost } from "../../../src/features/connections/ui/AddProjectToMachineHost";
import {
  ProjectCloneRail,
  ProjectCloneStrip,
} from "../../../src/features/connections/ui/ProjectCloneRow";
import { activateRoomPrivacyProjection } from "../../../src/features/group-lock/model/roomPrivacyProjection";
import {
  loadRecents,
  rememberProject,
  type RecentProject,
} from "../../../src/features/projects/model/recents";
import { CloneRepositoryDialog } from "../../../src/features/projects/ui/CloneRepositoryHost";
import {
  findModel,
  modelsFor,
  resolveModel,
  setHarnessModels,
} from "../../../src/features/sessions/model/models";
import { newSession, type Session } from "../../../src/features/sessions/model/session";
import { setSessions } from "../../../src/features/sessions/model/sessionsStore";
import { ModelSourceContext } from "../../../src/features/sessions/ui/modelSource";
import { SessionPane, type SessionPaneProps } from "../../../src/features/sessions/ui/SessionPane";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { registerHarness } from "../../../src/integrations/harness/core/registry";
import { languageReady } from "../../../src/shared/i18n";
import { PROJECTS_CLONE_JOBS_CAPABILITY } from "../../../src/shared/model/host-contracts/projects";
import { PROJECTLESS_SESSIONS_CAPABILITY } from "../../../src/shared/model/host-contracts/projectless-sessions";
import { ToastRegion } from "../../../src/shared/ui/ToastRegion";
import "../../../src/styles/index.css";

// Real SessionPane (Composer + SessionMachinePicker + ProjectCloneStrip), AddProjectToMachineHost,
// CloneRepositoryDialog, useSessionMachineActions and projectClones store over memory-only IPC.
localStorage.setItem("bycoda.language", "en");
for (const key of [
  "bycoda.remote-projects.v2",
  "bycoda.recentProjects",
  "bycoda.projectRepositories",
  "bycoda.separatedProjects",
]) {
  localStorage.removeItem(key);
}

const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "session";
const initialTheme = params.get("theme") === "light" ? "light" : "dark";
applyThemePreference(initialTheme);

Object.assign(globalThis, { isTauri: true });
mockWindows("main");

const LOCAL_PROJECT = "/fixture/bycoda";
const modelId = "claude:sonnet-4-5";
const SESSION_ID = "project-clone-draft";
const LOCAL_HOST = {
  id: "fixture-local-host",
  name: "This computer (local sync)",
  localHost: true,
  environmentId: "env-local",
  endpoint: "http://127.0.0.1:3776",
};
const MY_VPS = {
  id: "fixture-vps",
  name: "my-vps",
  environmentId: "env-my-vps",
  endpoint: "http://127.0.0.1:41001",
  ssh: { target: "dev@my-vps.example.test", remotePort: 3777 },
};
const STUDIO_MAC = {
  id: "fixture-studio",
  name: "Studio Mac",
  environmentId: "env-studio",
  endpoint: "http://192.168.1.40:3777",
};
const MACHINES = [LOCAL_HOST, MY_VPS, STUDIO_MAC];

type MockCloneState = {
  state: "running" | "done" | "failed" | "cancelled";
  phase: string;
  percent: number | null;
  receivedBytes: number | null;
  bytesPerSecond: number | null;
  path?: string;
  error: { code: string; message: string } | null;
};

type StartedOp = {
  machineId: string;
  operationId: string;
  url: string;
  parentPath: string;
  name?: string;
  path: string;
};

const MB = 1024 ** 2;
const defaultRunning = (): MockCloneState => ({
  state: "running",
  phase: "Receiving objects",
  percent: 38,
  receivedBytes: 81 * MB,
  bytesPerSecond: 13 * MB,
  error: null,
});

const defaultFailedAccess = (): MockCloneState => ({
  state: "failed",
  phase: "Starting",
  percent: null,
  receivedBytes: null,
  bytesPerSecond: null,
  error: {
    code: "access",
    message:
      "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
  },
});

let configuredStatus: MockCloneState =
  params.get("cloneState") === "failed" ? defaultFailedAccess() : defaultRunning();
const jobs = new Map<string, { path: string; cancelled: boolean }>();
const composerDrafts = new Map<string, { sessionId: string; draft: Record<string, unknown> }>();
let composerDraftsRevision = 0;
const openedProjects = new Map<string, Array<{ id: string; cwd: string; name: string }>>([
  [LOCAL_HOST.id, [{ id: "proj-local-bycoda", cwd: LOCAL_PROJECT, name: "bycoda" }]],
]);
const hostSessions = new Map<
  string,
  {
    projectId: string;
    revision: number;
    status: "idle";
    updatedAt: number;
    session: {
      id: string;
      cwd: string;
      harness: "claude";
      model: string;
      modelSettings: Record<string, string>;
      runtimeMode: "full-access";
      title: string;
      blocks: Array<{ id: string; role: "user"; text: string }>;
    };
  }
>();
let activeOperationId: string | undefined;
let privacyRevision = 1;

const events = {
  startedOps: [] as StartedOp[],
  cancelledOps: [] as string[],
  openedPaths: [] as string[],
  submittedMessages: [] as string[],
  addMachineRequested: 0,
  currentCwd: LOCAL_PROJECT,
};

let updatePaneWidth: ((width: number | null) => void) | undefined;

declare global {
  interface Window {
    __projectCloneFixture?: {
      setStatus: (status: Partial<MockCloneState>) => void;
      getEvents: () => typeof events;
      setTheme: (theme: "light" | "dark") => void;
      setPaneWidth: (width: number | null) => void;
    };
  }
}

window.__projectCloneFixture = {
  setStatus(status) {
    configuredStatus = { ...configuredStatus, ...status };
  },
  getEvents() {
    return {
      ...events,
      startedOps: [...events.startedOps],
      cancelledOps: [...events.cancelledOps],
      openedPaths: [...events.openedPaths],
      submittedMessages: [...events.submittedMessages],
    };
  },
  setTheme(theme) {
    applyThemePreference(theme);
  },
  setPaneWidth(width) {
    updatePaneWidth?.(width);
  },
};

mockIPC(
  (command, rawArgs) => {
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    if (command === "local_host_connect") return LOCAL_HOST;
    if (command === "remote_machines") return MACHINES;
    if (command === "control_privacy_projection_begin") return null;
    if (command === "control_privacy_projection_read") return { revision: privacyRevision };
    if (command === "control_privacy_projection_transition") {
      privacyRevision += 1;
      return { revision: privacyRevision };
    }
    if (command === "home_dir") return "/Users/dev";
    if (command === "git_remotes") {
      return [{ name: "origin", url: "git@github.com:bycoda/bycoda.git" }];
    }
    if (command === "git_branches") {
      return {
        current: "main",
        detached: false,
        branches: [{ name: "main", current: true, remote: "origin/main" }],
      };
    }
    if (command === "inspect_paths") {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      return paths.map(() => ({ isDir: false }));
    }
    if (command === "list_dir") {
      if (args.path === LOCAL_PROJECT) {
        return [
          { name: ".env.local", path: `${LOCAL_PROJECT}/.env.local`, isDir: false, ignored: true },
          { name: "README.md", path: `${LOCAL_PROJECT}/README.md`, isDir: false, ignored: false },
        ];
      }
      return [];
    }
    if (command === "git_worktrees") {
      return { defaultRoot: String(args.cwd ?? LOCAL_PROJECT), worktrees: [] };
    }
    if (command === "read_text_file") return "BYCODA_ENV=development\n";
    if (command === "write_text_file") return { version: "1" };
    if (command !== "remote_request") return null;

    const machineId = String(args.machineId ?? "");
    const method = String(args.method ?? "");
    const callParams = (args.params ?? {}) as Record<string, unknown>;
    const machine = MACHINES.find((entry) => entry.id === machineId);

    switch (method) {
      case "environment.describe":
        return {
          protocolVersion: 1,
          name: machine?.name ?? "Unknown",
          environmentId: machine?.environmentId ?? "env-unknown",
          providers: ["claude", "codex"],
          platform: machineId === LOCAL_HOST.id ? "win32" : "linux",
          capabilities: [
            "workspace.run",
            "models.list",
            PROJECTS_CLONE_JOBS_CAPABILITY,
            PROJECTLESS_SESSIONS_CAPABILITY,
          ],
        };
      case "models.list":
        return {
          models: {
            claude: [
              {
                id: modelId,
                harness: "claude",
                name: "Claude Sonnet 4.5",
                nativeId: "sonnet-4-5",
                settings: [],
              },
            ],
          },
          errors: {},
        };
      case "sessions.queue.get":
        return { revision: 0, messages: [], status: "idle" };
      case "git.branches":
        return { current: "main", branches: ["main"] };
      case "git.worktrees":
        return { worktrees: [] };
      case "workspace.run": {
        const sub = String(callParams.command ?? "");
        if (sub === "session_checkpoint_status") return { files: [] };
        if (sub === "git_branches") {
          return {
            current: "main",
            detached: false,
            branches: [{ name: "main", current: true, remote: "origin/main" }],
          };
        }
        if (sub === "git_remotes") {
          return [{ name: "origin", url: "git@github.com:bycoda/bycoda.git" }];
        }
        if (sub === "git_worktrees") {
          const subArgs = (callParams.args ?? {}) as Record<string, unknown>;
          return { defaultRoot: String(subArgs.cwd ?? "/home/dev/bycoda"), worktrees: [] };
        }
        if (sub === "write_text_file") return { version: "1" };
        if (sub === "read_text_file") return "BYCODA_ENV=development\n";
        return [];
      }
      case "machine.changes":
        return { instanceId: "fixture-instance", reset: false, sessions: [], projects: [] };
      case "composerDrafts.list":
        return { drafts: [...composerDrafts.values()], revision: composerDraftsRevision };
      case "composerDrafts.set": {
        const sid = String(callParams.sessionId ?? "");
        const draft = (callParams.draft ?? {}) as Record<string, unknown>;
        if (sid) composerDrafts.set(sid, { sessionId: sid, draft });
        composerDraftsRevision += 1;
        return { revision: composerDraftsRevision, applied: true };
      }
      case "composerDrafts.clear": {
        const sid = String(callParams.sessionId ?? "");
        composerDrafts.delete(sid);
        composerDraftsRevision += 1;
        return { revision: composerDraftsRevision, applied: true };
      }
      case "projects.list":
        return openedProjects.get(machineId) ?? [];
      case "projects.browse": {
        const home = machineId === STUDIO_MAC.id ? "/Users/dev/code" : "/home/dev";
        return {
          home,
          roots: [{ name: "/", path: "/" }],
          path: home,
          parent: "/",
          entries: [{ name: "projects", path: `${home}/projects` }],
        };
      }
      case "projects.open": {
        const cwd = String(callParams.cwd ?? "/home/dev/bycoda");
        const name = cwd.split("/").filter(Boolean).pop() ?? "bycoda";
        const existing = openedProjects.get(machineId) ?? [];
        const found = existing.find((entry) => entry.cwd === cwd);
        if (found) return found;
        const created = { id: `proj-${machineId}-${name}`, cwd, name };
        openedProjects.set(machineId, [...existing, created]);
        events.openedPaths.push(cwd);
        return created;
      }
      case "projects.clone.start": {
        const operationId = String(callParams.operationId ?? "");
        const url = String(callParams.url ?? "");
        const parentPath = String(callParams.parentPath ?? "/home/dev").replace(/\/+$/, "");
        const name =
          typeof callParams.name === "string" && callParams.name ? callParams.name : "bycoda";
        const path = `${parentPath}/${name}`;
        jobs.set(operationId, { path, cancelled: false });
        activeOperationId = operationId;
        events.startedOps.push({ machineId, operationId, url, parentPath, name, path });
        return { operationId, path };
      }
      case "projects.clone.status": {
        const operationId = String(callParams.operationId ?? "");
        const job = jobs.get(operationId);
        if (!job) return { clone: null };
        if (job.cancelled) {
          return {
            clone: {
              state: "cancelled",
              phase: "Cancelling",
              percent: null,
              receivedBytes: null,
              bytesPerSecond: null,
              path: job.path,
              error: null,
            },
          };
        }
        const reply =
          operationId === activeOperationId ? configuredStatus : { ...configuredStatus };
        return {
          clone: {
            ...reply,
            path: reply.path ?? job.path,
          },
        };
      }
      case "projects.clone.cancel": {
        const operationId = String(callParams.operationId ?? "");
        const job = jobs.get(operationId);
        events.cancelledOps.push(operationId);
        if (job && !job.cancelled) {
          job.cancelled = true;
          return { cancelled: true };
        }
        return { cancelled: false };
      }
      case "commands.dispatch": {
        const type = String(callParams.type ?? "");
        const commandId = String(callParams.commandId ?? crypto.randomUUID());
        if (type === "create") {
          const sid = String(callParams.sessionId ?? SESSION_ID);
          const projectId = String(callParams.projectId ?? "proj-local-bycoda");
          const project = (openedProjects.get(machineId) ?? []).find((p) => p.id === projectId);
          const firstTurn = callParams.firstTurn as { text?: unknown } | undefined;
          const blocks: Array<{ id: string; role: "user"; text: string }> = [];
          if (firstTurn && typeof firstTurn.text === "string") {
            events.submittedMessages.push(firstTurn.text);
            blocks.push({ id: commandId, role: "user", text: firstTurn.text });
          }
          hostSessions.set(sid, {
            projectId,
            revision: 1,
            status: "idle",
            updatedAt: Date.now(),
            session: {
              id: sid,
              cwd: project?.cwd ?? LOCAL_PROJECT,
              harness: "claude",
              model: modelId,
              modelSettings: {},
              runtimeMode: "full-access",
              title: "New session",
              blocks,
            },
          });
          return { commandId, sessionId: sid, revision: 1 };
        }
        if (type === "send") {
          const sid = String(callParams.sessionId ?? SESSION_ID);
          const text = String(callParams.text ?? "");
          events.submittedMessages.push(text);
          const existing = hostSessions.get(sid);
          if (existing) {
            existing.revision += 1;
            existing.session.blocks.push({ id: commandId, role: "user", text });
            return { commandId, sessionId: sid, revision: existing.revision };
          }
          return { commandId, sessionId: sid, revision: 2 };
        }
        return { commandId, sessionId: String(callParams.sessionId ?? SESSION_ID), revision: 1 };
      }
      case "sessions.sync": {
        const sid = String(callParams.sessionId ?? "");
        const snapshot = hostSessions.get(sid);
        if (!snapshot) return { unchanged: true };
        return { kind: "snapshot", session: snapshot };
      }
      case "sessions.get": {
        const sid = String(callParams.sessionId ?? "");
        return hostSessions.get(sid) ?? null;
      }
      case "sessions.list":
        return { etag: "fixture-1", sessions: [] };
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);

activateRoomPrivacyProjection();

const unavailable = async () => {
  throw new Error("No live provider in project clone fixture");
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
  { id: modelId, nativeId: "sonnet-4-5", harness: "claude", name: "Claude Sonnet 4.5" },
]);
const modelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: () => true,
  probed: () => true,
  refresh: () => {},
};

function SessionFixture() {
  const [paneWidth, setPaneWidth] = useState<number | null>(() => {
    const raw = params.get("paneWidth");
    return raw ? Number(raw) : null;
  });
  const [recents, setRecents] = useState<RecentProject[]>(() => [
    { path: LOCAL_PROJECT, openedAt: 1 },
  ]);
  const [session, setSession] = useState<Session>(() => ({
    ...newSession("claude", LOCAL_PROJECT, modelId, "full-access"),
    id: SESSION_ID,
    branch: "main",
  }));
  const sessionsRef = useRef<Session[]>([session]);
  sessionsRef.current = [session];
  events.currentCwd = session.cwd;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- exposes pane width control for narrow-pane screenshot tests
  useEffect(() => {
    updatePaneWidth = setPaneWidth;
    return () => {
      updatePaneWidth = undefined;
    };
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- records Add computer… requests dispatched by SessionMachinePicker
  useEffect(() => {
    const onAdd = () => {
      events.addMachineRequested += 1;
    };
    window.addEventListener("bycoda:add-machine", onAdd);
    return () => window.removeEventListener("bycoda:add-machine", onAdd);
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the shared sessions store in sync with this fixture's single session
  useEffect(() => {
    setSessions([session]);
  }, [session]);

  const onCwdChange = (sessionId: string, cwd: string) => {
    if (sessionId !== SESSION_ID) return;
    setSession((current) => {
      const moved = { ...moveDraft(current, cwd), branch: "main" };
      sessionsRef.current = [moved];
      events.currentCwd = moved.cwd;
      return moved;
    });
    void rememberProject(cwd)
      .then((next) => setRecents(next))
      .catch(() => undefined);
  };

  const onSessionMachineChange = useSessionMachineActions({
    sessionsRef,
    onCwdChange,
    chooseProject: async (environmentId, cwd, sessionId) => {
      if (!environmentId) return addProjectToMachine({ kind: "local" }, cwd, sessionId);
      const machine = await remoteMachineFor(environmentId);
      if (!machine) throw new Error("The selected machine is unavailable");
      const path = await addProjectToMachine(
        { kind: "remote", machineId: machine.id },
        cwd,
        sessionId,
      );
      if (path) {
        const next = await rememberProject(path).catch(() => loadRecents());
        setRecents(next);
      }
      return path;
    },
  });

  const projectMovingSessionIds = useProjectMoves();
  const noop = () => {};

  const props: SessionPaneProps = {
    session,
    visible: true,
    focused: true,
    composerFocused: false,
    recents,
    hideProjectPicker: true,
    projectMovingSessionIds,
    ProjectCloneStrip,
    onFocus: noop,
    onClose: noop,
    onCwdChange,
    onSessionMachineChange,
    onBranchChange: noop,
    onWorkspaceModeChange: (_id, workspaceMode) =>
      setSession((current) => ({ ...current, workspaceMode })),
    onWorktreeBaseChange: noop,
    onModelChange: (_id, harness, model) =>
      setSession((current) => ({ ...current, harness, model })),
    onModelSettingsChange: noop,
    onRuntimeModeChange: (_id, runtimeMode) =>
      setSession((current) => ({ ...current, runtimeMode })),
    onSubmit: (_id, text) => {
      events.submittedMessages.push(text);
      return true;
    },
    onSaveDraft: () => false,
    onRemoveDraft: () => false,
    onStop: noop,
    onCompactContext: () => false,
    onPlaceSessionInFolder: noop,
    onDeleteQueuedMessage: noop,
    onEditQueuedMessage: noop,
    onQueuedMessageEditingChange: noop,
    onSteerQueuedMessage: () => false,
    onResumeQueue: () => false,
    onUsageLimitResumeAtReset: noop,
    onUsageLimitDismiss: noop,
    onApproval: noop,
    onQuestionReply: noop,
    onOpenFile: noop,
    onOpenDiff: noop,
    onOpenPlan: noop,
    onBuildPlan: noop,
    onNewTerminal: noop,
  };

  return (
    <main
      className="relative flex h-dvh min-h-0 min-w-0 justify-center bg-[var(--ui-surface)] text-content"
      data-project-clone-fixture
      data-session-cwd={session.cwd}
    >
      <div
        data-pane-shell
        className="relative h-dvh min-h-0 min-w-0 flex-1"
        style={
          paneWidth
            ? {
                flex: "none",
                width: `${paneWidth}px`,
                minWidth: `${paneWidth}px`,
                maxWidth: `${paneWidth}px`,
              }
            : undefined
        }
      >
        <ModelSourceContext.Provider value={modelSource}>
          <SessionPane {...props} />
        </ModelSourceContext.Provider>
      </div>
      <AddProjectToMachineHost />
      <ToastRegion />
    </main>
  );
}

function CloneRepoFixture() {
  const [closed, setClosed] = useState(false);
  return (
    <main className="min-h-dvh bg-background-base text-content" data-clone-repo-fixture>
      {!closed ? <CloneRepositoryDialog onClose={() => setClosed(true)} /> : null}
      <ToastRegion />
    </main>
  );
}

function RailFixture() {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- starts one unowned project clone in the real store so ProjectCloneRail renders it
  useEffect(() => {
    void startProjectClone({
      target: { machineId: MY_VPS.id, environmentId: MY_VPS.environmentId, label: MY_VPS.name },
      url: "git@github.com:bycoda/bycoda.git",
      parent: "/home/dev",
    });
  }, []);
  return (
    <main className="flex min-h-dvh bg-background-base text-content" data-clone-rail-fixture>
      <aside
        data-project-rail
        aria-label="Projects"
        className="flex shrink-0 flex-col justify-end border-r border-stroke bg-[var(--ui-surface)] py-2"
        style={{
          boxSizing: "border-box",
          width: "240px",
          minWidth: "240px",
          maxWidth: "240px",
        }}
      >
        <ProjectCloneRail />
      </aside>
      <ToastRegion />
    </main>
  );
}

await languageReady;
await rememberProject(LOCAL_PROJECT);
await ensureLocalHost();
await ensureLocalHostProject(LOCAL_PROJECT);
await Promise.all([
  loadRemoteCapabilities(LOCAL_HOST.environmentId),
  loadRemoteCapabilities(MY_VPS.environmentId),
  loadRemoteCapabilities(STUDIO_MAC.environmentId),
]);

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    {view === "clone-repo" ? (
      <CloneRepoFixture />
    ) : view === "rail" ? (
      <RailFixture />
    ) : (
      <SessionFixture />
    )}
  </QueryClientProvider>,
);
