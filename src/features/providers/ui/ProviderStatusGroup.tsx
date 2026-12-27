import { Text } from "../../../shared/ui/Text";
import { useState, useSyncExternalStore } from "react";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { formatRelativeTime } from "../../../shared/i18n/format";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Code } from "../../../shared/ui/Code";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Heading } from "../../../shared/ui/Heading";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { RefreshCw, Check, X } from "../../../shared/ui/icons";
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
      <span className="provider-detail-icon inline-flex shrink-0">
        <HarnessIcon harness={harness} size="header" />
      </span>
      <Heading size="item" level={3} className="provider-detail-title">
        {HARNESS_TITLE[harness]}
      </Heading>
      {harness === "grok" || (harness === "cursor" && signInCompleted) ? (
        <Text as="span" size="caption" tone="secondary" className="provider-detail-sign-in">
          {harness === "grok"
            ? t("Sign-in: {p0}", { p0: grokAuth.label })
            : t("CLI sign-in completed")}
        </Text>
      ) : null}
    </header>
  );
}
/** Detail below the line: why an update stopped, or what a finished one left unverified. */
function updateNotice(
  harness: HarnessId,
  state: HarnessUpdateRun,
  check: HarnessVersionCheck | undefined,
): { state: "error" | "warning"; text: string; detail?: string } | null {
  if (state.status === "failed") {
    const { headline, detail } = describeHarnessUpdateFailure(harness, state.failure);
    // The user's own Cancel is not an error.
    return {
      state: state.failure.kind === "cancelled" ? "warning" : "error",
      text: headline,
      detail,
    };
  }
  if (state.status !== "updated" || check?.status === "behind") return null;
  if (state.catalogRefresh === "failed") {
    return {
      state: "warning",
      text: t(
        "CLI updated to {p0}. Model refresh failed. Retry it in Settings → Accounts and defaults → Providers.",
        {
          p0: state.version,
        },
      ),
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
  const version = !notFound && !unknown && check?.status !== "unknown" ? check?.installed : null;
  const checkLabel = t("{p0}: {p1}", { p0: t("Check for updates"), p1: title });
  const updating = run.status === "updating";
  const updateOffered = !notFound && !unknown && check?.status === "behind";
  const checkedHint =
    lastChecked != null && lastChecked !== checkedAt
      ? t("Checked {p0}", { p0: formatRelativeTime(lastChecked) })
      : t("Up to date");
  return (
    <div id={id} data-setting-id={`cli-path-${harness}`} className="provider-cli-status">
      <div className="provider-cli-status-line">
        {version ? (
          <Code size="caption" tone="secondary" className="tabular-nums">
            {updateOffered ? `${version} → ${check.latest}` : version}
          </Code>
        ) : null}
        {unknown === "checking" ? (
          <LoadingText size="caption" tone="secondary" delay={false}>
            {t("Checking CLI…")}
          </LoadingText>
        ) : unknown === "unchecked" ? (
          <Text size="caption" tone="secondary">
            {t("Not checked")}
          </Text>
        ) : !canCheck && !notFound ? (
          <InfoTooltip label={t("Unavailable")}>
            {t("This CLI has no release feed. Update checks are not available.")}
          </InfoTooltip>
        ) : version && check?.status === "current" && !updating && !notice ? (
          <Tooltip label={checkedHint}>
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- passive status details must remain reachable by keyboard to open their tooltip */}
            <span tabIndex={0} role="img" aria-label={t("Up to date")}>
              <Check className="icon-sm shrink-0" tone="success" aria-hidden />
            </span>
          </Tooltip>
        ) : null}
        <div className="provider-inventory-actions">
          {updateOffered ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runHarnessUpdate(check)}
              disabled={busy}
              loading={updating}
              loadingLabel={t("Updating…")}
              tooltip={t("Update {p0} to {p1}", { p0: title, p1: check.latest })}
            >
              {run.status === "failed" ? t("Retry") : t("Update")}
            </Button>
          ) : updating ? (
            <LoadingText size="caption" tone="secondary" delay={false}>
              {t("Updating…")}
            </LoadingText>
          ) : null}
          {run.status === "updating" && !run.verifying ? (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              label={t("Cancel")}
              onClick={() => void cancelHarnessUpdateRun(harness).catch(() => undefined)}
            >
              <X className="icon-sm" aria-hidden />
            </Button>
          ) : !notFound && !unknown && canCheck ? (
            // Stays, disabled, while a finished updater is verified so the row does not shift.
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              label={checkLabel}
              tooltip={checkLabel}
              loading={rowChecking}
              disabled={busy || updating}
              disabledReason={t("Wait for the current action to finish.")}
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
