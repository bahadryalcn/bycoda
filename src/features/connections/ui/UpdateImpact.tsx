import { useEffect, useState, useSyncExternalStore } from "react";
import { formatNumber, useT } from "../../../shared/i18n";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { InlineError } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { getSessions, subscribeSessionCommits } from "../../sessions/public/sessionsStore";
import { loadAutoContinueInterrupted } from "../../settings/public/settings";
import { remoteBackoffDelay } from "../model/remotePollingPolicy";
import { MachineUpdateList, type MachineUpdateItem } from "./MachineUpdateList";
import {
  readUpdateImpact,
  type UpdateMachineImpact,
  type UpdateTarget,
} from "../model/updateImpact";

function subscribeDesktopActivity(listener: () => void) {
  return subscribeSessionCommits(listener);
}

const noDesktopWork: readonly string[] = [];
let desktopWork = noDesktopWork;
function readDesktopActivity(): readonly string[] {
  const ids = getSessions()
    .filter((session) => session.busy && !session.continuingElsewhere && !session.worktreeRemoved)
    .map((session) => session.id);
  if (ids.length !== desktopWork.length || ids.some((id, index) => id !== desktopWork[index]))
    desktopWork = ids;
  return desktopWork;
}

type ImpactView = {
  rows?: UpdateMachineImpact[];
  /** No usable reading at all: the gating below treats the activity as unknown. */
  failed: boolean;
  /** The last reading in `rows` is kept, but the newest refresh did not succeed. */
  stale: boolean;
};

/** Shared update preview. Only the explicitly named target is changed. */
export function UpdateImpact({ target }: { target: UpdateTarget }) {
  const [view, setView] = useState<ImpactView>({ failed: false, stale: false });
  const machineId = typeof target === "object" ? target.machineId : target;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Poll Host activity while confirmation is mounted; stop its timer, skip timed reads while hidden and ignore late snapshots on close.
  useEffect(() => {
    let closed = false;
    let running = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setView({ failed: false, stale: false });
    const refresh = async () => {
      if (closed || running) return;
      running = true;
      try {
        const next = await readUpdateImpact(
          machineId === "app" || machineId === "local-host" ? machineId : { machineId },
          (row) => {
            if (closed) return;
            setView((current) => ({
              ...current,
              rows: [...(current.rows?.filter((item) => item.id !== row.id) ?? []), row],
              failed: current.failed && !(machineId === "app" ? row.local : row.affected),
            }));
          },
        );
        failures = 0;
        if (!closed)
          setView({
            rows: next,
            failed: !next.some((row) => (machineId === "app" ? row.local : row.affected)),
            stale: false,
          });
      } catch {
        failures += 1;
        // Keep the last reading (and its warning) when there is one; only a first failure is unknown.
        if (!closed)
          setView((current) =>
            current.rows ? { ...current, stale: true } : { failed: true, stale: false },
          );
      } finally {
        running = false;
        // Ten seconds while healthy; repeated failures back off, never faster than that.
        if (!closed)
          timer = setTimeout(
            () => {
              if (!document.hidden) void refresh();
            },
            Math.max(10_000, remoteBackoffDelay(failures)),
          );
      }
    };
    const onVisible = () => {
      if (document.hidden || closed) return;
      clearTimeout(timer);
      void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    void refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [machineId]);
  return target === "app" ? (
    <AppUpdateImpact rows={view.rows} failed={view.failed} stale={view.stale} />
  ) : (
    <UpdateImpactDetails rows={view.rows} failed={view.failed} stale={view.stale} target={target} />
  );
}

function AppUpdateImpact({
  rows,
  failed,
  stale,
}: {
  rows?: UpdateMachineImpact[];
  failed: boolean;
  stale: boolean;
}) {
  const desktopSessions = useSyncExternalStore(subscribeDesktopActivity, readDesktopActivity);
  return (
    <UpdateImpactDetails
      rows={rows}
      failed={failed}
      stale={stale}
      target="app"
      desktopSessions={desktopSessions}
    />
  );
}

export function UpdateImpactDetails({
  rows,
  failed = false,
  stale = false,
  target,
  desktopSessions = noDesktopWork,
}: {
  rows?: UpdateMachineImpact[];
  failed?: boolean;
  /** Rows are from an earlier successful read; say so beside them. */
  stale?: boolean;
  target: UpdateTarget;
  desktopSessions?: readonly string[];
}) {
  const t = useT();
  const app = target === "app";
  const local = rows?.find((row) => row.local);
  const affected = rows?.find((row) => row.affected);
  const desktopRunning = local?.desktopSessionIds
    ? new Set([...desktopSessions, ...local.desktopSessionIds]).size
    : Math.max(desktopSessions.length, local?.desktopRunning ?? 0);
  const localRunning =
    Math.max(0, (local?.running ?? 0) - (local?.desktopRunning ?? 0)) + desktopRunning;
  // Another computer that updates along is named even while it is idle or unreachable.
  const others = app
    ? (rows ?? [])
        .filter((row) => !row.local && (row.affected || (row.running ?? 0) > 0))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  // An app update also restarts the Hosts it updates: this computer's and the affected ones.
  const interrupted = app
    ? others.reduce((total, row) => total + (row.affected ? (row.running ?? 0) : 0), localRunning)
    : (affected?.running ?? 0);
  const unknown = app ? failed || local?.running === null : failed || affected?.running === null;
  const checking = !app && !affected && !failed;
  if (!others.length && !interrupted && !unknown && !checking && !stale) return null;
  const activity = (running: number) =>
    running > 0 ? t("{p0} running", { p0: formatNumber(running) }) : t("Idle");
  const items: MachineUpdateItem[] = app
    ? [
        {
          id: local?.id ?? "this-computer",
          name: "",
          local: true,
          status:
            (failed || !local || local.running === null) && !localRunning
              ? t("Unknown")
              : activity(localRunning),
        },
        ...others.map((row) => ({
          id: row.id,
          name: row.name,
          local: false,
          status: !row.affected
            ? t("No update on this machine")
            : row.running === null
              ? t("Updates when it is back")
              : activity(row.running),
        })),
      ]
    : [];
  const continues = loadAutoContinueInterrupted();
  const continuing = t(
    "Sessions pause during the update and continue on their own afterwards. Running shells end.",
  );
  return (
    <div className="flex flex-col gap-3">
      {stale ? (
        <InlineError>
          {t("Could not refresh machine activity. Showing the last known activity.")}
        </InlineError>
      ) : null}
      {items.length ? <MachineUpdateList items={items} /> : null}
      {checking ? <LoadingText delay={false}>{t("Checking machine activity…")}</LoadingText> : null}
      {/* Work that continues by itself needs no warning when verified; unknown activity always warns. */}
      {app && interrupted > 0 && continues ? (
        <Text as="p" size="secondary" tone="secondary">
          {continuing}
        </Text>
      ) : null}
      {unknown || (interrupted > 0 && !(app && continues)) ? (
        <Alert
          tone="warning"
          title={
            unknown
              ? t("Machine activity could not be checked.")
              : t("Sessions that may be interrupted: {p0}.", { p0: formatNumber(interrupted) })
          }
        >
          {unknown
            ? t("Unverified activity may also be interrupted.")
            : continues
              ? continuing
              : t("Session history is kept. Interrupted work may require resuming.")}
        </Alert>
      ) : null}
    </div>
  );
}
