import { isTauri } from "@tauri-apps/api/core";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Button } from "../../../shared/ui/Button";
import { errorText } from "../../../shared/lib/errors";
import { t, useLocale } from "../../../shared/i18n";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import type { NoticeAction } from "../../../shared/ui/Notice";
import { Progress } from "../../../shared/ui/Progress";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { Toast } from "../../../shared/ui/ToastRegion";
import { Check, Terminal } from "../../../shared/ui/icons";
import { logToastAnnouncement } from "../../notifications/public/notificationLog";
import { isPickerProviderVisible } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  HostBykitInstallError,
  checkHostBykitUpdate,
  describeBykitUpdateError,
  getHostBykitSnapshot,
  installHostBykitUpdate,
  loadHostBykitStatus,
  subscribeHostBykit,
  type HostBykitUpdateErrorCause,
} from "../../settings/public/hostBykitStatus";
import {
  cancelHarnessUpdateRun,
  checkInstalledHarnessVersions,
  confirmHarnessUpdatesInPlace,
  getHarnessUpdateSnapshot,
  runHarnessUpdate,
  subscribeHarnessUpdates,
  type HarnessUpdateRun,
} from "../model/harnessUpdateActions";
import {
  describeHarnessUpdateFailure,
  type HarnessUpdateFailure,
} from "../model/harnessUpdateFailure";
import {
  claimLaunchHarnessUpdateCheck,
  onHarnessUpdated,
  pendingHarnessUpdates,
  type HarnessUpdate,
} from "../model/harnessUpdates";

type BykitUpdate = {
  installed: string | null;
  latest: string;
};

type BykitUpdateRun =
  | { status: "idle" }
  | { status: "updating" }
  | { status: "updated"; version: string }
  | { status: "failed"; error: string; cause?: HostBykitUpdateErrorCause | null };

type LaunchUpdateCheck = {
  harnesses: HarnessUpdate[];
  bykit: BykitUpdate | null;
};

/**
 * Shared by every mount in this window: a StrictMode remount must reuse the
 * first run, since the launch claim it made cannot be taken twice.
 */
let launchCheck: Promise<LaunchUpdateCheck> | null = null;

function checkForLaunchUpdates(): Promise<LaunchUpdateCheck> {
  launchCheck ??= runLaunchCheck().catch(() => ({ harnesses: [], bykit: null }));
  return launchCheck;
}

/**
 * Checks whether bykit has an update waiting for manual approval (`autoUpdate === false`).
 * When automatic updates are enabled, the Host installs updates in the background silently.
 */
async function checkBykitLaunchUpdate(): Promise<BykitUpdate | null> {
  if (!isTauri()) return null;
  const current = await loadHostBykitStatus();
  if (!current || !current.available || current.autoUpdate !== false) return null;
  const checked =
    current.updateAvailable && current.latestVersion ? current : await checkHostBykitUpdate();
  if (!checked || !checked.updateAvailable || !checked.latestVersion) return null;
  return { installed: checked.version, latest: checked.latestVersion };
}

/**
 * Unprompted, so a lookup failure is left out silently. Every installed harness
 * is checked so Settings can list them all, while the toast offers only those
 * shown in the model picker (plus bykit when manual updates are selected).
 */
async function runLaunchCheck(): Promise<LaunchUpdateCheck> {
  if (!(await claimLaunchHarnessUpdateCheck())) return { harnesses: [], bykit: null };
  const [harnesses, bykit] = await Promise.all([
    // Serialize unprompted launch version checks so cold boot never spawns every CLI's `--version` at once.
    checkInstalledHarnessVersions({ serialInspections: true })
      .then((checks) =>
        pendingHarnessUpdates(checks).filter((update) => isPickerProviderVisible(update.harness)),
      )
      .catch(() => [] as HarnessUpdate[]),
    checkBykitLaunchUpdate().catch(() => null),
  ]);
  return { harnesses, bykit };
}

/** Checked once per app launch, in whichever window asks first. */
export function HarnessUpdateNotice() {
  useLocale();
  const [updates, setUpdates] = useState<HarnessUpdate[]>([]);
  const [bykitUpdate, setBykitUpdate] = useState<BykitUpdate | null>(null);
  const [bykitRun, setBykitRun] = useState<BykitUpdateRun>({ status: "idle" });
  const { runs } = useSyncExternalStore(
    subscribeHarnessUpdates,
    getHarnessUpdateSnapshot,
    getHarnessUpdateSnapshot,
  );
  const bykitShared = useSyncExternalStore(
    subscribeHostBykit,
    getHostBykitSnapshot,
    getHostBykitSnapshot,
  );

  // Mounted in every window, so the window that ran the update tells the
  // others to pick up the new CLI's models too.
  useEffect(() => {
    const unlisten = onHarnessUpdated((harness) => {
      void refreshHarnessCatalogs([harness], { force: true });
    }).catch(() => undefined);
    return () => {
      void unlisten.then((stop) => stop?.());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void checkForLaunchUpdates().then((next) => {
      if (cancelled) return;
      setUpdates(next.harnesses);
      setBykitUpdate(next.bykit);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const bykitState: BykitUpdateRun =
    bykitRun.status === "updated"
      ? bykitRun
      : bykitShared.updating || bykitRun.status === "updating"
        ? { status: "updating" }
        : bykitUpdate &&
            bykitShared.status &&
            !bykitShared.status.updateAvailable &&
            bykitShared.status.version === bykitUpdate.latest
          ? { status: "updated", version: bykitShared.status.version }
          : bykitRun;

  // Read from the store, not from the render: two updates can finish before the next render.
  const confirmsInRow = useStableCallback((harness: HarnessId, outcome: "updated" | "failed") => {
    if (!updates.some((update) => update.harness === harness)) return false;
    // A failed row stays open, so the notice says it even for a single update.
    if (outcome === "failed") return true;
    const latest = getHarnessUpdateSnapshot().runs;
    const isOpen = (update: HarnessUpdate) => latest[update.harness]?.status !== "updated";
    return (
      updates.some((update) => update.harness !== harness && isOpen(update)) ||
      (bykitUpdate !== null && bykitState.status !== "updated")
    );
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers this notice as the place that confirms its own rows, until unmount
  useEffect(() => confirmHarnessUpdatesInPlace(confirmsInRow), [confirmsInRow]);

  const startBykit = () => {
    if (!bykitUpdate || bykitState.status === "updating" || bykitState.status === "updated") return;
    setBykitRun({ status: "updating" });
    const fail = (error: string, cause?: HostBykitUpdateErrorCause | null) => {
      setBykitRun({ status: "failed", error, cause });
      // The row shows it without a toast, so it is recorded here.
      logToastAnnouncement({
        id: "harness-update:bykit",
        title: "bykit",
        message: t("Could not update bykit."),
        tone: "danger",
        occurredAt: Date.now(),
      });
    };
    void installHostBykitUpdate().then(
      (next) => {
        if (!next) {
          fail(t("This Host does not support bykit updates yet."));
          return;
        }
        if (next.updateError) {
          fail(next.updateError, next.updateErrorCause);
          return;
        }
        setBykitRun({ status: "updated", version: next.version ?? bykitUpdate.latest });
      },
      (error: unknown) => {
        if (error instanceof HostBykitInstallError) {
          fail(errorText(error), error.causeCode);
          return;
        }
        void Promise.resolve(loadHostBykitStatus())
          .catch(() => null)
          .then((status) =>
            fail(
              errorText(error),
              status?.updateErrorOperation === "install" && status.updateError
                ? status.updateErrorCause
                : undefined,
            ),
          );
      },
    );
  };

  const items: UpdateItem[] = updates.map((update) =>
    harnessItem(update, runs[update.harness] ?? { status: "idle" }),
  );
  if (bykitUpdate) items.push(bykitItem(bykitUpdate, bykitState, startBykit));
  if (items.length === 0) return null;

  const dismiss = () => {
    // Only for this run: the next launch checks and offers again.
    launchCheck = Promise.resolve({ harnesses: [], bykit: null });
    setUpdates([]);
    setBykitUpdate(null);
  };

  const done = items.filter((item) => item.status === "updated");
  if (done.length === items.length) {
    // The last harness confirms itself through its own toast; bykit has only this notice.
    if (!bykitUpdate || bykitState.status !== "updated") return null;
    return (
      <Toast
        aria-label={t("Harness updates")}
        tone="success"
        title={t("{p0} updated", { p0: "bykit" })}
        message={bykitState.version}
        onDismiss={dismiss}
      />
    );
  }

  // The log takes a new entry when this changes, so it names only offers and installed versions:
  // a failure is recorded as one where it happens, and a retry adds nothing.
  const historyMessage = items
    .map((item) =>
      item.status === "updated"
        ? `${t("{p0} updated", { p0: item.name })}: ${item.version}`
        : `${item.name}: ${item.version}`,
    )
    .join("\n");

  const only = items.length === 1 ? items[0] : undefined;
  if (only) {
    const collapseDetail = Boolean(only.failure?.collapseDetail && only.failure.detail);
    return (
      <Toast
        aria-label={t("Harness updates")}
        tone="info"
        icon={only.icon}
        title={only.failure?.title ?? titleOf(only)}
        message={only.failure?.note ?? <Version>{only.version}</Version>}
        detail={collapseDetail ? undefined : only.failure?.detail}
        extra={
          collapseDetail && only.failure?.detail ? (
            <ErrorDetails title={only.failure.title} detail={only.failure.detail} />
          ) : undefined
        }
        actionsPlacement={collapseDetail ? "footer" : "header"}
        action={actionOf(only)}
        progress={only.status === "updating" ? { label: titleOf(only) } : undefined}
        durationMs={null}
        historyMessage={historyMessage}
        onDismiss={dismiss}
      />
    );
  }

  const pending = items.filter((item) => item.status === "idle" || item.status === "failed");
  return (
    <Toast
      aria-label={t("Harness updates")}
      tone="info"
      icon={null}
      title={
        done.length > 0
          ? t("{p0} of {p1} updated", { p0: done.length, p1: items.length })
          : items.some((item) => item.status === "updating")
            ? t("Updating…")
            : t("{p0} updates available", { p0: items.length })
      }
      action={
        pending.length > 1
          ? {
              label: t("Update all"),
              variant: "primary",
              onClick: () => {
                for (const item of pending) item.update();
              },
            }
          : undefined
      }
      durationMs={null}
      historyMessage={historyMessage}
      onDismiss={dismiss}
      rows={
        <div {...surfaceAttributes({ dividers: "pane" })}>
          {items.map((item) => (
            <UpdateRow key={item.key} item={item} />
          ))}
        </div>
      }
    />
  );
}

type UpdateItem = {
  key: string;
  name: string;
  icon: ReactNode;
  status: "idle" | "updating" | "updated" | "failed";
  /** The offered change, or the installed version once updated. */
  version: string;
  /** `title` and `note` word a card of its own, `headline` a row that already shows the name. */
  failure?: {
    title: string;
    note?: string;
    headline: string;
    detail?: string;
    collapseDetail?: boolean;
  };
  update: () => void;
  /** Absent when nothing can be stopped: bykit, or a harness past its updater. */
  cancel?: () => void;
};

function harnessItem(update: HarnessUpdate, run: HarnessUpdateRun): UpdateItem {
  const { harness } = update;
  return {
    key: harness,
    name: HARNESS_TITLE[harness],
    icon: <HarnessIcon harness={harness} />,
    status: run.status,
    version: run.status === "updated" ? run.version : `${update.installed} → ${update.latest}`,
    failure: run.status === "failed" ? harnessFailure(harness, run.failure) : undefined,
    update: () => {
      startedAt.set(harness, monotonicNow());
      void runHarnessUpdate(update);
    },
    cancel:
      run.status === "updating" && !run.verifying
        ? () => {
            // Cancel takes the place of Update: the second click of a double click is not a cancel.
            const started = startedAt.get(harness);
            if (started !== undefined && elapsedSince(started) < DOUBLE_CLICK_MS) return;
            void cancelHarnessUpdateRun(harness).catch(() => undefined);
          }
        : undefined,
  };
}

const DOUBLE_CLICK_MS = 500;
const startedAt = new Map<HarnessId, number>();

function harnessFailure(harness: HarnessId, failure: HarnessUpdateFailure): UpdateItem["failure"] {
  const { headline, detail } = describeHarnessUpdateFailure(harness, failure);
  const failed = t("{p0} update failed", { p0: HARNESS_TITLE[harness] });
  if (failure.kind === "stillOn")
    return {
      title: failed,
      note: t("Still on {p0}", { p0: failure.version }),
      headline,
      detail,
    };
  // Only the updater step is a plain failure; the other headlines say what else happened.
  const plain = failure.kind === "stage" && failure.stage === "updater";
  return { title: plain ? failed : headline, headline, detail };
}

function bykitItem(update: BykitUpdate, run: BykitUpdateRun, start: () => void): UpdateItem {
  const described =
    run.status === "failed"
      ? describeBykitUpdateError(t, {
          cause: run.cause,
          detail: run.error,
          operation: "install",
        })
      : null;
  return {
    key: "bykit",
    name: "bykit",
    icon: <Terminal className="icon-md shrink-0" aria-hidden />,
    status: run.status,
    version:
      run.status === "updated"
        ? run.version
        : update.installed
          ? `${update.installed} → ${update.latest}`
          : update.latest,
    failure:
      run.status === "failed" && described
        ? {
            title: t("{p0} update failed", { p0: "bykit" }),
            note: described.guidance ?? described.title,
            headline: described.headline,
            detail: run.error || undefined,
            collapseDetail: true,
          }
        : undefined,
    update: start,
  };
}

function titleOf(item: UpdateItem): string {
  return item.status === "updating"
    ? t("Updating {p0}…", { p0: item.name })
    : t("{p0} update", { p0: item.name });
}

function actionOf(item: UpdateItem): NoticeAction | undefined {
  if (item.status === "updating")
    return item.cancel ? { label: t("Cancel"), onClick: item.cancel } : undefined;
  return item.status === "failed"
    ? { label: t("Retry"), onClick: item.update }
    : { label: t("Update"), variant: "primary", onClick: item.update };
}

function Version({ children }: { children: string }) {
  return <span className="whitespace-nowrap tabular-nums">{children}</span>;
}

function UpdateRow({ item }: { item: UpdateItem }) {
  useLocale();
  const action = item.status === "updated" ? undefined : actionOf(item);
  return (
    <article className="relative px-3 py-2">
      <div className="flex items-center gap-2">
        {item.icon}
        <div className="flex min-w-0 flex-1 flex-col">
          <Text size="secondary" tone="inherit" weight="medium" className="break-words">
            {item.name}
          </Text>
          <Text size="caption" tone="secondary">
            <Version>{item.version}</Version>
          </Text>
        </div>
        {item.status === "updated" ? (
          <Text tone="success" className="flex shrink-0">
            <Check
              className="icon-md"
              role="img"
              aria-label={t("{p0} updated", { p0: item.name })}
            />
          </Text>
        ) : action ? (
          <Button variant="ghost" size="sm" type="button" onClick={action.onClick}>
            {action.label}
          </Button>
        ) : null}
      </div>
      {item.failure ? (
        <ErrorNotice
          variant="banner"
          message={item.failure.headline}
          detail={item.failure.detail}
        />
      ) : null}
      {item.status === "updating" ? (
        <Progress
          compact
          aria-label={titleOf(item)}
          className="absolute inset-x-0 bottom-0"
          style={{ "--progress-track-size": "2px" } as CSSProperties}
        />
      ) : null}
    </article>
  );
}
