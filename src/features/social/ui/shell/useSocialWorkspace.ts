import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { startForegroundPolling } from "../../../../shared/lib/foregroundPolling";
import { pathKey } from "../../../../shared/lib/paths";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import { parseRemotePath } from "../../../connections/public/remoteProjects";
import { remoteRequest } from "../../../connections/public/connections";
import type { HostProject, RemoteMachine } from "../../../connections/public/protocol";
import { socialClient, type SocialClient } from "../../model/socialClient";
import type { SocialShellState } from "./screens";
import { pickPreferredMachine, projectIdForCwd, type WorkspaceChoice } from "./workspaceSelection";

const SAVED_HOST_KEY = "bycoda.social.host";
/** How often the foreground window re-reads the Host AI state. */
const AI_STATE_POLL_MS = 30_000;

type HostRecord = SocialShellState & {
  /** A snapshot has been read at least once. */
  loaded: boolean;
  projects: HostProject[];
  /** Explicit picker choice for the folder that opened Social. */
  projectChoice?: { folder: string; id: string | null };
};

const EMPTY_HOST: HostRecord = {
  loaded: false,
  hostOnline: false,
  unreachable: false,
  aiStopped: false,
  projects: [],
};

function readSavedHost(): string | null {
  try {
    return localStorage.getItem(SAVED_HOST_KEY);
  } catch {
    return null;
  }
}

function writeSavedHost(machineId: string): void {
  try {
    localStorage.setItem(SAVED_HOST_KEY, machineId);
  } catch {
    /* Storage is unavailable: the choice lasts for this session only. */
  }
}

export type SocialWorkspace = {
  machines: RemoteMachine[];
  machineId: string;
  projects: HostProject[];
  projectId?: string;
  /** Null until a Host is known. Screens render only when a client exists. */
  client: SocialClient | null;
  shell: SocialShellState;
  loaded: boolean;
  /** Host discovery failed or no Host is connected, as a sentence. Empty when the workspace is usable. */
  problem: string;
  selectWorkspace(choice: WorkspaceChoice): void;
  selectHost(machineId: string): void;
  setAiStopped(stopped: boolean): void;
  retry(): void;
  shellFor(machineId: string): SocialShellState;
  projectFor(machineId: string): string | undefined;
  projectsFor(machineId: string): HostProject[];
};

/**
 * Workspace of the Social surface: which computer and project are selected, their shell facts
 * (scheduler, AI stop) and the Host's projects. Each Host keeps its own record, so a Host switch
 * restores that Host's choices. Results that arrive for a Host the user already left are dropped.
 */
export function useSocialWorkspace(cwd: string): SocialWorkspace {
  const [machines, setMachines] = useState<RemoteMachine[]>([]);
  const [authorityId, setAuthorityId] = useState<string | undefined>();
  const [settledAttempt, setSettledAttempt] = useState<number>();
  const [discoveryError, setDiscoveryError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const discovering = settledAttempt !== attempt;
  const [hostChoice, setHostChoice] = useState<{ folder: string; id: string }>();
  const [saved] = useState(readSavedHost);
  const [hosts, setHosts] = useState<Record<string, HostRecord>>({});
  /** Bumped by every local AI stop or resume, so a read that started before it cannot undo it. */
  const aiWrites = useRef(0);

  const updateHost = useCallback((machineId: string, patch: Partial<HostRecord>) => {
    setHosts((previous) => ({
      ...previous,
      [machineId]: { ...EMPTY_HOST, ...previous[machineId], ...patch },
    }));
  }, []);

  // Host discovery: runs on mount and on every explicit retry.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      await invoke("local_host_connect").catch(() => undefined);
      const list = await invoke<RemoteMachine[]>("remote_machines");
      const authority = await invoke<{ authorityMachineId?: string }>(
        "social_authority_status",
      ).catch(() => null);
      if (!alive) return;
      setMachines(list);
      setAuthorityId(authority?.authorityMachineId);
      setDiscoveryError(
        list.length
          ? ""
          : t(
              "Connect a bycoda Host for Social Media. The queue does not run while the Host is offline.",
            ),
      );
    };
    load()
      .catch(() => {
        if (alive) setDiscoveryError(t("Could not connect to the bycoda Host."));
      })
      .finally(() => {
        if (alive) setSettledAttempt(attempt);
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const preferred = pickPreferredMachine(machines, authorityId, saved);
  const folder = pathKey(cwd);
  const remoteCwd = parseRemotePath(cwd);
  const requestedMachine = remoteCwd
    ? machines.find((machine) => machine.environmentId === remoteCwd.environmentId)
    : undefined;
  const selectedMachine =
    hostChoice?.folder === folder
      ? machines.find((machine) => machine.id === hostChoice.id)
      : undefined;
  const machineId = (selectedMachine ?? (remoteCwd ? requestedMachine : preferred))?.id ?? "";
  const client = useMemo(() => (machineId ? socialClient(machineId) : null), [machineId]);

  // Projects and the scheduler state of the selected Host.
  useEffect(() => {
    if (!client) return;
    let alive = true;
    remoteRequest<HostProject[]>(machineId, "projects.list", {}).then(
      (list) => {
        if (alive) updateHost(machineId, { projects: list });
      },
      () => undefined,
    );
    const stamp = aiWrites.current;
    client.sectionSnapshot({ section: "accounts", limit: 1 }).then(
      (response) => {
        const snapshot = response.snapshot;
        if (!alive) return;
        if (!snapshot) {
          updateHost(machineId, { loaded: true, unreachable: true, hostOnline: false });
          return;
        }
        updateHost(machineId, {
          loaded: true,
          unreachable: false,
          hostOnline: snapshot.hostOnline,
          ...(stamp === aiWrites.current ? { aiStopped: snapshot.aiStopped === true } : {}),
        });
      },
      () => {
        if (alive) updateHost(machineId, { loaded: true, unreachable: true, hostOnline: false });
      },
    );
    return () => {
      alive = false;
    };
  }, [client, machineId, attempt, updateHost]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refreshes the Host's AI state while the window is in the foreground, so a stop or resume made by an agent, the phone or another window shows here.
  useEffect(() => {
    if (!client) return;
    let alive = true;
    const poll = startForegroundPolling(
      () => {
        const stamp = aiWrites.current;
        return client.sectionSnapshot({ section: "accounts", limit: 1 }).then(
          (response) => {
            const snapshot = response.snapshot;
            if (!alive || !snapshot) return;
            updateHost(machineId, {
              unreachable: false,
              hostOnline: snapshot.hostOnline,
              ...(stamp === aiWrites.current ? { aiStopped: snapshot.aiStopped === true } : {}),
            });
          },
          () => undefined,
        );
      },
      AI_STATE_POLL_MS,
      { immediate: false },
    );
    return () => {
      alive = false;
      poll.stop();
    };
  }, [client, machineId, updateHost]);

  const shellFor = useCallback(
    (id: string): SocialShellState => {
      const record = hosts[id] ?? EMPTY_HOST;
      return {
        hostOnline: record.hostOnline,
        unreachable: record.unreachable,
        aiStopped: record.aiStopped,
      };
    },
    [hosts],
  );
  const projectFor = useCallback(
    (id: string): string | undefined => {
      const record = hosts[id] ?? EMPTY_HOST;
      if (record.projectChoice?.folder === folder) return record.projectChoice.id ?? undefined;
      const machine = machines.find((entry) => entry.id === id);
      if (!machine) return undefined;
      const remote = parseRemotePath(cwd);
      if (remote) {
        return remote.environmentId === machine.environmentId
          ? projectIdForCwd(record.projects, remote.hostPath)
          : undefined;
      }
      return isLocalSyncMachine(machine) ? projectIdForCwd(record.projects, cwd) : undefined;
    },
    [hosts, machines, cwd, folder],
  );
  const projectsFor = useCallback(
    (id: string): HostProject[] => (hosts[id] ?? EMPTY_HOST).projects,
    [hosts],
  );

  const selectHost = useCallback(
    (id: string) => {
      setHostChoice({ folder, id });
      writeSavedHost(id);
    },
    [folder],
  );

  const selectWorkspace = useCallback(
    (next: WorkspaceChoice) => {
      selectHost(next.machineId);
      updateHost(next.machineId, { projectChoice: { folder, id: next.projectId ?? null } });
    },
    [folder, selectHost, updateHost],
  );
  const setAiStopped = useCallback(
    (stopped: boolean) => {
      if (!machineId) return;
      aiWrites.current += 1;
      updateHost(machineId, { aiStopped: stopped });
    },
    [machineId, updateHost],
  );
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  const current = hosts[machineId] ?? EMPTY_HOST;
  const error =
    discoveryError ||
    (!discovering && !machineId
      ? remoteCwd
        ? t("This computer is no longer available in Settings → Devices & sharing.")
        : t("Connect a bycoda Host for Social Media.")
      : "");
  return {
    machines,
    machineId,
    projects: current.projects,
    projectId: projectFor(machineId),
    client,
    shell: shellFor(machineId),
    loaded: current.loaded,
    problem: error,
    selectWorkspace,
    selectHost,
    setAiStopped,
    retry,
    shellFor,
    projectFor,
    projectsFor,
  };
}
