import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { RemoteMachine } from "../../connections";
import { localHostRequest } from "../../connections/public/localHost";
import { useReloadOnMachineReconnect } from "../../connections/public/useReloadOnReconnect";
import {
  composerDraftsLoaded,
  flushComposerDrafts,
  subscribeComposerDraftLoadState,
} from "../data/composerDraftStore";
import {
  hasUnsentComposerDraft,
  subscribeComposerDraftPresence,
  subscribeComposerDrafts,
  UNSENT_ROW_PREFIX,
  unsentRowIds,
} from "../model/draftCache";

export function draftPresenceChanged(
  previous: readonly string[] | undefined,
  next: readonly string[],
): boolean {
  return (
    previous === undefined ||
    JSON.stringify([...new Set(previous)].sort()) !== JSON.stringify([...new Set(next)].sort())
  );
}

/** Only the main window owns the shared persisted `composer_drafts` table; secondary windows report only their own edits and clear on close. */
export function isPrimaryDraftPresenceWindow(label: string): boolean {
  return label === "main";
}

const REPORT_INTERVAL_MS = 30_000;

/** Full snapshots only after successful hydration; failures retain Host's last conservative state. */
export function useDraftPresenceReporter(): void {
  const [environmentId, setEnvironmentId] = useState<string>();
  const reconnect = useRef<() => void>(() => {});
  useReloadOnMachineReconnect(environmentId, () => reconnect.current(), { active: true });
  // App lifetime subscription: capture live edits before child composers mount.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the composer draft cache subscription and the Host draft-presence report timer in step while the app is open
  useEffect(() => {
    if (!isTauri()) return;
    const windowLabel = getCurrentWindow().label;
    const clientId = `desktop:${windowLabel}`;
    const isPrimary = isPrimaryDraftPresenceWindow(windowLabel);
    let reportRemote: ((clientId: string, ids: readonly string[]) => Promise<void>) | undefined;
    // Other machines' conversations typed into here: their Hosts mark them Draft too.
    const reportRemoteDrafts = async (sessionIds: readonly string[]) => {
      const connections = await import("../../connections/public/connections");
      reportRemote ??= connections.createRemoteDraftReporter();
      await reportRemote(
        clientId,
        // Unsent messages already use the id of their chat.
        isPrimary
          ? [...connections.boundDraftSessionIds(sessionIds), ...unsentRowIds()]
          : connections.boundDraftSessionIds(sessionIds),
      );
    };
    const known = new Set<string>();
    let loaded = !isPrimary,
      stopped = false,
      flight = false,
      rerun = false;
    // `undefined` means the Host has not confirmed the current snapshot; ticks and visibility retry it.
    let previous: string[] | undefined,
      lastReport = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sendLocalReport = async (sessionIds: string[]) => {
      const target = await invoke<RemoteMachine | null>("local_host_connect");
      if (!target) return false;
      setEnvironmentId(target.environmentId);
      const { remoteRequest } = await import("../../connections/public/connections");
      await remoteRequest(
        target.id,
        "drafts.presence.report",
        {
          clientId,
          sessionIds,
          complete: true,
        },
        false,
        false,
        target.environmentId,
      );
      return true;
    };
    const run = async () => {
      if (stopped || !composerDraftsLoaded()) return;
      // A change during an in-flight report reruns once after it settles instead of being dropped.
      if (flight) {
        rerun = true;
        return;
      }
      flight = true;
      try {
        if (!loaded) {
          await flushComposerDrafts();
          const { drafts: rows } = await localHostRequest<{
            drafts: Array<{ sessionId: string }>;
          }>("composerDrafts.list", { scope: "ids" });
          if (!Array.isArray(rows) || rows.some((row) => typeof row?.sessionId !== "string"))
            return;
          for (const row of rows)
            if (!row.sessionId.startsWith(UNSENT_ROW_PREFIX)) known.add(row.sessionId);
          loaded = true;
        }
        const sessionIds = (isPrimary ? [...new Set([...known, ...unsentRowIds()])] : [...known])
          .filter(hasUnsentComposerDraft)
          .sort();
        void reportRemoteDrafts(sessionIds).catch(() => {});
        if (
          !draftPresenceChanged(previous, sessionIds) &&
          Date.now() - lastReport < REPORT_INTERVAL_MS
        )
          return;
        try {
          const sent = await sendLocalReport(sessionIds);
          if (!sent || stopped) {
            previous = undefined;
            return;
          }
        } catch (error) {
          previous = undefined;
          throw error;
        }
        previous = sessionIds;
        lastReport = Date.now();
      } finally {
        flight = false;
        if (rerun && !stopped) {
          rerun = false;
          schedule();
        }
      }
    };
    // Secondary windows share `composer_drafts` with `desktop:main`. Release their window-scoped
    // snapshot on close so closed windows never leave stale Draft badges behind.
    let cleared = false;
    const clearSecondaryPresence = () => {
      if (isPrimary || cleared) return;
      cleared = true;
      void reportRemoteDrafts([]).catch(() => {});
      void sendLocalReport([]).catch(() => {});
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void run().catch(() => {});
      }, 400);
    };
    reconnect.current = () => {
      previous = undefined;
      schedule();
    };
    const unsubscribe = subscribeComposerDrafts((id) => {
      known.add(id);
      schedule();
    });
    const unsubscribePresence = subscribeComposerDraftPresence(schedule);
    const unsubscribeLoaded = subscribeComposerDraftLoadState(schedule);
    // Returning to a visible window refreshes or retries the snapshot without waiting for a tick.
    const onVisible = () => {
      if (!document.hidden) schedule();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", clearSecondaryPresence);
    schedule();
    // Heartbeats keep a confirmed snapshot fresh. A hidden window stays quiet unless its snapshot is
    // unconfirmed; draft edits and visibility recovery still report while hidden.
    const heartbeat = setInterval(() => {
      if (document.hidden && previous !== undefined) return;
      void run().catch(() => {});
    }, REPORT_INTERVAL_MS);
    return () => {
      stopped = true;
      reconnect.current = () => {};
      clearTimeout(timer);
      clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", clearSecondaryPresence);
      unsubscribe();
      unsubscribePresence();
      unsubscribeLoaded();
      clearSecondaryPresence();
    };
  }, []);
}
