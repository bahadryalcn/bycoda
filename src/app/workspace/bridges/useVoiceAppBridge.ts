import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  loadTabGroupLabels,
  subscribeTabGroupLabels,
} from "../../../features/workspace/model/tabGroups";
import { voiceProjectNames } from "../../../features/voice/model/voiceProjectNames";
import { useVoiceWorkspaceActions } from "./useVoiceWorkspaceActions";
import { readStandingConsent } from "../../../features/assistant/public/standingConsent";
import { createVoiceInspectPorts } from "./voiceInspectPorts";
import { goesWithoutPane, sendWithoutPane } from "../control/messageWithoutPane";
import type {
  VoiceProjectCreate,
  VoiceSessionCreate,
  VoiceWorkspaceActionsDeps,
  VoiceWorkspaceProject,
} from "../../../features/voice/model/voiceWorkspaceActions";
import {
  newDefaultSession,
  newSession,
  HARNESSES,
  runtimeModeForNewSession,
  sessionDisplayTitle,
  titleFromPrompt,
  type Attachment,
  type RuntimeMode,
  type Session,
} from "../../../features/sessions/model/session";
import { getSession, listSessionsByProject } from "../../../features/sessions/data/sessionStore";
import type { AgentTextMark } from "../../../features/connections/model/agentText";
import { chooseDraftTarget } from "../../../features/connections/model/draftTarget";
import { setComposerDraft } from "../../../features/sessions/public/draftCache";
import {
  collectRailProjects,
  isRemoteProjectPath,
  sameProjectPath,
  type RecentProject,
} from "../../../features/projects/model/recents";
import { visibleProjects, type LockSnapshot } from "../../../features/group-lock/model/lockState";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import type { QuickLaunch } from "../../../features/quick-composer/model/quickComposer";
import {
  featureHost,
  hostToolRequest,
} from "../../../features/connections/model/hostFeatureClient";
import { parseRemotePath } from "../../../features/connections/model/remoteProjects";
import { localHostIdentity } from "../../../features/connections/model/localHostState";
import {
  classifyRemoteError,
  isLocalRefusal,
  nativeConnectionFailureCode,
} from "../../../features/connections/model/remoteFailure";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import {
  remoteSessionFor,
  remoteShellBoundTo,
  sessionAccessForMachine,
} from "../../../features/connections/model/connections";
import {
  sessionsRef as currentSessions,
  setSessions,
} from "../../../features/sessions/model/sessionsStore";
import type { VoiceWorkspaceSession } from "../../../features/voice/model/voiceWorkspaceActions";
import { pathKey } from "../../../shared/lib/paths";
import { defaultSessionChoice } from "../../../features/sessions/model/models";
import { useModelCatalogRevision } from "../../../features/sessions/model/reactiveReads";
import { createPath, homeDir } from "../../../platform/tauri/fs";
import { readProjectActionCatalog } from "../../../features/projects/model/projectActionCatalog";
import {
  newProjectFolderSetting,
  newProjectParent,
  projectFolderName,
} from "../../../features/projects/model/newProjectFolder";
import { projectNameTaken } from "../../../features/voice/model/voiceProjectConflict";
import {
  assistantRequest,
  latestAssistantSnapshot,
} from "../../../features/assistant/model/assistantClient";

/**
 * Full access is the owner's rule for the assistant: a session it opens must not stop at tool
 * approvals while the owner only talks. Any other profile keeps the provider default.
 */
async function assistantWorkerRuntimeMode(): Promise<RuntimeMode | undefined> {
  // The polled snapshot is the existing source; one profile read covers a window that has none yet.
  const profile =
    latestAssistantSnapshot()?.profile ??
    (await assistantRequest({ op: "profile.get" }).then(
      (response) => ("profile" in response ? response.profile : undefined),
      () => undefined,
    ));
  return profile?.execution?.runtimeMode === "full-access" ? "full-access" : undefined;
}

type Deps = {
  projects: readonly VoiceWorkspaceProject[];
  sessions: Session[];
  projectPath: string;
  activeId?: string;
  launch: (launch: QuickLaunch, id: string) => Promise<void>;
  appendEmpty: (session: Session) => void;
  onOpenRemote?: (projectPath: string, sessionId: string) => void;
  onOpen?: (
    sessionId: string,
    options?: { workspaceRequestId?: string },
  ) => void | Promise<unknown>;
} & Pick<
  VoiceWorkspaceActionsDeps,
  "onSelectProject" | "onClose" | "onRename" | "onArchive" | "onDelete" | "onStop" | "onStopForRoom"
> & {
    onSubmit?: (
      sessionId: string,
      text: string,
      attachments?: Attachment[],
      options?: AgentTextMark,
    ) => boolean | Promise<boolean>;
    /** The confirmed delete the owner dialog runs; voice uses it only under native Full access. */
    onDeleteNow?: (sessionId: string) => boolean | Promise<boolean>;
  };

/**
 * Match the rail's project directory, including a not-yet-remembered current folder.
 *
 * `visited` keeps such a folder listed after the owner navigates away. Voice treats a project
 * leaving this list as scope loss and closes capture, and navigation must not be one. A folder
 * leaves `visited` once it is remembered, so forgetting or locking it still hides it.
 */
export function voiceRailProjects(
  recents: RecentProject[],
  current: string,
  locks: LockSnapshot,
  visited: Map<string, RecentProject> = new Map(),
) {
  const rail = collectRailProjects(recents, current);
  const remembered = collectRailProjects(recents, "");
  for (const [key, project] of rail) {
    if (remembered.has(key)) visited.delete(key);
    else visited.set(key, project);
  }
  for (const key of remembered.keys()) visited.delete(key);
  const kept = [...visited].filter(([key]) => !rail.has(key)).map(([, project]) => project);
  return visibleProjects(locks, [...rail.values(), ...kept], (item) => item.path);
}

/** The voice project list for one window; see {@link voiceRailProjects} for `visited`. */
export function useVoiceRailProjects(
  recents: RecentProject[],
  current: string,
  locks: LockSnapshot,
) {
  const [visited] = useState(() => new Map<string, RecentProject>());
  return useMemo(
    () => voiceRailProjects(recents, current, locks, visited),
    [recents, current, locks, visited],
  );
}

/** Register the persisted source for native desktop relays without opening or focusing a tab. */
export function registerVoiceToolSessionSource(source: Session): void {
  setSessions((current) => {
    const previous = current.find((entry) => entry.id === source.id);
    if (previous) {
      if (!sameProjectPath(previous.cwd, source.cwd) || previous.harness !== source.harness)
        throw new Error("The voice management source identity changed.");
      return current;
    }
    return [...current, source];
  });
}

/** These sources are ordinary unsent records, never running coding turns. */
export function createVoiceToolSessionOwner(ports: {
  visible(path: string): boolean;
  create(path: string, id: string): Promise<Session>;
  created(session: Session): void;
  id?: () => string;
}) {
  const pending = new Map<string, { id: string; result?: Promise<string> }>();
  return (path: string) => {
    if (!ports.visible(path))
      return Promise.reject(new Error("Voice project is locked or unavailable."));
    const key = pathKey(path);
    let entry = pending.get(key);
    if (!entry) {
      entry = { id: (ports.id ?? (() => crypto.randomUUID()))() };
      pending.set(key, entry);
    }
    if (!entry.result) {
      const current = entry;
      current.result = (async () => {
        const session = await ports.create(path, current.id);
        if (!ports.visible(path)) throw new Error("Voice project became locked or unavailable.");
        ports.created(session);
        return session.id;
      })();
      // Retry only with the same creation identity after an uncertain result.
      current.result.catch(() => {
        current.result = undefined;
      });
    }
    return entry.result!;
  };
}

const projectLabelSnapshot = () => JSON.stringify(loadTabGroupLabels());

// Only the observation is retried. The accepted prompt must never be sent again.
async function deliverFollow(
  send: (delivery: { requestId?: string; elapsedMs?: number }) => Promise<unknown>,
) {
  const started = monotonicNow();
  const requestId = crypto.randomUUID();
  const attempt = async (delay: number): Promise<void> => {
    const elapsedMs = Math.floor(elapsedSince(started));
    if (elapsedMs > 600000)
      throw new Error("Session follow expired while the Host was unavailable.");
    try {
      await send({ requestId, elapsedMs });
    } catch (error) {
      // Only a proven pre-send contract refusal can use the old, non-idempotent request.
      if (isLocalRefusal(error) && delay === 500) {
        await send({});
        return;
      }
      const code = nativeConnectionFailureCode(error);
      const retry = code
        ? [
            "RPC_WS_OVERLOAD",
            "RPC_WS_INTERRUPTED",
            "RPC_WS_UNAVAILABLE",
            "RPC_WS_DEADLINE",
            "RPC_WS_RETRYABLE",
          ].includes(code)
        : classifyRemoteError(error).kind === "unreachable";
      if (!retry || elapsedMs + delay > 600000) throw error;
      setTimeout(() => {
        void attempt(Math.min(30000, delay * 2)).catch((cause) =>
          console.warn("Host session follow failed", cause),
        );
      }, delay);
    }
  };
  await attempt(500);
}

export function useVoiceAppBridge(deps: Deps) {
  const labelSnapshot = useSyncExternalStore(
    subscribeTabGroupLabels,
    projectLabelSnapshot,
    projectLabelSnapshot,
  );
  const projects = useMemo(() => voiceProjectNames(deps.projects), [deps.projects, labelSnapshot]);
  const latest = useRef(deps);
  latest.current = deps;
  const listedSessions = useRef(new Map<string, VoiceWorkspaceSession>());
  const catalog = useModelCatalogRevision();
  const choice = defaultSessionChoice(deps.projectPath);
  // The id outlives a new model, so a running call keeps its conversation.
  const voice = useMemo(
    () => ({ id: crypto.randomUUID(), cwd: deps.projectPath }),
    [deps.projectPath],
  );
  const assistantSession = useMemo(
    () => ({ ...newDefaultSession(voice.cwd), id: voice.id }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the saved choice resolves to a stand-in model until the live catalog arrives
    [voice, catalog, choice.harness, choice.model],
  );
  const visible = (path: string) =>
    latest.current.projects.some((entry) => sameProjectPath(entry.path, path));
  const assertVisible = (path: string) => {
    if (!visible(path)) throw new Error("Voice project is locked or unavailable.");
  };
  const onCreate = async (request: VoiceSessionCreate) => {
    assertVisible(request.projectPath);
    const choice = newDefaultSession(request.projectPath);
    if (request.harness !== undefined && !HARNESSES.includes(request.harness as Session["harness"]))
      throw new Error("Unknown voice session provider.");
    const harness = (request.harness ?? choice.harness) as Session["harness"];
    if (!isHarnessAvailable(harness))
      throw new Error("The requested voice session provider is unavailable.");
    const workerMode = await assistantWorkerRuntimeMode();
    const session = newSession(
      harness,
      request.projectPath,
      request.model ?? (harness === choice.harness ? choice.model : undefined),
      workerMode && runtimeModeForNewSession(harness, workerMode),
    );
    const launches = !request.workspaceRequestId && !!(request.prompt.trim() || request.submit);
    // Only a model the request names counts as chosen. A launch also carries a default one, so
    // this is saved before the launch would count that one too. A request cannot name helpers, so
    // this computer's are never saved as chosen.
    if (request.model) chooseDraftTarget(session, "model", undefined, true);
    else if (request.harness || launches) chooseDraftTarget(session, "provider", undefined, true);
    if (request.workspaceRequestId) {
      // A submitted request sends through the normal submit path; the Host creates the session
      // at the first turn.
      // Unsent text waits in the new conversation's composer.
      if (request.prompt.trim() && !request.submit) setComposerDraft(session.id, request.prompt);
      latest.current.appendEmpty(session);
      if (request.submit) {
        // Only a Room's request has this id, and the Room's assistant wrote its text.
        const accepted = await latest.current.onSubmit?.(session.id, request.prompt, [], {
          agentText: true,
        });
        // The session is already open: report it instead of failing the whole create.
        if (!accepted) return { notSubmitted: session.id };
      }
    } else if (!launches) {
      latest.current.appendEmpty(session);
    } else {
      await latest.current.launch(
        {
          cwd: request.projectPath,
          harness,
          model: session.model,
          runtimeMode: session.runtimeMode,
          prompt: request.prompt,
          draft: !request.submit,
          reveal: true,
        },
        session.id,
      );
    }
    assertVisible(request.projectPath);
    return session.id;
  };
  const onCreateProject = async (request: VoiceProjectCreate) => {
    const select = latest.current.onSelectProject;
    if (!select) throw new Error("This window cannot add projects.");
    const folder = projectFolderName(request.name);
    const parent =
      request.parentPath ??
      newProjectParent(
        newProjectFolderSetting.load(),
        latest.current.projects.map((entry) => entry.path),
        await homeDir(),
      );
    if (isRemoteProjectPath(parent)) throw new Error("New projects are created on this computer.");
    // The native command refuses an existing folder and asks for file access when needed.
    let path: string;
    try {
      path = await createPath(parent, folder, true);
    } catch (error) {
      if (!/already exists/i.test(String(error))) throw error;
      throw projectNameTaken(
        request.name,
        `${parent}/${folder}`,
        latest.current.projects.map((entry) => entry.path),
      );
    }
    await select(path, request.workspaceRequestId);
    return path;
  };
  const listSessions = async (path: string): Promise<VoiceWorkspaceSession[]> => {
    assertVisible(path);
    if (!isRemoteProjectPath(path)) {
      const entries = await listSessionsByProject(path);
      assertVisible(path);
      return entries.map((entry) => ({ ...entry, busy: false }));
    }
    const { machine, projectId } = await featureHost(path, "voice.tools.v1");
    const list = await sessionAccessForMachine(machine.id).list(projectId);
    assertVisible(path);
    if (!Array.isArray(list) && "unchanged" in list)
      throw new Error("Voice session list is unavailable.");
    const entries = Array.isArray(list) ? list : list.sessions;
    const rows = entries.map((entry) => {
      const bound = remoteShellBoundTo(entry.id);
      const row: VoiceWorkspaceSession = {
        id: bound ?? entry.id,
        cwd: path,
        title: entry.title,
        harness: entry.harness,
        model: entry.model ?? "",
        busy: entry.status === "running",
        archived: entry.archived,
        updatedAt: entry.updatedAt,
      };
      listedSessions.current.set(entry.id, { ...row, id: entry.id });
      return row;
    });
    return rows;
  };
  const actionId = (id: string) => {
    if (currentSessions.current.some((entry) => entry.id === id)) return id;
    const shell = remoteShellBoundTo(id);
    if (shell) return shell;
    if (isRemoteProjectPath(listedSessions.current.get(id)?.cwd ?? ""))
      throw new Error("Open this remote session before changing it.");
    return id;
  };
  /**
   * Sends work to a chat, also while its tab sleeps or is closed. Only the same requestId is a retry.
   */
  const submitWork = async (id: string, text: string, requestId: string): Promise<boolean> => {
    const session =
      currentSessions.current.find((entry) => entry.id === id) ?? (await getSession(id));
    const projectPath = session?.cwd;
    const remote = projectPath && isRemoteProjectPath(projectPath);
    const binding = session && !remote ? hostSessionBinding(session) : undefined;
    const localEnvironment = !remote
      ? (binding?.environmentId ?? localHostIdentity()?.environmentId)
      : undefined;
    const remoteId = remote ? remoteSessionFor(id) : undefined;
    const occasion = `voice:${requestId}`;
    if (session && (await goesWithoutPane({ session, text, occasion }))) {
      await sendWithoutPane({
        session,
        text,
        occasion,
        allows: (host) => !host.orchestrationLeadId && !host.inboxAsk,
        admit: () => {
          // A chat without a project is in no project list, and no lock covers it.
          if (session.cwd !== "~") assertVisible(session.cwd);
        },
      });
    } else if (!(await latest.current.onSubmit?.(id, text))) return false;
    // The Host follows one turn at a time. A follow-up in an existing chat must rearm it.
    // Never turn a tracking failure into a second send or copy the prompt into the title.
    if (
      projectPath &&
      projectPath !== "~" &&
      visible(projectPath) &&
      (!remote || (remoteId && remoteId === remoteSessionFor(id)))
    )
      void workspace
        .followCreated({
          sessionId: binding?.sessionId ?? id,
          projectPath,
          prompt: "",
          environmentId: localEnvironment,
        })
        .catch((error) => console.warn("Host session follow failed", error));
    return true;
  };
  const inspect = useMemo(
    () =>
      createVoiceInspectPorts(() => ({
        projects: latest.current.projects,
        sessions: latest.current.sessions,
        projectPath: latest.current.projectPath,
        activeId: latest.current.activeId,
      })),
    [],
  );
  const workspace = useVoiceWorkspaceActions({
    inspect,
    getProjects: () => voiceProjectNames(latest.current.projects),
    getSessions: () => currentSessions.current,
    getActiveSessionId: () => latest.current.activeId,
    getProjectPath: () => latest.current.projectPath,
    resolveSession: async (id) => {
      const shell = remoteShellBoundTo(id);
      const live = shell ? currentSessions.current.find((entry) => entry.id === shell) : undefined;
      if (live) {
        assertVisible(live.cwd);
        return { ...live, id };
      }
      const remote = listedSessions.current.get(id);
      if (remote && isRemoteProjectPath(remote.cwd)) {
        assertVisible(remote.cwd);
        return remote;
      }
      const stored = (await getSession(id)) ?? remote ?? null;
      if (stored) assertVisible(stored.cwd);
      return stored;
    },
    listSessions,
    onCreate,
    onFollowCreated: async ({ sessionId, projectPath, prompt, environmentId }) => {
      assertVisible(projectPath);
      if (isRemoteProjectPath(projectPath)) {
        const remote = parseRemotePath(projectPath);
        const hostId = remoteSessionFor(sessionId);
        if (!remote || !hostId) return;
        let machineId: string | undefined;
        return deliverFollow(async (delivery) => {
          assertVisible(projectPath);
          const { machine } = await featureHost(projectPath, "assistant.v1");
          machineId ??= machine.id;
          if (
            machine.id !== machineId ||
            machine.environmentId !== remote.environmentId ||
            remoteSessionFor(sessionId) !== hostId
          )
            return;
          assertVisible(projectPath);
          await hostToolRequest(
            "",
            "assistant.v1",
            "assistant.request",
            { op: "tracked.follow", sessionId: hostId, projectPath: remote.hostPath, ...delivery },
            { kind: "machine", machineId: machine.id },
            remote.environmentId,
          );
        });
      }
      // Named after the request until the session has its own title.
      const harness = prompt.trim() ? newDefaultSession(projectPath).harness : undefined;
      const request = {
        op: "tracked.follow" as const,
        sessionId,
        projectPath,
        ...(harness
          ? { title: sessionDisplayTitle(titleFromPrompt(prompt, harness), harness) }
          : {}),
      };
      const expected = environmentId ?? localHostIdentity()?.environmentId;
      if (!expected) {
        await assistantRequest(request);
        return;
      }
      return deliverFollow(async (delivery) => {
        assertVisible(projectPath);
        await assistantRequest({ ...request, ...delivery }, expected);
      });
    },
    onCreateProject,
    onSelectProject: deps.onSelectProject,
    listProjectActions: readProjectActionCatalog,
    onOpen: async (id, workspaceRequestId) => {
      const live = currentSessions.current.some((entry) => entry.id === id)
        ? id
        : remoteShellBoundTo(id);
      if (live) {
        if (workspaceRequestId) await latest.current.onOpen?.(live, { workspaceRequestId });
        else await latest.current.onOpen?.(live);
        return;
      }
      const remote = listedSessions.current.get(id);
      if (remote && isRemoteProjectPath(remote.cwd) && latest.current.onOpenRemote) {
        if (workspaceRequestId)
          throw new Error("Room desktop session must belong to the native workspace.");
        assertVisible(remote.cwd);
        latest.current.onOpenRemote(remote.cwd, id);
      } else if (workspaceRequestId) await latest.current.onOpen?.(id, { workspaceRequestId });
      else await latest.current.onOpen?.(id);
    },
    onClose: deps.onClose ? (id) => latest.current.onClose!(actionId(id)) : undefined,
    onRename: deps.onRename
      ? (id, title) => latest.current.onRename!(actionId(id), title)
      : undefined,
    onArchive: deps.onArchive
      ? (id, archived) => latest.current.onArchive!(actionId(id), archived)
      : undefined,
    onDelete: deps.onDelete ? (id) => latest.current.onDelete!(actionId(id)) : undefined,
    onDeleteNow: deps.onDeleteNow ? (id) => latest.current.onDeleteNow!(actionId(id)) : undefined,
    fullAccess: async (path?: string) => {
      let environmentId: string | undefined;
      if (path && isRemoteProjectPath(path)) {
        environmentId = (await featureHost(path, "voice.tools.v1")).machine.environmentId;
        // Missing remote identity must never fall back to the local machine's grant.
        if (!environmentId?.trim()) return false;
      }
      return !(await readStandingConsent(environmentId)).excludes("deleteSession");
    },
    onSubmit: deps.onSubmit
      ? (id, prompt, requestId) => submitWork(actionId(id), prompt, requestId)
      : undefined,
    onStop: deps.onStop ? (id) => latest.current.onStop!(actionId(id)) : undefined,
    onStopForRoom: deps.onStopForRoom
      ? (id) => latest.current.onStopForRoom!(actionId(id))
      : undefined,
  });
  return {
    workspace,
    projects,
    projectPath: deps.projectPath,
    sessions: deps.sessions,
    assistantSession,
  };
}
