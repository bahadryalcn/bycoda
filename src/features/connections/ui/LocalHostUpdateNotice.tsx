import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { UpdateImpact } from "./UpdateImpact";
import { hostRestartConsequences } from "./hostRestartConsequences";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { buildIdentity } from "../../../shared/model/build-info";
import { remoteRequest } from "../model/connections";
import { localHostCompatibility } from "../model/buildCompatibility";
import type { HostDescriptor, RemoteMachine } from "../model/protocol";
import { updateBundledHostNow, useBundledHostStatus } from "../model/bundledHostStatus";
import { localHostNotice, type LocalHostCompatibility } from "../model/localHostNotice";
import { errorText } from "../../../shared/lib/errors";

/**
 * Explains a host update the app could not apply yet and lets the owner install it now,
 * after confirming that running work is interrupted; silent when the host is verified current.
 */
export function LocalHostUpdateNotice() {
  useLocale();
  const status = useBundledHostStatus();
  const { confirm, dialog } = useConfirm();
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string>();
  const [compatibility, setCompatibility] = useState<LocalHostCompatibility>("pending");
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep Host compatibility in sync with foreground events and bundled Host changes.
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let lastCheckedAt: number | undefined;
    const loadCompatibility = async (focusWake = false) => {
      if (inFlight) return;
      if (focusWake && lastCheckedAt !== undefined && elapsedSince(lastCheckedAt) < 15_000) return;
      inFlight = true;
      try {
        const machines = await invoke<RemoteMachine[]>("remote_machines");
        const machine = machines.find((entry) => entry.localHost);
        if (!machine) {
          if (!cancelled) setCompatibility("unavailable");
          return;
        }
        const descriptor = await remoteRequest<HostDescriptor>(
          machine.id,
          "environment.describe",
          {},
          true,
        );
        const next = localHostCompatibility(buildIdentity, descriptor) ?? "ok";
        if (!cancelled) setCompatibility(next);
      } catch {
        // An unavailable descriptor is not evidence of a mismatch, and one failed
        // refresh does not undo what an earlier answer already established.
        if (!cancelled)
          setCompatibility((current) => (current === "pending" ? "unavailable" : current));
      } finally {
        inFlight = false;
        lastCheckedAt = monotonicNow();
      }
    };
    void loadCompatibility();
    const onFocus = () => void loadCompatibility(true);
    const stopAppForeground = subscribeAppForeground(onFocus);
    return () => {
      cancelled = true;
      stopAppForeground();
    };
  }, [status?.installed, status?.bundled]);
  const notice = localHostNotice(status, compatibility);
  if (!notice) return null;
  const updateNow = async () => {
    if (updating) return;
    const approved = await confirm({
      title: t("Update this computer's host now?"),
      message: t("The host restarts to install the version included in this app."),
      consequences: hostRestartConsequences(),
      confirmLabel: t("Stop and update"),
      danger: true,
      body: <UpdateImpact target="local-host" />,
    });
    if (!approved) return;
    setUpdating(true);
    setError(undefined);
    try {
      await updateBundledHostNow();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setUpdating(false);
    }
  };
  return (
    <>
      <Alert
        tone={notice.tone}
        title={notice.title}
        action={
          notice.canUpdateNow
            ? { label: t("Update host now"), onClick: () => void updateNow(), pending: updating }
            : undefined
        }
        extra={
          error || notice.raw ? (
            <ErrorDetails
              title={error ? t("The host on this computer could not be updated.") : notice.title}
              detail={error ?? notice.raw!}
            />
          ) : undefined
        }
      >
        {[...notice.details, error ? t("The host on this computer could not be updated.") : ""]
          .filter(Boolean)
          .join(" ")}
      </Alert>
      {dialog}
    </>
  );
}
