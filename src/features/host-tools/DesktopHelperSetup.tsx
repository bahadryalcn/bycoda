import { errorText } from "../../shared/lib/errors";
import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { Row } from "../../shared/ui/settings";
import { desktopHelperRequest } from "./desktopControlClient";
import {
  isEarlierBundledHelper,
  type DesktopHelperResponse,
} from "../../shared/model/host-contracts/desktop-helper";
import { InlineError } from "../../shared/ui/InlineError";
import { StatusText } from "../../shared/ui/StatusText";
import { LiveText } from "../../shared/ui/LiveText";
import type { DesktopDriver } from "../../shared/model/host-contracts/desktop-control";

type VerifiedHelper = NonNullable<DesktopHelperResponse["helper"]>;

/**
 * The "Helper" row. It only discovers until an owner or `autoPrepare` starts the same pinned,
 * checksum-verified preparation. `autoPrepare` (computer use switched on) prepares a missing
 * helper once and offers the verified helper to an empty selection or one left behind by an
 * earlier runtime version; it never enables control.
 */
export function DesktopHelperSetup({
  driver = "agent-desktop",
  disabled,
  autoPrepare = false,
  compact = false,
  refreshCount = 0,
  statusUnavailable = false,
  onRetryStatus,
  selectedPath = "",
  onUse,
  onPendingChange,
  onReadyChange,
}: {
  /** Which native driver's helper this row reads and prepares. */
  driver?: DesktopDriver;
  disabled?: boolean;
  autoPrepare?: boolean;
  /** Keep the embedded row for preparation, errors and helper selection. */
  compact?: boolean;
  refreshCount?: number;
  statusUnavailable?: boolean;
  onRetryStatus?: () => void;
  /** Currently selected helper path. An empty or stale bundled selection receives the verified helper automatically. */
  selectedPath?: string;
  onUse: (helper: VerifiedHelper) => void;
  onPendingChange?: (pending: boolean) => void;
  onReadyChange?: (ready: boolean) => void;
}) {
  const [state, setState] = useState<DesktopHelperResponse>();
  // Older Hosts know only agent-desktop and reject an unknown field.
  const driverField = driver === "agent-desktop" ? {} : { driver };
  // A failed status read and a failed preparation/cancel name different operations and retry differently.
  const [readError, setReadError] = useState<string>();
  const [actionError, setActionError] = useState<{ op: "prepare" | "cancel"; detail: string }>();
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const preparing = pending || state?.phase === "preparing";
  const helper = state?.phase === "ready" ? state.helper : undefined;
  const attempted = useRef(false);
  const applied = useRef(false);
  const driverRef = useRef(driver);
  const driverEpochRef = useRef(0);
  const pollSeqRef = useRef(0);
  const latestPollAppliedRef = useRef(0);
  const stalePollBeforeRef = useRef(0);
  const actionErrorPollFloorRef = useRef(0);
  const actionSeqRef = useRef(0);
  const latestActionAppliedRef = useRef(0);
  useEffect(() => {
    onPendingChange?.(preparing);
    return () => onPendingChange?.(false);
  }, [onPendingChange, preparing]);
  useEffect(() => {
    onReadyChange?.(!!helper);
  }, [onReadyChange, helper]);
  useEffect(() => {
    if (driverRef.current !== driver) {
      driverRef.current = driver;
      driverEpochRef.current += 1;
      stalePollBeforeRef.current = pollSeqRef.current;
      actionErrorPollFloorRef.current = pollSeqRef.current;
      attempted.current = false;
      applied.current = false;
      setState(undefined);
      setReadError(undefined);
      setActionError(undefined);
      setPending(false);
    }
    const epoch = driverEpochRef.current;
    // Status reads chain on a timer that stops while the window is hidden; returning to the window reads at once.
    let cancelled = false,
      reading = false,
      failures = 0,
      timer: number | undefined;
    function schedule(delay: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, delay);
    }
    async function read() {
      if (reading) return;
      reading = true;
      const pollSeq = ++pollSeqRef.current;
      try {
        const next = await desktopHelperRequest({
          op: "status",
          ...(driver === "agent-desktop" ? {} : { driver }),
        });
        if (
          !cancelled &&
          driverEpochRef.current === epoch &&
          pollSeq > stalePollBeforeRef.current &&
          pollSeq >= latestPollAppliedRef.current
        ) {
          latestPollAppliedRef.current = pollSeq;
          failures = 0;
          setState(next);
          setReadError(undefined);
          if (pollSeq > actionErrorPollFloorRef.current) {
            setActionError((prev) => {
              if (!prev) return undefined;
              if (next.phase === "ready") return undefined;
              if (prev.op === "cancel" && next.phase !== "preparing") return undefined;
              return prev;
            });
          }
        }
      } catch (cause) {
        if (
          !cancelled &&
          driverEpochRef.current === epoch &&
          pollSeq > stalePollBeforeRef.current &&
          pollSeq >= latestPollAppliedRef.current
        ) {
          latestPollAppliedRef.current = pollSeq;
          failures += 1;
          setReadError(errorText(cause));
        }
      } finally {
        reading = false;
        // Repeated failures back off from 2 s to 30 s instead of waking the window every 2 s.
        if (!cancelled) schedule(Math.min(2000 * 2 ** failures, 30000));
      }
    }
    function tick() {
      if (!document.hidden) void read();
    }
    const onVisible = () => {
      if (!document.hidden) void read();
    };
    void read();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [driver, reload, refreshCount]);
  async function act(op: "prepare" | "cancel") {
    if (pending) return;
    const epoch = driverEpochRef.current;
    const actionSeq = ++actionSeqRef.current;
    stalePollBeforeRef.current = Math.max(stalePollBeforeRef.current, pollSeqRef.current);
    setPending(true);
    setActionError(undefined);
    try {
      const next = await desktopHelperRequest({ op, ...driverField });
      if (driverEpochRef.current !== epoch || actionSeq < latestActionAppliedRef.current) return;
      latestActionAppliedRef.current = actionSeq;
      stalePollBeforeRef.current = Math.max(stalePollBeforeRef.current, pollSeqRef.current);
      setState(next);
      setReadError(undefined);
    } catch (cause) {
      if (driverEpochRef.current !== epoch || actionSeq < latestActionAppliedRef.current) return;
      latestActionAppliedRef.current = actionSeq;
      actionErrorPollFloorRef.current = pollSeqRef.current;
      setActionError({ op, detail: errorText(cause) });
    } finally {
      if (driverEpochRef.current === epoch) setPending(false);
    }
  }
  useEffect(() => {
    if (!autoPrepare) {
      attempted.current = false;
      return;
    }
    if (!state || pending || attempted.current || state.phase === "ready") return;
    attempted.current = true;
    // Deferred one microtask so the pending state is set from a callback, not the effect body.
    if (state.phase !== "preparing")
      void Promise.resolve()
        .then(() => act("prepare"))
        .catch(() => undefined);
  }, [autoPrepare, pending, state]);
  useEffect(() => {
    if (!autoPrepare || applied.current || !helper) return;
    if (selectedPath && !isEarlierBundledHelper(selectedPath, helper.binaryPath)) return;
    applied.current = true;
    onUse(helper);
  }, [autoPrepare, helper, onUse, selectedPath]);
  const visibleReadError = statusUnavailable ? undefined : readError;
  const showingReadError = !actionError && !state?.error && !!visibleReadError;
  const message = actionError?.detail || state?.error || visibleReadError;
  // The parent owns recovery when the computer status is unavailable. Keep polling,
  // and keep a running preparation cancellable even during a Host outage.
  if (statusUnavailable && !preparing && !actionError && !state?.error) return null;
  if (compact && helper && selectedPath === helper.binaryPath && !message && !preparing)
    return null;
  const failed = !helper && !preparing && (!!message || state?.phase === "interrupted");
  const label = preparing
    ? t("Preparing…")
    : helper
      ? t("Ready")
      : failed
        ? t("Error")
        : state
          ? t("Not installed")
          : t("Checking…");
  return (
    <Row
      label={t("Helper")}
      description={driver === "cua-driver" ? "Cua Driver" : "agent-desktop"}
      feedback={
        message ? (
          <InlineError details={message}>
            {showingReadError
              ? t("Could not check the helper.")
              : t("Could not prepare the helper.")}
          </InlineError>
        ) : undefined
      }
    >
      {/* The error line already states a failure; a badge would repeat it. */}
      {failed && message ? null : (
        <>
          <StatusText
            tone={
              preparing || (!state && !failed)
                ? "running"
                : helper
                  ? "done"
                  : failed
                    ? "failed"
                    : "idle"
            }
          >
            {label}
          </StatusText>
          <LiveText className="sr-only" text={label} />
        </>
      )}
      {preparing ? (
        <Button type="button" loading={pending} onClick={() => void act("cancel")}>
          {t("Stop preparation")}
        </Button>
      ) : helper ? (
        selectedPath !== helper.binaryPath && (
          <Button
            type="button"
            disabled={disabled}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() => onUse(helper)}
          >
            {t("Use verified helper")}
          </Button>
        )
      ) : (
        (state || message) && (
          <Button
            type="button"
            disabled={disabled}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() => {
              if (showingReadError) {
                setReadError(undefined);
                if (onRetryStatus) onRetryStatus();
                else setReload((value) => value + 1);
              } else void act("prepare");
            }}
          >
            {failed ? t("Retry") : t("Install")}
          </Button>
        )
      )}
    </Row>
  );
}
