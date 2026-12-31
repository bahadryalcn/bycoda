import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { useEffect, useState, useSyncExternalStore } from "react";
import { openFeedbackDialog } from "../../account";
import { Button } from "../../../shared/ui/Button";
import { Code } from "../../../shared/ui/Code";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SettingsFeedback } from "../../../shared/ui/settings";
import {
  installPendingUpdate,
  isUpdaterEnabled,
  knownAppVersionState,
  knownUpdaterEnabledState,
  readAppVersion,
  runUpdateFlow,
  type UpdaterSnapshot,
} from "../../../app/model/updater";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import {
  setDomainLanguagePreference,
  setLanguagePreference,
  LANGUAGE_STORAGE_KEY,
  DOMAIN_LANGUAGE_STORAGE_KEYS,
  t,
  useLocale,
} from "../../../shared/i18n";
import { Select } from "../../../shared/ui/Select";
import { Progress } from "../../../shared/ui/Progress";
import {
  ArrowDownCircle,
  BookOpen,
  MessageSquare,
  Play,
  RefreshCw,
  Settings,
  StickyNote,
} from "../../../shared/ui/icons";
import { OPEN_ONBOARDING_EVENT } from "../../onboarding/model/onboarding";
import { openUsageGuide } from "../../onboarding/model/usageGuide";
import { getTourSnapshot, startTour, subscribeTour } from "../../onboarding/model/tourState";
import {
  MINIMIZE_TO_TRAY_DEFAULT,
  KEEP_AWAKE_DEFAULT,
  KEEP_AWAKE_SCREEN_DEFAULT,
  KEEP_AWAKE_HOLD_AFTER,
  KEEP_AWAKE_HOLD_AFTER_DEFAULT,
  isKeepAwakeHoldAfter,
  loadMinimizeToTray,
  subscribeMinimizeToTray,
  loadKeepAwakeEnabled,
  loadKeepAwakeHoldAfter,
  loadKeepAwakeScreen,
  saveMinimizeToTray,
  saveKeepAwakeScreen,
  subscribeKeepAwakeEnabled,
  subscribeKeepAwakeHoldAfter,
  subscribeKeepAwakeScreen,
} from "../model/settings";
import { saveAgentDefaultConfirmed } from "../model/agentDefaults";
import { LanguageSettings } from "./LanguageSettings";
import { BuildIdentityDetails } from "./BuildIdentityDetails";
import { UpdateChannelRow } from "./UpdateChannelRow";
import { DiagnosticsGroup } from "./DiagnosticsSettings";
import {
  Group,
  Row,
  Toggle,
  useConfirmedPreferences,
  useSettingsPageReset,
} from "../../../shared/ui/settings";
import { ProductDetails } from "./GeneralProductDetails";
import "./GeneralSettings.css";

export function GeneralPage({ onOpenWhatsNew }: { onOpenWhatsNew: (version: string) => void }) {
  useLocale();
  const [minimizeToTray, setMinimizeToTray] = useStoredPreferenceState(
    loadMinimizeToTray,
    subscribeMinimizeToTray,
  );
  const onMinimizeToTray = (next: boolean) => {
    commitPower("minimize-to-tray", {
      write: () => {
        saveMinimizeToTray(next);
        setMinimizeToTray(next);
      },
      verify: () => loadMinimizeToTray() === next,
    });
  };
  const keepAwake = useSyncExternalStore(
    subscribeKeepAwakeEnabled,
    loadKeepAwakeEnabled,
    () => KEEP_AWAKE_DEFAULT,
  );
  const keepAwakeHoldAfter = useSyncExternalStore(
    subscribeKeepAwakeHoldAfter,
    loadKeepAwakeHoldAfter,
    () => KEEP_AWAKE_HOLD_AFTER_DEFAULT,
  );
  const keepAwakeScreen = useSyncExternalStore(
    subscribeKeepAwakeScreen,
    loadKeepAwakeScreen,
    () => false,
  );
  const {
    commit: commitPower,
    pending: powerPending,
    feedback: powerFeedback,
  } = useConfirmedPreferences();
  const onKeepAwake = (next: boolean) => {
    commitPower("keep-awake", {
      write: () => saveAgentDefaultConfirmed("keepAwakeWhileAgentsWork", next, { silent: true }),
    });
  };
  const onKeepAwakeHoldAfter = (next: string) => {
    if (isKeepAwakeHoldAfter(next))
      commitPower("keep-awake-duration", {
        write: () => saveAgentDefaultConfirmed("keepAwakeHoldAfter", next, { silent: true }),
      });
  };
  const onKeepAwakeScreen = (next: boolean) => {
    commitPower("keep-awake-screen", {
      write: () => {
        saveKeepAwakeScreen(next);
      },
      verify: () => loadKeepAwakeScreen() === next,
    });
  };
  // The shell confirms first; this restores only the settings on this page.
  useSettingsPageReset(async () => {
    const results = await Promise.allSettled(
      [
        () => {
          if (IS_WIN) {
            onMinimizeToTray(MINIMIZE_TO_TRAY_DEFAULT);
            return loadMinimizeToTray() === MINIMIZE_TO_TRAY_DEFAULT;
          }
        },
        async () => {
          if (!(await saveAgentDefaultConfirmed("keepAwakeWhileAgentsWork", KEEP_AWAKE_DEFAULT)))
            return false;
          return loadKeepAwakeEnabled() === KEEP_AWAKE_DEFAULT;
        },
        async () => {
          if (
            !(await saveAgentDefaultConfirmed("keepAwakeHoldAfter", KEEP_AWAKE_HOLD_AFTER_DEFAULT))
          )
            return false;
          return loadKeepAwakeHoldAfter() === KEEP_AWAKE_HOLD_AFTER_DEFAULT;
        },
        () => {
          saveKeepAwakeScreen(KEEP_AWAKE_SCREEN_DEFAULT);
          return loadKeepAwakeScreen() === KEEP_AWAKE_SCREEN_DEFAULT;
        },
        async () => {
          await setLanguagePreference("system");
          const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
          return saved === null || saved === "system";
        },
        ...(["git", "technical"] as const).map((domain) => async () => {
          await setDomainLanguagePreference(domain, "en");
          const saved = localStorage.getItem(DOMAIN_LANGUAGE_STORAGE_KEYS[domain]);
          return saved === null || saved === "en";
        }),
      ].map(async (reset) => reset()),
    );
    if (results.some((result) => result.status === "rejected" || result.value === false)) {
      throw new Error(t("Some settings could not be reset. Retry to finish restoring defaults."));
    }
  });
  const sleepBehavior = IS_WIN
    ? t(
        "Prevent idle sleep during agent work, and optionally after the last agent finishes. Closing the lid or choosing Sleep still works. On battery-powered Modern Standby PCs, Windows may stop the request five minutes after the sleep timeout.",
      )
    : IS_MAC
      ? t(
          "Prevent idle sleep during agent work, and optionally after the last agent finishes. Closing the lid or choosing Sleep still works.",
        )
      : t(
          "Prevent idle sleep during agent work, and optionally after the last agent finishes. Automatic screen locking remains available. On GNOME, choosing Sleep may be blocked while this is active.",
        );
  return (
    <div className="general-settings settings-topics">
      {/* Daily preferences first: language, then app behavior (tray, sleep). */}
      <LanguageSettings />
      <Group title={t("Application behavior")}>
        {IS_WIN && (
          <Row
            id="minimize-to-tray"
            label={t("Minimize to tray")}
            feedback={powerFeedback("minimize-to-tray")}
            modified={
              minimizeToTray !== MINIMIZE_TO_TRAY_DEFAULT && !powerPending("minimize-to-tray")
            }
            onReset={() => onMinimizeToTray(MINIMIZE_TO_TRAY_DEFAULT)}
          >
            <Toggle
              label={t("Minimize to tray")}
              on={minimizeToTray}
              onChange={onMinimizeToTray}
              disabled={powerPending("minimize-to-tray")}
            />
          </Row>
        )}
        <Row
          id="keep-awake"
          feedback={powerFeedback("keep-awake")}
          label={t("Prevent sleep while agents work")}
          modified={keepAwake !== KEEP_AWAKE_DEFAULT && !powerPending("keep-awake")}
          onReset={() => onKeepAwake(KEEP_AWAKE_DEFAULT)}
          info={
            <InfoTooltip className="shrink-0" label={t("Sleep behavior")}>
              {sleepBehavior}
            </InfoTooltip>
          }
        >
          <Toggle
            label={t("Prevent sleep while agents work")}
            on={keepAwake}
            onChange={onKeepAwake}
            disabled={powerPending("keep-awake")}
          />
        </Row>
        <Row
          id="keep-awake-duration"
          feedback={powerFeedback("keep-awake-duration")}
          label={t("Stay awake after agents finish")}
          dependsOn={keepAwake}
          disabledReason={t("Turn on Prevent sleep while agents work first")}
          modified={
            keepAwake &&
            keepAwakeHoldAfter !== KEEP_AWAKE_HOLD_AFTER_DEFAULT &&
            !powerPending("keep-awake-duration")
          }
          onReset={() => onKeepAwakeHoldAfter(KEEP_AWAKE_HOLD_AFTER_DEFAULT)}
        >
          <Select
            hideLabel
            label={t("Stay awake after agents finish")}
            value={keepAwakeHoldAfter}
            options={[...KEEP_AWAKE_HOLD_AFTER]}
            onValueChange={onKeepAwakeHoldAfter}
            disabled={!keepAwake || powerPending("keep-awake-duration")}
          />
        </Row>
        <Row
          id="keep-awake-screen"
          label={t("Keep the screen on")}
          feedback={powerFeedback("keep-awake-screen")}
          dependsOn={keepAwake}
          disabledReason={t("Turn on Prevent sleep while agents work first")}
          modified={
            keepAwake &&
            keepAwakeScreen !== KEEP_AWAKE_SCREEN_DEFAULT &&
            !powerPending("keep-awake-screen")
          }
          onReset={() => onKeepAwakeScreen(KEEP_AWAKE_SCREEN_DEFAULT)}
        >
          <Toggle
            label={t("Keep the screen on")}
            on={keepAwakeScreen}
            onChange={onKeepAwakeScreen}
            disabled={!keepAwake || powerPending("keep-awake-screen")}
          />
        </Row>
      </Group>

      {/* Updates: version, check/install/restart state and progress share one compact action area. */}
      <Group title={t("Updates")}>
        <UpdateRow onOpenWhatsNew={onOpenWhatsNew} />
      </Group>
    </div>
  );
}

export function HelpSettings() {
  useLocale();
  const tourState = useSyncExternalStore(subscribeTour, getTourSnapshot, () => "");
  return (
    <>
      <Group title={t("Setup and help")}>
        <Row id="getting-started" label={t("Getting started")}>
          <div className="flex flex-wrap items-center gap-2">
            {/* The tour request closes Settings and points at the workspace controls. */}
            <Button
              variant="ghost"
              size="sm"
              startIcon={<Play aria-hidden />}
              onClick={() => startTour("first-run")}
            >
              {tourState.startsWith("paused:") ? t("Resume tour") : t("Take the tour")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              startIcon={<Settings aria-hidden />}
              onClick={() => window.dispatchEvent(new Event(OPEN_ONBOARDING_EVENT))}
            >
              {t("Open setup…")}
            </Button>
          </div>
        </Row>
        <Row id="usage-guide" label={t("Usage guide")}>
          {/* The guide request closes Settings and walks through the workspace. */}
          <Button
            variant="ghost"
            size="sm"
            startIcon={<BookOpen aria-hidden />}
            onClick={openUsageGuide}
          >
            {t("Open guide…")}
          </Button>
        </Row>
        <Row
          id="send-feedback"
          label={t("Send feedback")}
          info={t(
            "Nothing from your sessions, code, logs or file paths is attached automatically. Do not paste passwords, tokens or other secrets.",
          )}
        >
          <Button
            variant="ghost"
            size="sm"
            startIcon={<MessageSquare aria-hidden />}
            onClick={openFeedbackDialog}
          >
            {t("Send feedback")}
          </Button>
        </Row>
      </Group>

      <Group title={t("About")}>
        <ProductDetails />
        <BuildIdentityDetails />
      </Group>

      <DiagnosticsGroup />
    </>
  );
}

export function UpdateRow({ onOpenWhatsNew }: { onOpenWhatsNew: (version: string) => void }) {
  useLocale();
  const [snapshot, setSnapshot] = useState<UpdaterSnapshot>({
    phase: "idle",
    currentVersion: knownAppVersionState() ?? "…",
  });

  // Unknown until the identifier resolves (first visit only); only the official build updates.
  const [updatesEnabled, setUpdatesEnabled] = useState<boolean | null>(
    () => knownUpdaterEnabledState() ?? null,
  );
  const [metadataError, setMetadataError] = useState(false);
  const [metadataAttempt, setMetadataAttempt] = useState(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns cancellable native build reads for this mounted update row and retry attempt.
  useEffect(() => {
    let cancelled = false;
    setMetadataError(false);
    void readAppVersion()
      .then((currentVersion) => {
        if (cancelled) return;
        setSnapshot((current) => ({ ...current, currentVersion }));
      })
      .catch(() => {
        if (!cancelled) setMetadataError(true);
      });
    void isUpdaterEnabled()
      .then((enabled) => {
        if (!cancelled) setUpdatesEnabled(enabled);
      })
      .catch(() => {
        if (!cancelled) setMetadataError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [metadataAttempt]);

  const [flowBusy, setFlowBusy] = useState(false);
  const busy = flowBusy || snapshot.phase === "checking" || snapshot.phase === "downloading";
  const hasUpdate = snapshot.phase === "available";
  const installing = snapshot.phase === "downloading";
  // A failed install keeps the version it tried to install; a failed check has none.
  const installFailed = snapshot.phase === "error" && snapshot.availableVersion != null;
  const versionKnown = snapshot.currentVersion !== "…";

  const onClick = async () => {
    if (busy) return;
    setFlowBusy(true);
    try {
      if (hasUpdate) {
        await installPendingUpdate(setSnapshot);
        return;
      }
      await runUpdateFlow(true, setSnapshot);
    } catch (cause) {
      setSnapshot((current) => ({
        ...current,
        phase: "error",
        error: cause instanceof Error ? cause.message : t("Update check failed."),
      }));
    } finally {
      setFlowBusy(false);
    }
  };

  // Until support is known the line shows the neutral default instead of a flash of "Checking…".
  const status =
    updatesEnabled === false
      ? t("Automatic updates are disabled in this build.")
      : snapshot.phase === "available"
        ? t("Version {p0} is available. Downloading installs it and restarts the app.", {
            p0: snapshot.availableVersion ?? "",
          })
        : snapshot.phase === "downloading"
          ? snapshot.progress != null
            ? t("Downloading {p0}%… The app restarts after installation.", {
                p0: snapshot.progress,
              })
            : t("Downloading… The app restarts after installation.")
          : snapshot.phase === "current"
            ? t("You're on the latest version.")
            : snapshot.phase === "error"
              ? installFailed
                ? t("Couldn't install the update.")
                : t("Update check failed.")
              : null;

  const showStatusFeedback =
    (snapshot.phase !== "idle" && snapshot.phase !== "checking") || updatesEnabled === false;
  const hasFeedback = metadataError || showStatusFeedback || snapshot.phase === "downloading";

  return (
    <>
      <Row
        id="update"
        controlWidth="wide"
        label={
          <span className="flex min-w-0 flex-wrap items-baseline gap-2">
            {t("Version")}
            {versionKnown ? (
              <Code>{snapshot.currentVersion}</Code>
            ) : metadataError ? (
              <span>{t("Unknown")}</span>
            ) : (
              <Skeleton inline width="4rem" label={t("Loading…")} />
            )}
          </span>
        }
        feedback={
          hasFeedback ? (
            <div className="grid min-w-0 gap-2">
              {metadataError ? (
                <SettingsFeedback
                  state="error"
                  action={{
                    label: t("Retry"),
                    onClick: () => setMetadataAttempt((attempt) => attempt + 1),
                  }}
                >
                  {t("Could not read update information.")}
                </SettingsFeedback>
              ) : null}
              {showStatusFeedback ? (
                <SettingsFeedback
                  state={
                    snapshot.phase === "error"
                      ? "error"
                      : updatesEnabled === false
                        ? "info"
                        : hasUpdate
                          ? "warning"
                          : snapshot.phase === "current"
                            ? "success"
                            : "info"
                  }
                  details={
                    snapshot.phase === "error" && updatesEnabled !== false && snapshot.error
                      ? snapshot.error
                      : undefined
                  }
                >
                  {status}
                </SettingsFeedback>
              ) : null}
              {installing ? (
                <Progress
                  compact
                  aria-label={t("Downloading…")}
                  value={snapshot.progress ?? undefined}
                  max={100}
                />
              ) : null}
            </div>
          ) : undefined
        }
      >
        <Button
          size="sm"
          className="shrink-0"
          startIcon={<StickyNote strokeWidth={1.5} aria-hidden />}
          onClick={() => onOpenWhatsNew(snapshot.currentVersion)}
          disabled={!versionKnown}
          disabledReason={
            metadataError
              ? t("Could not read update information.")
              : t("Wait for the version to load.")
          }
        >
          {t("What's new")}
        </Button>
        {updatesEnabled === false ? null : (
          <Button
            size="sm"
            className="shrink-0"
            stableWidth
            onClick={() => void onClick()}
            disabled={busy || metadataError || !versionKnown || updatesEnabled !== true}
            disabledReason={
              busy
                ? t("Wait for the current operation to finish")
                : metadataError
                  ? t("Could not read update information.")
                  : t("Wait for the version to load.")
            }
            loading={snapshot.phase === "checking"}
            loadingLabel={snapshot.phase === "checking" ? t("Checking for updates…") : undefined}
            startIcon={
              hasUpdate || installing ? (
                <ArrowDownCircle strokeWidth={1.5} aria-hidden />
              ) : (
                <RefreshCw strokeWidth={1.5} aria-hidden />
              )
            }
          >
            {hasUpdate || installing ? t("Install and restart") : t("Check for updates")}
          </Button>
        )}
      </Row>
      {updatesEnabled ? (
        <UpdateChannelRow
          version={snapshot.currentVersion !== "…" ? snapshot.currentVersion : undefined}
        />
      ) : null}
    </>
  );
}
