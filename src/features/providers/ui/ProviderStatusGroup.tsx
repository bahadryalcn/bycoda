import { Text } from "../../../shared/ui/Text";
import { useState, useSyncExternalStore } from "react";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { formatRelativeTime } from "../../../shared/i18n/format";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Code } from "../../../shared/ui/Code";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Heading } from "../../../shared/ui/Heading";
import { RefreshCw, Check, CircleX, CircleHelp } from "../../../shared/ui/icons";
import { HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import { HarnessIcon } from "../../sessions/public/HarnessIcon";
import { errorText } from "../../../shared/lib/errors";
import { SettingsFeedback } from "../../../shared/ui/settings";
import {
  UPDATABLE_HARNESSES,
  checkHarnessVersions,
  fetchLatestHarnessVersion,
  type HarnessVersionCheck,
} from "../model/harnessUpdates";
import { inspectHarnessBinary } from "../../../integrations/harness/core/child";
import { ProviderBinaryControl } from "../../settings/ui/ProviderBinarySettings";
import { useGrokSignInState } from "./providerStatus";

import {
  cancelHarnessUpdateRun,
  getHarnessUpdateSnapshot,
  runHarnessUpdate,
  subscribeHarnessUpdates,
  type HarnessUpdateRun,
} from "../model/harnessUpdateActions";
import { describeHarnessUpdateFailure } from "../model/harnessUpdateFailure";
/** Account detail identity; CLI facts follow in ProviderStatusGroup. */
export function ProviderDetailHeader({
  harness,
  available,
  signInCompleted,
}: {
  harness: HarnessId;
  available: boolean;
  signInCompleted?: boolean;
}) {
  useLocale();
  const grokAuth = useGrokSignInState(harness === "grok" && available, signInCompleted);
  return (
    <header className="provider-detail-header">
      <HarnessIcon harness={harness} className="icon-lg shrink-0" />
      <Heading size="section" level={3} className="provider-detail-title">
        {HARNESS_TITLE[harness]}
      </Heading>
      {harness === "grok" || (harness === "cursor" && signInCompleted) ? (
        <Text as="span" size="caption" tone="secondary">
          {harness === "grok"
            ? t("Sign-in: {p0}", { p0: grokAuth.label })
            : t("CLI sign-in completed")}
        </Text>
      ) : null}
    </header>
  );
}
/** Detail below the line: why an update failed, or what a finished one left unverified. */
function updateNotice(
  harness: HarnessId,
  state: HarnessUpdateRun,
  check: HarnessVersionCheck | undefined,
): { state: "error" | "warning"; text: string; detail?: string } | null {
  if (state.status === "failed") {
    const { headline, detail } = describeHarnessUpdateFailure(harness, state.failure);
    return { state: "error", text: headline, detail };
  }
  if (state.status !== "updated" || check?.status === "behind") return null;
  if (state.catalogRefresh === "failed") {
    return {
      state: "warning",
      text: t("CLI updated to {p0}. Model refresh failed. Retry it in Providers.", {
        p0: state.version,
      }),
    };
  }
  return null;
}
/**
 * The CLI version with its update state, refresh and path actions, shown beside the provider's
 * header.
 */
export function ProviderStatusGroup({
  id,
  harness,
  available,
  unknown,
  checkedAt,
  onRowCheck,
}: {
  id?: string;
  harness: HarnessId;
  available: boolean;
  /**
   * No CLI check has answered for this provider: still `checking`, or `unchecked` after the checks
   * ended without an answer. Neither says the CLI is missing.
   */
  unknown?: "checking" | "unchecked";
  /** When this window last finished a version check, if it did. */
  checkedAt: number | null;
  /** Unused; kept optional so callers can drop it. */
  onCheck?: () => void;
  onRowCheck?: (check: HarnessVersionCheck) => void;
  /** Unused; kept optional so callers can drop it. */
  onSetup?: () => void;
}) {
  useLocale();
  const { checks, checking, runs } = useSyncExternalStore(
    subscribeHarnessUpdates,
    getHarnessUpdateSnapshot,
    getHarnessUpdateSnapshot,
  );
  const [local, setLocal] = useState<{
    check: HarnessVersionCheck;
    checks: typeof checks;
    at: number;
  } | null>(null);
  const [rowChecking, setRowChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const check =
    local && local.checks === checks
      ? local.check
      : checks?.find((entry) => entry.harness === harness);
  const lastChecked = local && local.checks === checks ? local.at : checkedAt;
  const onCheck = () => {
    if (rowChecking || checking || run.status === "updating") return;
    setRowChecking(true);
    setCheckError(null);
    void checkHarnessVersions({
      harnesses: [harness],
      installedVersion: async (id) => {
        const inspection = await inspectHarnessBinary(id);
        if (!inspection.version)
          throw new Error(inspection.error ?? t("The CLI reported no version."));
        return inspection.version;
      },
      latestVersion: fetchLatestHarnessVersion,
    })
      .then((result) => {
        if (result[0]) {
          setLocal({ check: result[0], checks, at: Date.now() });
          onRowCheck?.(result[0]);
        }
      })
      .catch((cause: unknown) => setCheckError(errorText(cause)))
      .finally(() => setRowChecking(false));
  };
  const run: HarnessUpdateRun = runs[harness] ?? { status: "idle" };
  const title = HARNESS_TITLE[harness];
  const notice = updateNotice(harness, run, check);
  const notFound = !unknown && !available;
  const canCheck = UPDATABLE_HARNESSES.has(harness);
  // A CLI no probe answered for has nothing to check yet; its version row waits for the answer.
  const busy = canCheck && !unknown && (checking || rowChecking);
  // An unknown version shows nothing rather than a placeholder.
  const version = !notFound && check && check.status !== "unknown" ? check.installed : null;
  const checkLabel = t("{p0}: {p1}", { p0: t("Check for updates"), p1: title });
  const status =
    run.status === "updating"
      ? t("Updating…")
      : run.status === "failed"
        ? t("Update failed")
        : unknown
          ? unknown === "checking"
            ? t("Checking CLI…")
            : t("Not checked")
          : busy
            ? t("Checking…")
            : check?.status === "current"
              ? t("Up to date")
              : !canCheck
                ? t("Unavailable")
                : t("Unknown");
  const StatusIcon =
    run.status === "failed"
      ? CircleX
      : busy || run.status === "updating"
        ? RefreshCw
        : check?.status === "current"
          ? Check
          : CircleHelp;
  // The Update button already says an update is waiting, so the mark would say it twice.
  const updateOffered = !notFound && check?.status === "behind";
  const hint =
    !canCheck && !notFound && !unknown
      ? t("This CLI has no release feed. Update checks are not available.")
      : lastChecked != null && lastChecked !== checkedAt && !notFound
        ? t("Checked {p0}", { p0: formatRelativeTime(lastChecked) })
        : undefined;
  return (
    <div id={id} data-setting-id={`cli-path-${harness}`} className="provider-cli-status">
      <div className="provider-cli-status-line">
        {version ? (
          <Code size="caption" tone="secondary" className="tabular-nums">
            {version}
          </Code>
        ) : null}
        {/* While work runs, its own control shows the progress; the mark would say it twice. */}
        {run.status === "updating" ||
        busy ||
        updateOffered ||
        (notFound && run.status !== "failed") ? null : (
          <Tooltip label={hint ?? status}>
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- passive status details must remain reachable by keyboard to open their tooltip */}
            <span tabIndex={0} role="img" aria-label={status}>
              <StatusIcon
                className="icon-sm shrink-0"
                tone={
                  run.status === "failed"
                    ? "danger"
                    : check?.status === "current"
                      ? "success"
                      : "secondary"
                }
                aria-hidden
              />
            </span>
          </Tooltip>
        )}
        <div className="provider-inventory-actions">
          {updateOffered && check ? (
            <Button
              size="sm"
              variant="primary"
              tone="accent"
              onClick={() => void runHarnessUpdate(check)}
              loading={run.status === "updating"}
              loadingLabel={t("Updating…")}
              tooltip={t("Update {p0} to {p1}", { p0: title, p1: check.latest })}
            >
              {t("Update")}
            </Button>
          ) : null}
          {run.status === "updating" ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void cancelHarnessUpdateRun(harness).catch(() => undefined)}
            >
              {t("Cancel")}
            </Button>
          ) : null}
          {!notFound && !unknown && canCheck ? (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              label={checkLabel}
              loading={busy}
              disabled={busy || run.status === "updating"}
              disabledReason={t("Wait for the update to finish.")}
              onClick={onCheck}
            >
              <RefreshCw className="icon-sm" aria-hidden />
            </Button>
          ) : null}
          <ProviderBinaryControl
            provider={harness}
            missing={notFound}
            showLabel={notFound}
            triggerVariant="ghost"
          />
        </div>
      </div>
      {notice ? (
        <SettingsFeedback
          state={notice.state}
          extra={
            notice.detail ? <ErrorDetails title={notice.text} detail={notice.detail} /> : undefined
          }
        >
          {notice.text}
        </SettingsFeedback>
      ) : null}
      {checkError ? (
        <SettingsFeedback
          state="warning"
          action={{ label: t("Retry"), pending: busy, onClick: onCheck }}
        >
          {t("Could not check: {p0}", { p0: checkError })}
        </SettingsFeedback>
      ) : check?.status === "unknown" && !notFound && !unknown && canCheck ? (
        <SettingsFeedback state="warning">
          {t("Could not check: {p0}", { p0: check.error })}
        </SettingsFeedback>
      ) : null}
    </div>
  );
}
