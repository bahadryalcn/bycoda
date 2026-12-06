import { errorText } from "../../shared/lib/errors";
import { t } from "../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../shared/lib/productIdentity";
import { confirmInApp } from "../../shared/model/appConfirm";
import { getIdentifier, getVersion } from "@tauri-apps/api/app";
import { message } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";
import { checkForAppUpdate } from "../../features/settings/model/updateChannel";
import { announceUpdateAvailable } from "../../features/settings/model/sounds";
import { rememberInstalledUpdate } from "./updateNotice";
import { settleUpdateCheck } from "./updateProbeBackoff";
import { appName } from "../../shared/lib/appName";
import { toast } from "../../shared/ui/ToastRegion";
import { createElement } from "react";
import { AppUpdateConfirmBody } from "../shell/UpdateReleaseNotes";

export type UpdaterPhase = "idle" | "checking" | "current" | "available" | "downloading" | "error";

export type UpdaterSnapshot = {
  phase: UpdaterPhase;
  currentVersion: string;
  availableVersion?: string;
  progress?: number;
  error?: string;
};

let pendingUpdate: Update | null = null;
let probeSerial = 0;
let updateFlow: Promise<UpdaterSnapshot> | null = null;
let updateFlowManual = false;
let installation: Promise<UpdaterSnapshot> | null = null;

function isUpdaterNotConfiguredError(error: unknown): boolean {
  const text = errorText(error);
  return /updater does not have any endpoints set/i.test(text);
}

// Enable only after an independent signed feed is configured for this product.
// Development, previous-product and unknown identities never contact a feed.
const PRODUCT_IDENTIFIER = "com.bycoda.desktop";

// The build identity and version never change while the app runs. Remembering the resolved
// values lets a page that mounts later (Settings) render them on its first frame.
let knownUpdaterEnabled: boolean | undefined;
let knownAppVersion: string | undefined;

/** The resolved answer of `isUpdaterEnabled`, or `undefined` before it first resolved. */
export function knownUpdaterEnabledState(): boolean | undefined {
  return PRODUCT_IDENTITY.updaterEnabled ? knownUpdaterEnabled : false;
}

/** The resolved answer of `readAppVersion`, or `undefined` before it first resolved. */
export function knownAppVersionState(): string | undefined {
  return knownAppVersion;
}

export async function isUpdaterEnabled(): Promise<boolean> {
  if (!PRODUCT_IDENTITY.updaterEnabled) return false;
  const identifier = await getIdentifier();
  return (knownUpdaterEnabled = identifier === PRODUCT_IDENTIFIER);
}

export const updatesDisabledMessage = () =>
  t(
    "Automatic updates are disabled in this build. Rebuild from source to update (see docs/reference/fork.md).",
  );

export async function readAppVersion(): Promise<string> {
  return (knownAppVersion = await getVersion());
}

/** One feed check. Its outcome sets the cadence of the background probes. */
async function checkFeeds(currentVersion: string, explicit: boolean): Promise<Update | null> {
  let failed = true;
  try {
    const update = await checkForAppUpdate(currentVersion);
    failed = false;
    return update;
  } finally {
    settleUpdateCheck(failed, explicit);
  }
}

/** `explicit` marks a check the user asked for, as opposed to a background probe. */
export async function probeForUpdate(explicit = false): Promise<Update | null> {
  if (!(await isUpdaterEnabled())) return null;
  // A channel switch starts a newer probe while an older one may still be in flight; only the
  // newest probe may set the update an install would use, so the old feed cannot overwrite it.
  const serial = ++probeSerial;
  const update = await checkFeeds(await readAppVersion(), explicit);
  // A running flow or install owns the update its prompt names; a background probe must not swap it.
  if (serial === probeSerial && !updateFlow && !installation) pendingUpdate = update;
  if (update) announceUpdateAvailable(update.version);
  return update;
}

export function runUpdateFlow(
  manual: boolean,
  onProgress?: (snapshot: UpdaterSnapshot) => void,
): Promise<UpdaterSnapshot> {
  if (installation)
    return installation.then((snapshot) => {
      onProgress?.(snapshot);
      return snapshot;
    });
  if (updateFlow) {
    if (!manual || updateFlowManual)
      return updateFlow.then((snapshot) => {
        onProgress?.(snapshot);
        return snapshot;
      });
    // A background flow never prompts or reports "latest". Let it settle, then answer the user's
    // check: an available update goes to the install prompt, anything else runs a manual check.
    return updateFlow.then((snapshot) =>
      snapshot.phase === "available"
        ? installPendingUpdate(onProgress)
        : runUpdateFlow(true, onProgress),
    );
  }
  updateFlowManual = manual;
  updateFlow = runUpdateFlowOnce(manual, onProgress).finally(() => {
    updateFlow = null;
  });
  return updateFlow;
}

async function runUpdateFlowOnce(
  manual: boolean,
  onProgress?: (snapshot: UpdaterSnapshot) => void,
): Promise<UpdaterSnapshot> {
  const currentVersion = await readAppVersion();
  if (!(await isUpdaterEnabled())) {
    pendingUpdate = null;
    const idle: UpdaterSnapshot = { phase: "idle", currentVersion };
    onProgress?.(idle);
    if (manual) {
      toast.show({ tone: "info", message: updatesDisabledMessage() });
    }
    return idle;
  }
  const base: UpdaterSnapshot = { phase: "checking", currentVersion };
  onProgress?.(base);

  try {
    const update = await checkFeeds(currentVersion, manual);
    if (!update) {
      pendingUpdate = null;
      const current: UpdaterSnapshot = { phase: "current", currentVersion };
      onProgress?.(current);
      if (manual) {
        toast.show({ tone: "info", message: t("You're on the latest version.") });
      }
      return current;
    }

    pendingUpdate = update;
    announceUpdateAvailable(update.version);
    const available: UpdaterSnapshot = {
      phase: "available",
      currentVersion,
      availableVersion: update.version,
    };
    onProgress?.(available);

    if (!manual) return available;

    return installPendingUpdate(onProgress);
  } catch (err) {
    if (isUpdaterNotConfiguredError(err)) {
      pendingUpdate = null;
      const idle: UpdaterSnapshot = { phase: "idle", currentVersion };
      onProgress?.(idle);
      if (manual) {
        toast.show({
          tone: "info",
          ...(PRODUCT_IDENTITY.repositoryUrl
            ? {
                title: t("Automatic updates aren't configured for this build."),
                message: t("Visit {p0} for product information.", {
                  p0: PRODUCT_IDENTITY.repositoryUrl,
                }),
              }
            : { message: updatesDisabledMessage() }),
        });
      }
      return idle;
    }

    const error = errorText(err);
    const failed: UpdaterSnapshot = { phase: "error", currentVersion, error };
    onProgress?.(failed);
    if (manual) {
      toast.show({
        tone: "danger",
        title: t("Couldn't check for updates."),
        detail: error,
      });
    }
    return failed;
  }
}

export type InstallUpdateOptions = {
  /** Caller already showed the update details, release notes and interruption impact. */
  confirmed?: boolean;
};

const installProgressListeners = new Set<(snapshot: UpdaterSnapshot) => void>();

/** Hears the progress of every update installation, whichever entry point started it. */
export function subscribeInstallProgress(listener: (snapshot: UpdaterSnapshot) => void) {
  installProgressListeners.add(listener);
  return () => {
    installProgressListeners.delete(listener);
  };
}

export function installPendingUpdate(
  onProgress?: (snapshot: UpdaterSnapshot) => void,
  options?: InstallUpdateOptions,
): Promise<UpdaterSnapshot> {
  if (installation)
    return installation.then((snapshot) => {
      onProgress?.(snapshot);
      return snapshot;
    });
  // Every entry point (menu, Host prompt, Settings, sidebar) feeds the shared updater state.
  const report = (snapshot: UpdaterSnapshot) => {
    onProgress?.(snapshot);
    installProgressListeners.forEach((listener) => listener(snapshot));
  };
  installation = installPendingUpdateOnce(report, options).finally(() => {
    installation = null;
  });
  return installation;
}

async function installPendingUpdateOnce(
  onProgress?: (snapshot: UpdaterSnapshot) => void,
  options?: InstallUpdateOptions,
): Promise<UpdaterSnapshot> {
  const currentVersion = await readAppVersion();
  const update = pendingUpdate;
  if (!update) {
    const idle: UpdaterSnapshot = { phase: "idle", currentVersion };
    onProgress?.(idle);
    return idle;
  }

  if (!options?.confirmed) {
    const notes = update.body?.trim() ?? "";
    const approved = await confirmInApp({
      title: t("Update available"),
      message: t("{p0} {p1} is available (you have {p2}).", {
        p0: PRODUCT_IDENTITY.displayName,
        p1: update.version,
        p2: currentVersion,
      }),
      body: createElement(AppUpdateConfirmBody, { notes }),
      size: notes ? "md" : undefined,
      height: notes ? "tall" : undefined,
      confirmLabel: t("Install and restart"),
      tone: "danger",
    });
    if (!approved) return { phase: "available", currentVersion, availableVersion: update.version };
  }

  let downloaded = 0;
  let contentLength = 0;

  const downloading: UpdaterSnapshot = {
    phase: "downloading",
    currentVersion,
    availableVersion: update.version,
    progress: 0,
  };
  onProgress?.(downloading);

  try {
    await update.downloadAndInstall((event: DownloadEvent) => {
      if (event.event === "Started") {
        contentLength = event.data.contentLength ?? 0;
        downloaded = 0;
      } else if (event.event === "Progress") {
        downloaded += event.data.chunkLength;
      }

      const progress =
        contentLength > 0
          ? Math.min(100, Math.round((downloaded / contentLength) * 100))
          : undefined;

      onProgress?.({
        phase: "downloading",
        currentVersion,
        availableVersion: update.version,
        progress,
      });
    });

    rememberInstalledUpdate(update.version);
    pendingUpdate = null;
    try {
      // The save-and-confirm quit run flushes drafts and asks about terminals and dirty files;
      // plugin-process relaunch exits immediately and skips all of it.
      await invoke("request_app_restart");
    } catch (err) {
      const detail = errorText(err);
      const error = t("The update was installed. Restart the app manually to finish.\n\n{p0}", {
        p0: detail,
      });
      const failed: UpdaterSnapshot = { phase: "error", currentVersion: update.version, error };
      onProgress?.(failed);
      await message(error, { title: appName() });
      return failed;
    }
    return {
      phase: "current",
      currentVersion: update.version,
    };
  } catch (err) {
    const error = errorText(err);
    const failed: UpdaterSnapshot = {
      phase: "error",
      currentVersion,
      availableVersion: update.version,
      error,
    };
    onProgress?.(failed);
    await message(t("Couldn't install the update.\n\n{p0}", { p0: error }), {
      title: appName(),
    });
    return failed;
  }
}
