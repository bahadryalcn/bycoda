import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { SettingsFeedback } from "../../../shared/ui/settings";
import { useCallback, useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import {
  configureFileAccess,
  revokeFullFileAccess,
  dismissFileAccessRecovery,
  getFileAccessMode,
  getFileAccessRecoveries,
  type FileAccessMode,
  type FileAccessRecovery,
} from "../../../platform/tauri/fileAccess";
import { Group, Row } from "../../../shared/ui/settings";
import { Badge, type BadgeTone } from "../../../shared/ui/Badge";
import { LiveText } from "../../../shared/ui/LiveText";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { errorText } from "../../../shared/lib/errors";
import { PermissionRowTrailing } from "../../permissions";

let lastAccessMode: FileAccessMode | null = null;

export function FileAccessSettings({ embedded = false }: { embedded?: boolean }) {
  useLocale();
  const [mode, setMode] = useState(() => lastAccessMode);
  const [pending, setPending] = useState<"read" | "configure" | null>(null);
  const [error, setError] = useState("");
  const [errorOperation, setErrorOperation] = useState<"read" | "configure" | "dismiss">("read");
  const [failedDismissal, setFailedDismissal] = useState("");
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [recoveries, setRecoveries] = useState<FileAccessRecovery[]>([]);
  const active = useRef(false);
  const operation = useRef(false);
  const refresh = useCallback(async () => {
    if (operation.current) return;
    operation.current = true;
    setPending("read");
    try {
      const [value, notices] = await Promise.all([getFileAccessMode(), getFileAccessRecoveries()]);
      if (active.current) {
        lastAccessMode = value;
        setMode(value);
        setRecoveries(notices);
        setError("");
        setStatusUnavailable(false);
      }
    } catch (reason) {
      if (active.current) {
        setError(errorText(reason));
        setErrorOperation("read");
        setStatusUnavailable(true);
      }
    } finally {
      operation.current = false;
      if (active.current) setPending(null);
    }
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads native access on mount and focus, and drops read results after this surface unmounts
  useEffect(() => {
    active.current = true;
    const onFocus = () => void refresh();
    void refresh();
    const stopAppForeground = subscribeAppForeground(onFocus);
    return () => {
      active.current = false;
      stopAppForeground();
    };
  }, [refresh]);
  // The notice is one-time: dismissing removes it, while its corrupt copy stays on disk.
  const dismiss = async (id: string) => {
    if (operation.current) return;
    operation.current = true;
    try {
      await dismissFileAccessRecovery(id);
      if (active.current) {
        setRecoveries((current) => current.filter((item) => item.id !== id));
        // A failed status read keeps its message and Retry; only this dismissal's failure clears.
        if (errorOperation === "dismiss") setError("");
      }
    } catch (reason) {
      // An unread status outranks a notice that stays on screen with its own Dismiss.
      if (active.current && !statusUnavailable) {
        setError(errorText(reason));
        setErrorOperation("dismiss");
        setFailedDismissal(id);
      }
    } finally {
      operation.current = false;
    }
  };
  const revoke = !embedded && !statusUnavailable && mode === "all-files";
  const review = async () => {
    if (operation.current) return;
    operation.current = true;
    setPending("configure");
    setError("");
    try {
      const value = revoke ? await revokeFullFileAccess() : await configureFileAccess(true);
      lastAccessMode = value;
      if (active.current) {
        setMode(value);
        setStatusUnavailable(false);
      }
    } catch (reason) {
      // Native consent may have persisted before a later step failed. Read back
      // independently; rejection must not imply that access stayed unchanged.
      try {
        const value = await getFileAccessMode();
        lastAccessMode = value;
        if (active.current) {
          setMode(value);
          setStatusUnavailable(false);
        }
      } catch {
        if (active.current) setStatusUnavailable(true);
      }
      if (active.current) {
        setError(errorText(reason));
        setErrorOperation("configure");
      }
    } finally {
      operation.current = false;
      if (active.current) setPending(null);
    }
  };
  const modeLabel =
    mode === "all-files"
      ? t("All files allowed")
      : mode === "selected-folders"
        ? t("Selected folders only")
        : t("Not configured");
  const statusTone: BadgeTone = statusUnavailable
    ? "neutral"
    : mode === "all-files"
      ? "success"
      : mode === "selected-folders"
        ? "info"
        : "neutral";
  const content = (
    <>
      <Row
        id="file-access"
        label={t("Current access")}
        controlWidth="fill"
        info={t(
          "Selected folders may be read-only. Agent approval rules still apply. Remote hosts manage their own file access.",
        )}
        feedback={
          // A background re-read with a known mode renders no feedback, so it must not open the slot.
          recoveries.length > 0 || error ? (
            <>
              {recoveries.map((recovery) => (
                <SettingsFeedback
                  key={recovery.id}
                  state="warning"
                  action={{
                    label: t("Dismiss"),
                    disabled: pending !== null,
                    onClick: () => void dismiss(recovery.id),
                  }}
                >
                  <p>
                    {recovery.kind === "mode"
                      ? t(
                          "Your saved file access choice could not be read, so access is off until you choose it again.",
                        )
                      : t(
                          "Saved folder permissions could not be read, so folders need approval again.",
                        )}
                  </p>
                  <Text as="p" size="caption" tone="secondary" wrap="anywhere">
                    {t("Unreadable copy kept at {p0}", { p0: recovery.quarantine })}
                  </Text>
                </SettingsFeedback>
              ))}
              {error ? (
                <SettingsFeedback
                  state="error"
                  extra={<ErrorDetails detail={error} />}
                  action={{
                    label: t("Retry"),
                    pending: pending === "read",
                    disabled: pending === "configure",
                    onClick: () =>
                      void (errorOperation === "dismiss" ? dismiss(failedDismissal) : refresh()),
                  }}
                >
                  <p>
                    {errorOperation === "read"
                      ? t("Could not read file access status. Retry to check current access.")
                      : errorOperation === "dismiss"
                        ? t("Could not dismiss the notice. Try again.")
                        : t(
                            "Could not confirm the file access operation. Refresh the status before trying again.",
                          )}
                  </p>
                </SettingsFeedback>
              ) : null}
            </>
          ) : null
        }
      >
        <PermissionRowTrailing
          status={
            revoke ||
            (!embedded &&
              !statusUnavailable &&
              mode === "unconfigured") ? null : statusUnavailable || mode !== null ? (
              <>
                <Badge size="sm" tone={statusTone}>
                  <LiveText text={statusUnavailable ? t("Status unavailable") : modeLabel} />
                </Badge>
                {statusUnavailable && mode !== null ? (
                  <Text as="span" size="caption" tone="secondary" leading="inherit">
                    {t("Last known access: {p0}", { p0: modeLabel })}
                  </Text>
                ) : null}
              </>
            ) : pending === "read" && !error ? (
              <Skeleton inline width="7rem" label={t("Loading…")} />
            ) : null
          }
          action={
            <Button
              size="sm"
              fullWidth
              stableWidth={false}
              loading={pending === "configure"}
              loadingLabel={pending === "configure" ? t("Waiting for approval…") : undefined}
              disabled={pending !== null || mode === null || statusUnavailable}
              disabledReason={
                statusUnavailable
                  ? t("File access status is unavailable.")
                  : t("Wait for the current operation to finish")
              }
              onClick={() => void review()}
            >
              {revoke
                ? t("Revoke full access")
                : !embedded && !statusUnavailable && mode === "unconfigured"
                  ? t("Give access")
                  : t("Manage")}
            </Button>
          }
        />
      </Row>
    </>
  );
  return embedded ? (
    content
  ) : (
    <Group id="file-access-permissions" title={t("File access")}>
      {content}
    </Group>
  );
}
