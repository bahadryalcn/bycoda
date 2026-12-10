import { isTauri } from "@tauri-apps/api/core";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Button } from "../../../shared/ui/Button";
import { errorText } from "../../../shared/lib/errors";
import { t, useLocale } from "../../../shared/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { Toast } from "../../../shared/ui/ToastRegion";
import { Check, Terminal } from "../../../shared/ui/icons";
import { isPickerProviderVisible } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  checkHostBykitUpdate,
  getHostBykitSnapshot,
  installHostBykitUpdate,
  loadHostBykitStatus,
  subscribeHostBykit,
} from "../../settings/public/hostBykitStatus";
import {
  cancelHarnessUpdateRun,
  checkInstalledHarnessVersions,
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
  | { status: "failed"; error: string };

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
    checkInstalledHarnessVersions()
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

  const totalCount = updates.length + (bykitUpdate ? 1 : 0);
  if (totalCount === 0) return null;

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

  const stateOf = (harness: HarnessId): HarnessUpdateRun => runs[harness] ?? { status: "idle" };
  const pendingHarnesses = updates.filter((update) => {
    const status = stateOf(update.harness).status;
    return status === "idle" || status === "failed";
  });
  const bykitPending =
    bykitUpdate !== null && (bykitState.status === "idle" || bykitState.status === "failed");
  const pendingCount = pendingHarnesses.length + (bykitPending ? 1 : 0);
  const anyHarnessUpdated = updates.some((update) => stateOf(update.harness).status === "updated");
  const allUpdated =
    updates.every((update) => stateOf(update.harness).status === "updated") &&
    (!bykitUpdate || bykitState.status === "updated");

  const startHarnesses = (targets: HarnessUpdate[]) => {
    for (const update of targets) void runHarnessUpdate(update);
  };

  const startBykit = () => {
    if (!bykitUpdate || bykitState.status === "updating" || bykitState.status === "updated") return;
    setBykitRun({ status: "updating" });
    void installHostBykitUpdate().then(
      (next) => {
        if (!next) {
          setBykitRun({
            status: "failed",
            error: t("This Host does not support bykit updates yet."),
          });
          return;
        }
        if (next.updateError) {
          setBykitRun({ status: "failed", error: next.updateError });
          return;
        }
        setBykitRun({ status: "updated", version: next.version ?? bykitUpdate.latest });
      },
      (error: unknown) => {
        setBykitRun({ status: "failed", error: errorText(error) });
      },
    );
  };

  const startAll = () => {
    startHarnesses(pendingHarnesses);
    if (bykitPending) startBykit();
  };

  const dismiss = () => {
    // Only for this run: the next launch checks and offers again.
    launchCheck = Promise.resolve({ harnesses: [], bykit: null });
    setUpdates([]);
    setBykitUpdate(null);
  };

  const title =
    updates.length === 0 && bykitUpdate
      ? t("Update available")
      : totalCount === 1
        ? t("Harness update available")
        : t("Harness updates available");

  const historyLines = [
    ...updates.map(
      (update) => `${HARNESS_TITLE[update.harness]}: ${update.installed} → ${update.latest}`,
    ),
    ...(bykitUpdate
      ? [
          bykitUpdate.installed
            ? `bykit: ${bykitUpdate.installed} → ${bykitUpdate.latest}`
            : `bykit: ${bykitUpdate.latest}`,
        ]
      : []),
  ];

  return (
    <Toast
      aria-label={t("Harness updates")}
      tone="info"
      title={title}
      durationMs={allUpdated ? 5000 : null}
      historyMessage={historyLines.join("\n")}
      width="lg"
      onDismiss={dismiss}
      actionsPlacement="footer"
      actions={pendingCount > 1 ? [{ label: t("Update all"), onClick: startAll }] : undefined}
    >
      <div {...surfaceAttributes({ dividers: "pane" })}>
        {updates.map((update) => (
          <HarnessUpdateRow
            key={update.harness}
            update={update}
            state={stateOf(update.harness)}
            onUpdate={() => startHarnesses([update])}
          />
        ))}
        {bykitUpdate ? (
          <BykitUpdateRow update={bykitUpdate} state={bykitState} onUpdate={startBykit} />
        ) : null}
      </div>
      {anyHarnessUpdated ? (
        <Text as="p" size="caption" tone="muted" className="pt-2">
          {t("CLI version verified. Model discovery can be retried in Providers.")}
        </Text>
      ) : null}
    </Toast>
  );
}

function BykitUpdateRow({
  update,
  state,
  onUpdate,
}: {
  update: BykitUpdate;
  state: BykitUpdateRun;
  onUpdate: () => void;
}) {
  useLocale();
  return (
    <article className="py-2.5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <Terminal className="icon-md mt-0.5 shrink-0" aria-hidden />
          <div className="flex min-w-0 flex-col gap-1">
            <Text size="secondary" tone="inherit" weight="medium" className="min-w-0 break-words">
              bykit
            </Text>
            {state.status !== "updated" ? (
              <Text size="caption" tone="muted" className="break-words tabular-nums">
                {update.installed ? `${update.installed} → ${update.latest}` : update.latest}
              </Text>
            ) : null}
          </div>
        </div>
        {state.status === "updated" ? (
          <Text
            size="caption"
            tone="success"
            className="flex flex-wrap items-center justify-end gap-1 tabular-nums"
          >
            <Check className="icon-sm" />
            {t("Updated to {p0}", { p0: state.version })}
          </Text>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              loading={state.status === "updating"}
              loadingLabel={t("Updating…")}
              onClick={onUpdate}
            >
              {state.status === "failed" ? t("Retry") : t("Update")}
            </Button>
          </div>
        )}
      </div>
      {state.status === "failed" ? (
        <Alert
          tone="danger"
          extra={
            state.error ? (
              <ErrorDetails title={t("Could not update bykit.")} detail={state.error} />
            ) : undefined
          }
        >
          {t("Could not update bykit.")}
        </Alert>
      ) : null}
    </article>
  );
}

function HarnessUpdateRow({
  update,
  state,
  onUpdate,
}: {
  update: HarnessUpdate;
  state: HarnessUpdateRun;
  onUpdate: () => void;
}) {
  useLocale();
  return (
    <article className="py-2.5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <HarnessIcon harness={update.harness} className="icon-md mt-0.5 shrink-0" />
          <div className="flex min-w-0 flex-col gap-1">
            <Text size="secondary" tone="inherit" weight="medium" className="min-w-0 break-words">
              {HARNESS_TITLE[update.harness]}
            </Text>
            {state.status !== "updated" ? (
              <Text size="caption" tone="muted" className="break-words tabular-nums">
                {update.installed} → {update.latest}
              </Text>
            ) : null}
          </div>
        </div>
        {state.status === "updated" ? (
          <Text
            size="caption"
            tone="success"
            className="flex flex-wrap items-center justify-end gap-1 tabular-nums"
          >
            <Check className="icon-sm" />
            {t("Updated to {p0}", { p0: state.version })}
          </Text>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              loading={state.status === "updating"}
              loadingLabel={t("Updating…")}
              onClick={onUpdate}
            >
              {state.status === "failed" ? t("Retry") : t("Update")}
            </Button>
            {state.status === "updating" ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => void cancelHarnessUpdateRun(update.harness).catch(() => undefined)}
              >
                {t("Cancel")}
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {state.status === "failed" ? (
        <FailedUpdate harness={update.harness} failure={state.failure} />
      ) : null}
    </article>
  );
}

function FailedUpdate({ harness, failure }: { harness: HarnessId; failure: HarnessUpdateFailure }) {
  useLocale();
  const { headline, detail } = describeHarnessUpdateFailure(harness, failure);
  return (
    <Alert
      tone="danger"
      extra={detail ? <ErrorDetails title={headline} detail={detail} /> : undefined}
    >
      {headline}
    </Alert>
  );
}
