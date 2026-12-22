import { errorText } from "../../shared/lib/errors";
import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { Row } from "../../shared/ui/settings";
import { desktopHelperRequest } from "./desktopControlClient";
import type { DesktopHelperResponse } from "../../shared/model/host-contracts/desktop-helper";
import { InlineError } from "../../shared/ui/InlineError";
import { Badge } from "../../shared/ui/Badge";
import { LiveText } from "../../shared/ui/LiveText";
import type { DesktopDriver } from "../../shared/model/host-contracts/desktop-control";

type VerifiedHelper = NonNullable<DesktopHelperResponse["helper"]>;

/**
 * True when `selected` is the same bundled helper inside an earlier versioned runtime folder
 * (`…/runtime/<version>/…`). An update removes that folder, so the old path no longer exists.
 */
export function isEarlierBundledHelper(selected: string, verified: string) {
  const parts = (path: string) => path.replace(/\\/g, "/").toLowerCase().split("/");
  const a = parts(selected),
    b = parts(verified);
  const runtime = b.lastIndexOf("runtime");
  if (runtime < 0 || a.length !== b.length || a[runtime + 1] === b[runtime + 1]) return false;
  return a.every((part, index) => index === runtime + 1 || part === b[index]);
}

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
  /** Currently selected helper path. An empty or stale bundled selection receives the verified helper automatically. */
  selectedPath?: string;
  onUse: (helper: VerifiedHelper) => void;
  onPendingChange?: (pending: boolean) => void;
  onReadyChange?: (ready: boolean) => void;
}) {
  const [state, setState] = useState<DesktopHelperResponse>();
  // Older Hosts know only agent-desktop and reject an unknown field.
  const driverField = driver === "agent-desktop" ? {} : { driver };
  // A failed status read and a failed preparation name different operations and retry differently.
  const [error, setError] = useState<{ read: boolean; detail: string }>();
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const preparing = pending || state?.phase === "preparing";
  const helper = state?.phase === "ready" ? state.helper : undefined;
  const attempted = useRef(false);
  const applied = useRef(false);
  useEffect(() => {
    onPendingChange?.(preparing);
    return () => onPendingChange?.(false);
  }, [onPendingChange, preparing]);
  useEffect(() => {
    onReadyChange?.(!!helper);
  }, [onReadyChange, helper]);
  useEffect(() => {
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
      try {
        const next = await desktopHelperRequest({
          op: "status",
          ...(driver === "agent-desktop" ? {} : { driver }),
        });
        if (!cancelled) {
          failures = 0;
          setState(next);
          setError(undefined);
        }
      } catch (cause) {
        if (!cancelled) {
          failures += 1;
          setError({ read: true, detail: errorText(cause) });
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
  }, [driver, reload]);
  async function act(op: "prepare" | "cancel") {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      setState(await desktopHelperRequest({ op, ...driverField }));
    } catch (cause) {
      setError({ read: false, detail: errorText(cause) });
    } finally {
      setPending(false);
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
  const message = error?.detail || state?.error;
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
      description={t("Helper readiness is separate from OS access and running computer use.")}
      feedback={
        message ? (
          <InlineError details={message}>
            {error?.read ? t("Could not check the helper.") : t("Could not prepare the helper.")}
          </InlineError>
        ) : undefined
      }
    >
      {/* The error line already states a failure; a badge would repeat it. */}
      {failed && message ? null : (
        <>
          <Badge
            appearance="subtle"
            tone={preparing ? "info" : helper ? "success" : failed ? "danger" : "neutral"}
          >
            {label}
          </Badge>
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
              if (error?.read) setReload((value) => value + 1);
              else void act("prepare");
            }}
          >
            {failed ? t("Retry") : t("Install")}
          </Button>
        )
      )}
    </Row>
  );
}
