import { remoteSessionFor } from "../../../features/connections/model/connections";
import {
  localHostSessionRow,
  subscribeLocalHost,
} from "../../../features/connections/model/localHostState";
import {
  isRemoteTurnStopping,
  observeRemoteStop,
  subscribeRemoteStopping,
} from "../../../features/connections/model/remoteTurnStop";
import { isPreparingHandoff } from "../../../features/sessions/model/handoff";
import type { Session } from "../../../features/sessions/model/session";
import { hasRunningOrchestration } from "../../../features/sessions/model/sessionRemoval";
import { t } from "../../../shared/i18n";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { confirmInApp } from "../../../shared/model/appConfirm";
import { toast } from "../../../shared/ui/ToastRegion";
import { shownRun } from "../control/shownRuns";

export function runningForRemoval(id: string, sessions: readonly Session[]): boolean {
  const remote = remoteSessionFor(id);
  const open = sessions.find((session) => session.id === id);
  return Boolean(
    shownRun(remote ?? id) ||
    (!remote && localHostSessionRow(id)?.summary.status === "running") ||
    (open && (open.busy || isPreparingHandoff(open))) ||
    hasRunningOrchestration(id),
  );
}

/** Only a single-chat action can ask to stop the displayed run. */
export function confirmStopForRemoval(label: string, mode: "archive" | "delete") {
  const archiving = mode === "archive";
  const effect = t("“{p0}” is still working. Its current turn will be stopped first.", {
    p0: truncateGraphemes(label, 80),
  });
  return confirmInApp({
    title: archiving ? t("Stop and archive conversation?") : t("Stop and delete conversation?"),
    message: archiving
      ? effect
      : [
          effect,
          t("This conversation and its history will be permanently deleted. This can’t be undone."),
        ].join(" "),
    confirmLabel: archiving ? t("Stop and archive") : t("Stop and delete"),
    tone: "danger",
  });
}

/** Wait for Stop to settle. Only the Host can distinguish stale status from live work. */
export async function waitForRemovalStop(id: string, local: boolean) {
  if (!isRemoteTurnStopping(id)) return;
  await new Promise<void>((resolve) => {
    const unsubscribe = subscribeRemoteStopping(() => {
      if (isRemoteTurnStopping(id)) return;
      unsubscribe();
      unlist?.();
      resolve();
    });
    // A closed chat has no pane to report completion. Stop also rechecks at timeout.
    const observe = () => {
      const row = localHostSessionRow(id);
      if (row) observeRemoteStop(id, row.summary);
    };
    const unlist = local ? subscribeLocalHost(observe) : undefined;
    if (local) observe();
  });
}

/** The initial selection can change while a dialog or a previous write is pending. */
export async function removeIdleSessions(
  ids: readonly string[],
  sessions: { current: Session[] },
  remove: (id: string) => Promise<boolean>,
  skipped = 0,
) {
  for (const id of ids) {
    if (runningForRemoval(id, sessions.current)) {
      skipped++;
      continue;
    }
    if (await remove(id)) continue;
    if (!runningForRemoval(id, sessions.current)) break;
    skipped++;
  }
  if (skipped)
    toast.show({
      tone: "warning",
      message:
        skipped === 1
          ? t("1 running conversation was skipped.")
          : t("{p0} running conversations were skipped.", { p0: skipped }),
    });
}
