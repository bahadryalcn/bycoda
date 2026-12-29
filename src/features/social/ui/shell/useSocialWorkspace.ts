import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { startForegroundPolling } from "../../../../shared/lib/foregroundPolling";
import { pathKey } from "../../../../shared/lib/paths";

import { parseRemotePath } from "../../../connections/public/remoteProjects";
import { remoteRequest } from "../../../connections/public/connections";
import type { HostProject, RemoteMachine } from "../../../connections/public/protocol";
import { socialClient, type SocialClient } from "../../model/socialClient";
import { accountHealth } from "../accounts/accountsModel";
import type { SocialSetupFacts, SocialShellState } from "./screens";
import { pickPreferredMachine, type WorkspaceChoice } from "./workspaceSelection";

const SAVED_HOST_KEY = "bycoda.social.host";
/** The project filter of each Host: `{ [machineId]: projectId }`. No entry means all projects. */
const SAVED_PROJECTS_KEY = "bycoda.social.projects";
/** How often the foreground window re-reads the Host AI state. */
const AI_STATE_POLL_MS = 30_000;

type HostRecord = SocialShellState & {
  /** A snapshot has been read at least once. */
  loaded: boolean;
  projects: HostProject[];
  /** The project list has been read, so a filter that names no listed project is stale. */
  projectsRead?: boolean;
  /** The AI and sending switches below were read from the Host, not assumed. */
  switchesRead?: boolean;
  /** The Host's own two sending flags; content leaves only when it is enabled and not stopped. */
  sendingEnabled?: boolean;
  stopped?: boolean;
  /** Undefined until the accounts have been read. */
  setup?: SocialSetupFacts;
};

type SnapshotFacts = NonNullable<Awaited<ReturnType<SocialClient["sectionSnapshot"]>>["snapshot"]>;

/** Which account needs a sign-in before Social can do anything; undefined when one already works. */
function signInNeed({ accounts = [], capabilities }: SnapshotFacts): SocialSetupFacts["signIn"] {
  const now = Date.now();
  const signedOut = accounts.filter(
    (account) =>
      !account.connected ||
      accountHealth({
        account,
        capabilities: capabilities?.[account.id] ?? [],
        needsHuman: undefined,
        now,
      }).status === "error",
  );
  if (!signedOut.length || signedOut.length < accounts.length) return undefined;
  // The platform names an account at its first sign-in, so an id means it was connected before.
  const earlier = signedOut.filter((account) => account.connected || account.platformId);
  const choices = earlier.length ? earlier : signedOut;
  return {
    again: earlier.length > 0,
    ...(choices.length === 1 ? { account: { id: choices[0].id, name: choices[0].name } } : {}),
  };
}

/** What the shell keeps from a Host snapshot. `fresh` is false when a switch was used meanwhile. */
function hostFacts(snapshot: SnapshotFacts, fresh: boolean): Partial<HostRecord> {
  return {
    loaded: true,
    unreachable: false,
    hostOnline: snapshot.hostOnline,
    setup: snapshot.accounts && {
      hasAccount: snapshot.accounts.some((account) => account.connected),
      aiModelChosen: !!snapshot.policies?.global.agent,
      signIn: signInNeed(snapshot),
    },
    ...(fresh
      ? {
          switchesRead: true,
          aiStopped: snapshot.aiStopped === true,
          sendingEnabled: snapshot.sendingEnabled,
          stopped: snapshot.stopped,
        }
      : {}),
  };
}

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

function readSavedProjects(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SAVED_PROJECTS_KEY) ?? "{}");
    if (!saved || typeof saved !== "object") return {};
    return Object.fromEntries(
      Object.entries(saved).filter((entry): entry is [string, string] => !!entry[1]),
    );
  } catch {
    return {};
  }
}

function writeSavedProjects(projects: Record<string, string>): void {
  try {
    localStorage.setItem(SAVED_PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    /* Storage is unavailable: the filter lasts for this session only. */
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
  setup?: SocialSetupFacts;
  loaded: boolean;
  /** The sending and AI switches of this Host are not known yet, so no state may be shown. */
  checking: boolean;
  /** Host discovery failed or no Host is connected, as a sentence. Empty when the workspace is usable. */
  problem: string;
  selectWorkspace(choice: WorkspaceChoice): void;
  selectHost(machineId: string): void;
  setAiStopped(stopped: boolean): void;
  /** Turns all sending of the selected Host on or off. Rejects when the Host refuses. */
  setSending(on: boolean): Promise<void>;
  retry(): void;
  shellFor(machineId: string): SocialShellState;
  projectFor(machineId: string): string | undefined;
  projectsFor(machineId: string): HostProject[];
};

/**
 * Workspace of the Social surface: which computer and project are selected, their shell facts
 * (scheduler, sending, AI stop) and the Host's projects. It starts with all projects; a chosen
 * project is remembered per Host. Each Host keeps its own record, so a Host switch restores that
 * Host's choices. Results that arrive for a Host the user already left are dropped.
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
  const [projectFilters, setProjectFilters] = useState(readSavedProjects);
  /** Per Host, bumped by every local sending or AI switch: a read that started before cannot undo it. */
  const switchWrites = useRef<Record<string, number>>({});

  const updateHost = useCallback((machineId: string, patch: Partial<HostRecord>) => {
    setHosts((previous) => ({
      ...previous,
      [machineId]: { ...EMPTY_HOST, ...previous[machineId], ...patch },
    }));
  }, []);
  const updateSwitches = useCallback(
    (machineId: string, patch: Partial<HostRecord>) => {
      switchWrites.current[machineId] = (switchWrites.current[machineId] ?? 0) + 1;
      updateHost(machineId, patch);
    },
    [updateHost],
  );
  /** Reads a Host's facts, and reads them again when a switch changed meanwhile. */
  const readHost = useCallback(
    async (machineId: string, host: SocialClient, alive: () => boolean) => {
      let fresh = false;
      while (!fresh) {
        const stamp = switchWrites.current[machineId];
        const { snapshot } = await host.sectionSnapshot({ section: "accounts", limit: 1 });
        if (!alive()) return;
        if (!snapshot) throw new Error("The Host returned no snapshot.");
        fresh = stamp === switchWrites.current[machineId];
        updateHost(machineId, hostFacts(snapshot, fresh));
      }
    },
    [updateHost],
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Discovers the Hosts this app can reach, on mount and on every explicit retry; `alive` drops an answer that arrives after a newer attempt.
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

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads the selected Host's projects and scheduler state over RPC; `alive` drops the answer of a Host that is no longer selected.
  useEffect(() => {
    if (!client) return;
    let alive = true;
    remoteRequest<HostProject[]>(machineId, "projects.list", {}).then(
      (list) => {
        if (alive) updateHost(machineId, { projects: list, projectsRead: true });
      },
      () => undefined,
    );
    readHost(machineId, client, () => alive).catch(() => {
      if (alive) updateHost(machineId, { loaded: true, unreachable: true, hostOnline: false });
    });
    return () => {
      alive = false;
    };
  }, [client, machineId, attempt, readHost, updateHost]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refreshes the Host's AI state while the window is in the foreground, so a stop or resume made by an agent, the phone or another window shows here.
  useEffect(() => {
    if (!client) return;
    let alive = true;
    const poll = startForegroundPolling(
      () => readHost(machineId, client, () => alive).catch(() => undefined),
      AI_STATE_POLL_MS,
      { immediate: false },
    );
    return () => {
      alive = false;
      poll.stop();
    };
  }, [client, machineId, readHost]);

  const shellFor = useCallback(
    (id: string): SocialShellState => {
      const record = hosts[id] ?? EMPTY_HOST;
      return {
        hostOnline: record.hostOnline,
        unreachable: record.unreachable,
        aiStopped: record.aiStopped,
        ...(record.sendingEnabled === undefined
          ? {}
          : { sendingOn: record.sendingEnabled && !record.stopped }),
      };
    },
    [hosts],
  );
  const projectFor = useCallback(
    (id: string): string | undefined => {
      const chosen = projectFilters[id];
      const record = hosts[id] ?? EMPTY_HOST;
      if (!chosen) return undefined;
      // A removed project must not keep filtering lists to nothing.
      return record.projectsRead && !record.projects.some((project) => project.id === chosen)
        ? undefined
        : chosen;
    },
    [hosts, projectFilters],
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
      const { [next.machineId]: _before, ...others } = projectFilters;
      const filters = next.projectId ? { ...others, [next.machineId]: next.projectId } : others;
      setProjectFilters(filters);
      writeSavedProjects(filters);
    },
    [projectFilters, selectHost],
  );
  const setAiStopped = useCallback(
    (stopped: boolean) => {
      if (machineId) updateSwitches(machineId, { aiStopped: stopped });
    },
    [machineId, updateSwitches],
  );

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  const current = hosts[machineId] ?? EMPTY_HOST;
  const setSending = async (on: boolean) => {
    if (!client) return;
    // Allow first: if the second call fails the Host is still stopped and sends nothing.
    if (on && !current.sendingEnabled) {
      await client.request("execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" });
      updateSwitches(machineId, { sendingEnabled: true });
    }
    if (on && current.stopped === false) return;
    const { stopped } = await client.request<{ stopped: boolean }>("execution.stop", {
      stopped: !on,
    });
    updateSwitches(machineId, { stopped });
    if (stopped === on) throw new Error(t("The computer kept its earlier setting."));
  };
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
    setup: current.setup,
    loaded: current.loaded,
    // A Host that never answered is offline, not being checked.
    checking: !current.loaded || (current.hostOnline && !current.switchesRead),
    problem: error,
    selectWorkspace,
    selectHost,
    setAiStopped,
    setSending,
    retry,
    shellFor,
    projectFor,
    projectsFor,
  };
}
