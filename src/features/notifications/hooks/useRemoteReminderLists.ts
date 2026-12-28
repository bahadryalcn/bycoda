import { useEffect, useRef, useState } from "react";
import type { SessionRemindersListResult } from "../../../shared/model/host-contracts/session-reminders";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import {
  listRemoteReminders,
  remoteReminderId,
  type SessionReminder,
} from "../../sessions/public/sessionReminders";

export type ReminderRow = {
  project: string;
  session: { id: string; title: string; harness: string };
  fresh?: boolean;
};

/** Only this computer sends sessions.desktopLive. Remote machine.changes streams do
 * not carry remindersRevision, so recheck once per remote Host, even while unfocused
 * (the native banner is owed for only one minute). Never claim delivery here. */
const REMOTE_REFRESH_MS = 15_000;

export function remoteReminderIndex(rows: readonly ReminderRow[]) {
  const owners = new Set<string>();
  const byId = new Map<string, ReminderRow>();
  for (const row of rows) {
    const owner = parseRemotePath(row.project)?.environmentId;
    if (!owner) continue;
    if (row.fresh !== false) owners.add(owner);
    byId.set(remoteReminderId(owner, row.session.id), row);
  }
  return { scope: [...owners].sort().join("\n"), byId };
}

export function useRemoteReminderLists(scope: string) {
  const [lists, setLists] = useState(new Map<string, SessionRemindersListResult>());
  const refresh = useRef<(owner?: string) => Promise<void>>(async () => {});

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follow the reachable Hosts represented by the rail, not every session status change.
  useEffect(() => {
    if (!scope) return;
    const active = scope.split("\n");
    const requests = new Map<string, symbol>();
    async function read(owner: string, force: boolean) {
      if (!force && requests.has(owner)) return;
      const request = Symbol();
      requests.set(owner, request);
      try {
        const next = await listRemoteReminders(owner);
        if (requests.get(owner) !== request) return;
        setLists((current) => {
          const previous = current.get(owner);
          if (!next) {
            if (!previous) return current;
            const copy = new Map(current);
            copy.delete(owner);
            return copy;
          }
          // The request token handles late replies. A restarted Host can begin
          // at a lower revision after a clock correction.
          if (previous?.revision === next.revision) return current;
          return new Map(current).set(owner, next);
        });
      } catch {
        // A lost link says nothing about reminders. Keep the last confirmed snapshot.
      }
      if (requests.get(owner) === request) requests.delete(owner);
    }
    const tick = () => {
      for (const owner of active) void read(owner, false);
    };
    refresh.current = async (owner) => {
      await Promise.all(active.filter((id) => !owner || id === owner).map((id) => read(id, true)));
    };
    tick();
    const timer = setInterval(tick, REMOTE_REFRESH_MS);
    const release = subscribeRemoteRecovered(tick);
    window.addEventListener("focus", tick);
    return () => {
      requests.clear();
      refresh.current = async () => {};
      clearInterval(timer);
      release();
      window.removeEventListener("focus", tick);
    };
  }, [scope]);
  return { lists, refresh };
}

export function combineReminders(
  local: SessionReminder[],
  lists: ReadonlyMap<string, SessionRemindersListResult>,
  byId: ReadonlyMap<string, ReminderRow>,
) {
  // Cache only times and ids. Resolve titles from the current, privacy-filtered rail.
  const reminders: SessionReminder[] = [];
  for (const [owner, snapshot] of lists) {
    for (const item of snapshot.reminders) {
      const sessionId = remoteReminderId(owner, item.sessionId);
      const row = byId.get(sessionId);
      if (!row) continue;
      reminders.push({
        sessionId,
        dueAt: item.dueAt,
        firedAt: item.firedAt ?? null,
        cwd: row.project,
        title: row.session.title,
        harness: row.session.harness as SessionReminder["harness"],
      });
    }
  }
  return reminders.length ? [...local, ...reminders] : local;
}
