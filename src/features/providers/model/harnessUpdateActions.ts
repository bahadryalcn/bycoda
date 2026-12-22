import { errorText } from "../../../shared/lib/errors";
import { createStore } from "../../../shared/lib/store";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import {
  cancelHarnessUpdate,
  inspectHarnessBinary,
  updateHarnessCli,
} from "../../../integrations/harness/core/child";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { logToastAnnouncement } from "../../notifications/public/notificationLog";
import {
  describeHarnessUpdateFailure,
  HARNESS_UPDATE_BUSY_ERROR,
  type HarnessUpdateFailure,
  type HarnessUpdateStage,
} from "./harnessUpdateFailure";
import { refreshProviderCatalog } from "./catalogReceipts";
import {
  announceHarnessUpdated,
  checkHarnessVersions,
  fetchLatestHarnessVersion,
  isHarnessVersionBehind,
  parseHarnessVersion,
  UPDATABLE_HARNESSES,
  type HarnessUpdate,
  type HarnessVersionCheck,
} from "./harnessUpdates";

/**
 * Outcome of the model-list refresh that follows a verified CLI update:
 * `fresh` a new list landed, `unchanged` the previous list is still shown
 * (not proof of availability), `failed` the refresh itself errored.
 */
export type HarnessCatalogRefresh = "fresh" | "unchanged" | "failed";

export type HarnessUpdateRun =
  | { status: "idle" }
  /** `verifying`: the updater has exited, so there is nothing left to cancel. */
  | { status: "updating"; verifying?: true }
  | { status: "updated"; version: string; catalogRefresh?: HarnessCatalogRefresh }
  | { status: "failed"; failure: HarnessUpdateFailure };

export type HarnessUpdateSnapshot = {
  /** Null until this window has checked. */
  checks: HarnessVersionCheck[] | null;
  checking: boolean;
  error?: string | null;
  runs: Partial<Record<HarnessId, HarnessUpdateRun>>;
};

/**
 * One copy per window, read by both the launch toast and Settings, so an
 * update started in one shows its progress in the other.
 */
let snapshot: HarnessUpdateSnapshot = {
  checks: null,
  checking: false,
  runs: {},
};
const listeners = createStore();

function setSnapshot(next: Partial<HarnessUpdateSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.notify();
}

export function getHarnessUpdateSnapshot(): HarnessUpdateSnapshot {
  return snapshot;
}

export function subscribeHarnessUpdates(listener: () => void): () => void {
  return listeners.subscribe(listener);
}

async function installedVersion(harness: HarnessId): Promise<string> {
  const inspection = await inspectHarnessBinary(harness);
  if (inspection.version) return inspection.version;
  throw new Error(inspection.error ?? t("The CLI reported no version."));
}

let inflightCheck: Promise<HarnessVersionCheck[]> | null = null;

/**
 * Checks every installed harness that has a release feed. A call made while
 * a check is running shares its result, unless it forces a fresh probe: the
 * running check may have skipped one, so a forced call runs after it.
 */
export function checkInstalledHarnessVersions(options?: {
  force?: boolean;
  serialInspections?: boolean;
}): Promise<HarnessVersionCheck[]> {
  if (inflightCheck && options?.force) {
    return inflightCheck.catch(() => undefined).then(() => checkInstalledHarnessVersions(options));
  }
  const probeOptions = options?.force ? { force: true } : undefined;
  inflightCheck ??= (async () => {
    setSnapshot({ checking: true, error: null });
    try {
      await probeHarnessAvailability(probeOptions);
      const checks = await checkHarnessVersions({
        harnesses: HARNESSES.filter((id) => UPDATABLE_HARNESSES.has(id) && isHarnessAvailable(id)),
        installedVersion,
        latestVersion: fetchLatestHarnessVersion,
        serialInspections: options?.serialInspections === true,
      });
      setSnapshot({ checks });
      return checks;
    } catch (error) {
      setSnapshot({
        error: errorText(error),
      });
      throw error;
    } finally {
      inflightCheck = null;
      setSnapshot({ checking: false });
    }
  })();
  return inflightCheck;
}

const running = new Map<HarnessId, Promise<HarnessUpdateRun>>();
/** Harnesses the user asked to cancel during the updater stage of this window's run. */
const cancelRequested = new Set<HarnessId>();

/**
 * Stops the CLI updater this window started. Resolves false when no updater
 * is running (not started yet, or already in the version check or catalog
 * refresh), so the run continues and reports its real outcome.
 */
export function cancelHarnessUpdateRun(harness: HarnessId): Promise<boolean> {
  if (!running.has(harness)) return Promise.resolve(false);
  cancelRequested.add(harness);
  return cancelHarnessUpdate(harness).then(
    (stopped) => {
      if (!stopped) cancelRequested.delete(harness);
      return stopped;
    },
    (error: unknown) => {
      cancelRequested.delete(harness);
      throw error;
    },
  );
}

type ConfirmsInPlace = (harness: HarnessId, outcome: "updated" | "failed") => boolean;

let confirmsInPlace: ConfirmsInPlace | null = null;

/**
 * The launch notice shows a failure in the harness's own row, and a finished update there while
 * other rows are open, so a toast would only repeat it; such a failure still goes to the
 * notification log. Returns the release.
 */
export function confirmHarnessUpdatesInPlace(confirms: ConfirmsInPlace): () => void {
  confirmsInPlace = confirms;
  return () => {
    if (confirmsInPlace === confirms) confirmsInPlace = null;
  };
}

/** A second request for a harness already updating waits on the first run. */
export function runHarnessUpdate(update: HarnessUpdate): Promise<HarnessUpdateRun> {
  const current = running.get(update.harness);
  if (current) return current;
  setRun(update.harness, { status: "updating" });
  const run = performUpdate(update).then((result) => {
    running.delete(update.harness);
    cancelRequested.delete(update.harness);
    setRun(update.harness, result);
    if (result.status === "updated") {
      markCurrent(update, result.version);
    }
    // The launch notice may be closed; completion still reaches the owner and notification log.
    // A cancel is the user's own action, so it does not need a toast.
    const id = `harness-update:${update.harness}`;
    if (result.status === "updated" && !confirmsInPlace?.(update.harness, "updated")) {
      toast.show({
        id,
        title: t("{p0} updated", { p0: HARNESS_TITLE[update.harness] }),
        tone: "success",
        message: result.version,
      });
    } else if (result.status === "failed" && result.failure.kind !== "cancelled") {
      const failed = {
        id,
        title: HARNESS_TITLE[update.harness],
        tone: "danger" as const,
        message: describeHarnessUpdateFailure(update.harness, result.failure).toastMessage,
      };
      // A danger toast records itself; shown in the notice's row, the failure is recorded here.
      if (confirmsInPlace?.(update.harness, "failed"))
        logToastAnnouncement({ ...failed, occurredAt: Date.now() });
      else toast.show(failed);
    }
    return result;
  });
  running.set(update.harness, run);
  return run;
}

function setRun(harness: HarnessId, run: HarnessUpdateRun) {
  setSnapshot({ runs: { ...snapshot.runs, [harness]: run } });
}

function markCurrent(update: HarnessUpdate, version: string) {
  if (!snapshot.checks) return;
  setSnapshot({
    checks: snapshot.checks.map((check) =>
      check.harness === update.harness
        ? {
            harness: update.harness,
            status: "current",
            installed: version,
            latest: update.latest,
          }
        : check,
    ),
  });
}

/**
 * Some updaters exit cleanly without installing anything, so success is the
 * version the CLI reports afterwards, not the exit code. Catalog refresh is a
 * separate attempt: adapters may retain old data or report no fresh catalog.
 */
async function performUpdate(update: HarnessUpdate): Promise<HarnessUpdateRun> {
  let stage: HarnessUpdateStage = "updater";
  let updaterDetail: string | undefined;
  try {
    updaterDetail = await updateHarnessCli(update.harness, update.latest);
    stage = "version check";
    setRun(update.harness, { status: "updating", verifying: true });
    const after = await inspectHarnessBinary(update.harness);
    const version = parseHarnessVersion(update.harness, after.version ?? "");
    if (!version) {
      throw new Error(after.error ?? t("No valid version reported by {p0}.", { p0: after.path }));
    }
    if (!isHarnessVersionBehind(update.harness, version, update.latest)) {
      let catalogRefresh: HarnessCatalogRefresh;
      try {
        const receipt = await refreshProviderCatalog(update.harness, { force: true });
        catalogRefresh =
          receipt.status === "fresh"
            ? "fresh"
            : receipt.status === "error"
              ? "failed"
              : "unchanged";
      } catch {
        catalogRefresh = "failed";
      }
      void announceHarnessUpdated(update.harness).catch(() => undefined);
      return { status: "updated", version, catalogRefresh };
    }
    // Still on the old version: report it as its own failure, not a verified update.
    console.warn(
      `[bycoda] Harness update failed: ${update.harness} version check: still on ${version}`,
    );
    return {
      status: "failed",
      failure: { kind: "stillOn", version, ...(updaterDetail ? { detail: updaterDetail } : {}) },
    };
  } catch (error) {
    const detail = errorText(error);
    if (stage === "updater" && detail === HARNESS_UPDATE_BUSY_ERROR) {
      return { status: "failed", failure: { kind: "busy" } };
    }
    // Only the updater is cancellable; a failure after it is a real version-check result.
    if (stage === "updater" && cancelRequested.has(update.harness)) {
      return { status: "failed", failure: { kind: "cancelled" } };
    }
    console.warn(`[bycoda] Harness update failed: ${update.harness} ${stage}: ${detail}`);
    return {
      status: "failed",
      failure: {
        kind: "stage",
        stage,
        detail: updaterDetail ? detail + "\n" + updaterDetail : detail,
      },
    };
  }
}
