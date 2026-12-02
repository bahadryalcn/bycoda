import { Text } from "../../shared/ui/Text";
import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useFormat, useT } from "../../shared/i18n";
import { useMinuteNow } from "../../shared/hooks/useMinuteNow";
import { useSession } from "../../features/sessions/public/sessionsStore";
import { sessionWorkedMs } from "../../features/sessions/public/sessionActivity";
import { isRemoteProjectPath } from "../../features/projects/model/recents";
import {
  loadLocalWorkedMs,
  loadRemoteWorkedMs,
} from "../../features/connections/model/remoteWorkedTime";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";

/** Completed work and the current turn's elapsed work in the session detail card. */
export function SessionDetailTimes({
  session,
  runningSince,
}: {
  session: SessionSummary;
  /** Start of the turn still running, added to the finished turns. */
  runningSince?: number;
}) {
  const t = useT();
  const format = useFormat();
  const now = useMinuteNow();
  const live = useSession(session.id);
  const loaded =
    live?.cwd === session.cwd && !live.historyPartial && !live.historyLoading ? live : undefined;
  const [stored, setStored] = useState<number | null>(null);
  const canRead = session.workedMs === undefined && !loaded && isTauri();
  const remote = isRemoteProjectPath(session.cwd);
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    // The card mounts on hover, so each open reads one session's turn metadata from
    // its owner: the local store, or the Host of a remote project.
    (remote ? loadRemoteWorkedMs(session.cwd, session.id) : loadLocalWorkedMs(session.id)).then(
      (ms) => {
        if (current) setStored(ms);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [canRead, remote, session.cwd, session.id]);
  const finished = session.workedMs ?? (loaded ? sessionWorkedMs(loaded) : canRead ? stored : null);
  const worked =
    finished === null
      ? null
      : finished + (runningSince !== undefined ? Math.max(0, now - runningSince) : 0);

  if (worked === null) return null;
  return (
    <Text as="div" size="caption" tone="secondary" className="mt-(--ui-space-2) tabular-nums">
      {t("{p0} worked", { p0: format.formatDuration(worked) })}
    </Text>
  );
}
