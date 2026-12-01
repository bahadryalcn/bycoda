import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { startProviderAccountHostSync } from "../../../features/providers/public/providerAccountHostSync";
import { startModelEnabledHostSync } from "../../../features/sessions/model/modelEnabledHostSync";
import { startMachineProviderDefaultsSync } from "../../../features/sessions/model/machineProviderDefaultsSync";
import { startBykitHostSync } from "../../../features/host-tools/public/bykitHostSync";
import { startRendererModelRoutingAfterPaint } from "../../../features/model-routing/public/rendererBootstrap";
import {
  getShellSessions,
  sessionsRef,
  setSessions,
  subscribeShell,
} from "../../../features/sessions/model/sessionsStore";
import type { Session } from "../../../features/sessions/model/session";
import { useLocalHostReachable } from "../../../features/connections/model/useLocalHostReachable";
import { useDesktopLive } from "../../../features/connections/model/useDesktopLive";
import { startOwnerActivityReports } from "../../../features/connections/model/ownerActivity";
import { startLocalHostIndex } from "../../../features/connections/model/localHost";
import { registerOpenSessionFolders } from "../../../features/connections/model/sessionExecutionBinding";
import { useSharedLocalQueues } from "../../../features/connections/model/useSharedLocalQueues";
import type { HostSession } from "../../../features/connections/model/protocol";
import { remoteSessionFor } from "../../../features/connections/model/connections";
import {
  listedTabState,
  type ListedInput,
  type RemoteRailSession,
} from "../../../features/connections/model/remoteRailSessions";
import {
  forgetRemoteStatusReads,
  requestRemoteStatusRead,
} from "../../../features/connections/model/remoteStatusReads";
import { sessionNeedsInput } from "../../../features/sessions/model/session";
import { sessionIssue } from "../../../features/sessions/model/sessionIssue";
import {
  boundSessionState,
  keepUnchangedFields,
  remoteSessionState,
} from "../../../features/connections/model/remoteSessionState";
import { remoteSessionProject } from "../../../features/connections/model/sessionMachineTarget";
import {
  acknowledgedHostSessionBinding,
  hostSessionBinding,
  saveHostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import type { LinkedSessionUpdate } from "../../../features/inbox/model/linkedSessionUpdates";
import { t } from "../../../shared/i18n";
import { noteShownRun } from "../control/shownRuns";

export interface RemoteHostSync {
  localHostReachable: MutableRefObject<boolean>;
  linkedSessionUpdatesRef: MutableRefObject<ReadonlyMap<string, LinkedSessionUpdate>>;
  onRemoteSnapshot: (shellId: string, snapshot?: HostSession) => void;
  applyListedRunStates: (listed: readonly RemoteRailSession[]) => void;
  /** Open tabs whose machine's list is newer than their transcript: what they wait for. */
  listedInputs: ReadonlyMap<string, ListedInput>;
}

/** Forget the snapshot of every shell no longer in `sessions`. */
export function pruneClosedSnapshots(
  snapshots: Map<string, HostSession>,
  sessions: readonly Session[],
): void {
  if (!snapshots.size) return;
  const open = new Set(sessions.map((session) => session.id));
  for (const shellId of snapshots.keys()) if (!open.has(shellId)) snapshots.delete(shellId);
}

/** This computer's Host wiring (index, reachability, heartbeat) and the remote-snapshot handlers. */
export function useRemoteHostSync(): RemoteHostSync {
  useEffect(() => startProviderAccountHostSync(), []);
  useEffect(() => startModelEnabledHostSync(), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps this machine's provider defaults on its own Host so other devices start drafts with them
  useEffect(() => startMachineProviderDefaultsSync(), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Start delegation and catalog synchronization with the Host after the workspace paints.
  useEffect(() => startRendererModelRoutingAfterPaint(), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes the Settings bykit switch to the local Host while the workspace is mounted
  useEffect(() => startBykitHostSync(), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- timer reporting owner input to other connected Hosts while the workspace is mounted
  useEffect(() => startOwnerActivityReports(), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resolves this computer's Host and indexes its sessions while the workspace is mounted, so every local session has its owner
  useEffect(() => {
    registerOpenSessionFolders((id) => sessionsRef.current.find((s) => s.id === id)?.cwd);
    return startLocalHostIndex(
      () => getShellSessions().map((session) => session.cwd),
      subscribeShell,
    );
  }, []);
  const localHostReachable = useLocalHostReachable();
  useDesktopLive(sessionsRef, localHostReachable);
  useSharedLocalQueues(sessionsRef, setSessions, localHostReachable, subscribeShell);
  const linkedSessionUpdatesRef = useRef<ReadonlyMap<string, LinkedSessionUpdate>>(new Map());

  const lastRemoteSnapshot = useRef(new Map<string, HostSession>());
  const [listedInputs, setListedInputs] = useState<ReadonlyMap<string, ListedInput>>(new Map());
  // The listed version each entry of `listedInputs` came from.
  const listedVersions = useRef(new Map<string, number>());
  // A closed or deleted tab never reports an empty snapshot; drop the whole
  // transcript it last showed once its shell leaves the session list.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to the shell store while mounted to prune closed tabs' snapshots
  useEffect(
    () =>
      subscribeShell(() => pruneClosedSnapshots(lastRemoteSnapshot.current, getShellSessions())),
    [],
  );
  const onRemoteSnapshot = useCallback((shellId: string, snapshot?: HostSession) => {
    if (!snapshot) {
      lastRemoteSnapshot.current.delete(shellId);
      setSessions((current) =>
        current.map((entry) =>
          entry.id === shellId
            ? {
                ...entry,
                get title() {
                  return t("New remote session");
                },
                blocks: [],
                busy: false,
              }
            : entry,
        ),
      );
      return;
    }
    if (lastRemoteSnapshot.current.get(shellId) === snapshot) return;
    lastRemoteSnapshot.current.set(shellId, snapshot);
    noteShownRun(snapshot.session.id, snapshot);
    // The tab's own transcript is current again, so it decides what the tab waits for.
    if (snapshot.updatedAt >= (listedVersions.current.get(shellId) ?? 0))
      setListedInputs((current) => {
        if (!current.has(shellId)) return current;
        const next = new Map(current);
        next.delete(shellId);
        return next;
      });
    const shell = sessionsRef.current.find((entry) => entry.id === shellId);
    if (!shell) return;
    if (hostSessionBinding(shell)) {
      // Validate the owner and persist the acknowledged binding once, here,
      // before the display session changes. A mismatched owner throws to the
      // snapshot publisher without a storage write or a partial session update.
      const acknowledged = acknowledgedHostSessionBinding(
        shell,
        snapshot.session.id,
        snapshot.authorityGeneration,
      )!;
      const next = saveHostSessionBinding(boundSessionState(shell, snapshot), acknowledged);
      setSessions((current) =>
        current.map((entry) => (entry.id === shellId ? keepUnchangedFields(entry, next) : entry)),
      );
      return;
    }
    setSessions((current) => {
      const entry = current.find((candidate) => candidate.id === shellId);
      if (!entry) return current;
      const project = remoteSessionProject(entry);
      if (!project) return current;
      return current.map((candidate) =>
        candidate.id === shellId ? remoteSessionState(candidate, snapshot, project) : candidate,
      );
    });
  }, []);
  // The listed version each tab was last asked to read for, so one list change asks once.
  const statusReadsAsked = useRef(new Map<string, number>());
  // A hidden remote tab reads no transcript, so its run state comes from the machine's
  // list at once, and the tab reads its transcript once when the listed state (finished,
  // asking, failed, retrying) differs from what it shows; Activity then shows that state.
  const applyListedRunStates = useCallback((listed: readonly RemoteRailSession[]) => {
    const open = new Set(sessionsRef.current.map((session) => session.id));
    forgetRemoteStatusReads(open);
    for (const id of statusReadsAsked.current.keys())
      if (!open.has(id)) statusReadsAsked.current.delete(id);
    for (const { session, fresh } of listed) if (fresh) noteShownRun(session.id, session);
    const byHostId = new Map(listed.map((row) => [row.session.id, row]));
    const runStates = new Map<string, boolean>();
    const inputs = new Map<string, ListedInput>();
    listedVersions.current.clear();
    for (const session of sessionsRef.current) {
      // A local session has its Host id; a remote tab is bound to one.
      const row = byHostId.get(remoteSessionFor(session.id) ?? session.id);
      const state = listedTabState(row, lastRemoteSnapshot.current.get(session.id), {
        busy: !!session.busy,
        needsInput: sessionNeedsInput(session),
        issue: sessionIssue(session),
      });
      if (!state || !row) continue;
      runStates.set(session.id, state.busy);
      listedVersions.current.set(session.id, row.session.updatedAt);
      if (state.input !== "none" || sessionNeedsInput(session)) inputs.set(session.id, state.input);
      if (state.read && statusReadsAsked.current.get(session.id) !== row.session.updatedAt) {
        statusReadsAsked.current.set(session.id, row.session.updatedAt);
        requestRemoteStatusRead(session.id);
      }
    }
    setListedInputs((current) =>
      current.size === inputs.size && [...inputs].every(([id, input]) => current.get(id) === input)
        ? current
        : inputs,
    );
    if (!runStates.size) return;
    setSessions((current) => {
      let changed = false;
      const next = current.map((session) => {
        const busy = runStates.get(session.id);
        if (busy === undefined || !!session.busy === busy) return session;
        changed = true;
        // A finished host turn leaves no background wait behind.
        return busy
          ? { ...session, busy }
          : {
              ...session,
              busy,
              backgroundTasks: undefined,
              backgroundAgents: undefined,
              backgroundSince: undefined,
            };
      });
      return changed ? next : current;
    });
  }, []);

  return {
    localHostReachable,
    linkedSessionUpdatesRef,
    onRemoteSnapshot,
    applyListedRunStates,
    listedInputs,
  };
}
