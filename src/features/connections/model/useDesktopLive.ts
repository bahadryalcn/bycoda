import { invoke } from "@tauri-apps/api/core";
import { setHostPushEvents } from "../../../shared/lib/hostPushEvents";
import { setOwnerAt } from "../../../shared/lib/ownerAt";
import { userPresent } from "../../../shared/lib/userPresence";
import { takeVoiceActivityReport } from "../../../shared/lib/voiceActivity";
import { flushEditorDrafts } from "../../files/public/editorDraftFlush";
import type { Session } from "../../sessions/public/session";
import { useEffect, useRef, type MutableRefObject } from "react";

import {
  DESKTOP_LIVE_MS,
  runDesktopLiveTick,
  supportsDesktopLive,
  type DesktopLiveBeat,
  type DesktopLiveResult,
} from "./desktopLive";
import type { DesktopInboxReply } from "../../inbox/model/remoteInbox";
import { readRemoteInboxList } from "./desktopInboxOperation";
import { loadRemoteCapabilities, remoteRequest } from "./connections";
import { isLocalSyncMachine } from "./localSync";
import { desktopInstanceId, desktopLifetimeId } from "./desktopInstance";
import type { RemoteMachine } from "./protocol";
import { buildMobileProjectDirectory } from "../../projects/public/mobileProjectDirectory";
import { withMobileProjectLogos } from "../../projects/public/mobileProjectLogos";
import {
  getRemoteGrantEpoch,
  runRemoteGroupLockJob,
  type RemoteGroupLockReply,
} from "../../group-lock/public/remoteGroupLock";

const MACHINE_RECHECK_MS = 15_000;
// One identity per WebView, stable across StrictMode remounts and app restarts.
const desktopClientId = desktopInstanceId();

/** Tells the local Host this desktop is alive, which folders it has open, and runs the jobs only
 * this window can run (phone unlocks, inbox reads). Plain interval: it must keep ticking while
 * the window is hidden. */
export function useDesktopLive(
  sessionsRef: MutableRefObject<Session[]>,
  hostReachable: MutableRefObject<boolean>,
): void {
  const state = useRef({
    beat: {} as DesktopLiveBeat,
    inboxResults: new Map<string, DesktopInboxReply>(),
    inboxRunning: new Set<string>(),
    groupLockResults: new Map<string, RemoteGroupLockReply>(),
    groupLockRunning: new Set<string>(),
  });
  // Reason: one interval for the window's lifetime; it reads the latest sessions through refs.
  useEffect(() => {
    let stopped = false;
    let running = false;
    let machineId: string | undefined;
    let checkedAt = 0;
    let lastFailure: string | undefined;
    let lifetimeId: string | undefined;
    let lifetimeResolved = false;
    const { beat, inboxResults, inboxRunning } = state.current;

    let directoryInputs: { id: string; cwd: string }[] = [];
    let directoryPaths: string[] = [];
    const projectDirectory = () => {
      const sessions = sessionsRef.current;
      if (
        !directoryInputs.length ||
        sessions.length !== directoryInputs.length ||
        sessions.some(
          (session, i) =>
            session.id !== directoryInputs[i]?.id || session.cwd !== directoryInputs[i]?.cwd,
        )
      ) {
        directoryInputs = sessions.map(({ id, cwd }) => ({ id, cwd }));
        directoryPaths = sessions.map((session) => session.cwd);
      }
      // The builder also tracks stored privacy/layout inputs, and logos may finish
      // loading without a session change. Their caches retain object identity.
      return withMobileProjectLogos(buildMobileProjectDirectory(directoryPaths));
    };
    const tick = async () => {
      if (running || !hostReachable.current) return;
      running = true;
      try {
        if (!machineId || Date.now() - checkedAt > MACHINE_RECHECK_MS) {
          checkedAt = Date.now();
          machineId = undefined;
          const machines = await invoke<RemoteMachine[]>("remote_machines");
          const machine = (Array.isArray(machines) ? machines : []).find(isLocalSyncMachine);
          if (!machine || stopped) return;
          const capabilities = await loadRemoteCapabilities(machine.environmentId);
          if (!supportsDesktopLive(capabilities) || stopped) return;
          machineId = machine.id;
        }
        if (!lifetimeResolved) {
          lifetimeId = await desktopLifetimeId();
          lifetimeResolved = true;
          if (stopped) return;
        }
        const id = machineId;
        await runDesktopLiveTick({
          clientId: desktopClientId,
          userActive: userPresent,
          voiceActiveAge: takeVoiceActivityReport,
          hostPush: setHostPushEvents,
          ownerAt: setOwnerAt,
          request: (payload) =>
            remoteRequest<DesktopLiveResult>(id, "sessions.desktopLive", payload),
          flushEditors: flushEditorDrafts,
          projectDirectory,
          beat,
          groupLock: {
            results: state.current.groupLockResults,
            running: state.current.groupLockRunning,
            epoch: () => getRemoteGrantEpoch(lifetimeId),
            lifetimeId: () => lifetimeId,
            run: runRemoteGroupLockJob,
          },
          inbox: {
            jira: async (operation, deadline) =>
              (await import("../../inbox/model/jiraMobileBridge")).executeRemoteJiraBoard(
                operation,
                deadline,
              ),
            invoke: (command, args) => invoke(command, args),
            list: async (projects, query, options) => {
              const { inboxListIsFresh, listInboxItems, peekInboxList } =
                await import("../../inbox/model/githubTasks");
              // A cache miss still forces: per-repository reads otherwise reuse any older copy.
              return readRemoteInboxList(
                {
                  fresh: (value, maxAgeMs) =>
                    inboxListIsFresh(projects, value, Date.now(), maxAgeMs),
                  peek: (value) => peekInboxList(projects, value),
                  read: (value) => listInboxItems(projects, value, { force: true }),
                },
                query,
                options,
              );
            },
            results: inboxResults,
            running: inboxRunning,
            onNotesChanged: async () => {
              const { invalidateNotes, NOTES_CHANGED_EVENT } = await import("../../notes/notes");
              invalidateNotes();
              window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
            },
          },
        });
        lastFailure = undefined;
      } catch (error) {
        // A failure is named once per reason.
        const reason = String(error);
        if (reason !== lastFailure) console.warn("Desktop live beat failed", error);
        lastFailure = reason;
        machineId = undefined; // Host unreachable; the next tick looks again.
        setHostPushEvents(undefined); // The Host cannot push now, so the account copy resumes.
        setOwnerAt(undefined);
        beat.idleAt = undefined;
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => void tick(), DESKTOP_LIVE_MS);
    void tick();
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [sessionsRef, hostReachable]);
}
