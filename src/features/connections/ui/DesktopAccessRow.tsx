import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Row } from "../../../shared/ui/settings";
import { Spinner } from "../../../shared/ui/Spinner";
import { Switch } from "../../../shared/ui/Switch";
import {
  desktopAccessApi,
  isDesktopAccessUnsupportedError,
  type DesktopAccessStatus,
} from "../model/desktopAccess";
import type { RemoteMachine } from "../model/protocol";

/**
 * Private desktop-to-desktop TLS listener on this computer's LAN and Tailscale IPv4 addresses.
 * Gracefully hides itself on older Hosts that do not implement `desktop.access.v1`.
 */
export function DesktopAccessRow({ machine, active }: { machine: RemoteMachine; active: boolean }) {
  const label = t("Direct computer access (LAN & Tailscale)");
  const [status, setStatus] = useState<DesktopAccessStatus>();
  const [unsupported, setUnsupported] = useState(false);
  const [readError, setReadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads the Host's desktop.access.status listener state whenever Advanced opens and drops late answers on unmount.
  useEffect(() => {
    alive.current = true;
    if (!active) return;
    setReadError(false);
    void desktopAccessApi.status(machine, true).then(
      (next) => {
        if (!alive.current) return;
        if (!next) {
          setUnsupported(true);
          setStatus(undefined);
          return;
        }
        setUnsupported(false);
        setReadError(false);
        setStatus(next);
      },
      (reason) => {
        if (!alive.current) return;
        if (isDesktopAccessUnsupportedError(reason)) {
          setUnsupported(true);
          setStatus(undefined);
          return;
        }
        setReadError(true);
        setStatus(undefined);
      },
    );
    return () => {
      alive.current = false;
    };
  }, [active, machine, revision]);

  if (unsupported) return null;

  const change = async (enabled: boolean) => {
    setPending(true);
    setError("");
    try {
      const next = await desktopAccessApi.setEnabled(machine, enabled);
      if (alive.current && next) setStatus(next);
    } catch (reason) {
      if (alive.current) {
        if (isDesktopAccessUnsupportedError(reason)) {
          setUnsupported(true);
          setStatus(undefined);
        } else {
          setError(errorText(reason));
        }
      }
    } finally {
      if (alive.current) setPending(false);
    }
  };

  const on = status?.enabled === true;
  const readyEndpoints =
    status?.state === "ready"
      ? [
          status.lan ? t("LAN {p0}", { p0: status.lan.endpoint }) : null,
          status.tailscale ? t("Tailscale {p0}", { p0: status.tailscale.endpoint }) : null,
        ].filter((entry): entry is string => Boolean(entry))
      : [];

  const feedback = error ? (
    <InlineError details={error}>{t("Could not change direct computer access.")}</InlineError>
  ) : readError ? (
    <InlineError retry={{ onRetry: () => setRevision((value) => value + 1) }}>
      {t("Status unavailable")}
    </InlineError>
  ) : readyEndpoints.length > 0 ? (
    <InlineMessage tone="neutral" live="off">
      {readyEndpoints.join(" · ")}
    </InlineMessage>
  ) : status?.state === "unavailable" && status.reason ? (
    <InlineMessage tone="neutral" live="off">
      {status.reason}
    </InlineMessage>
  ) : undefined;

  return (
    <Row
      label={label}
      info={t(
        "Other computers on your local network or Tailscale network can find and connect directly over encrypted TLS without SSH or the public internet.",
      )}
      feedback={feedback}
    >
      <span className="connections-inline-status" aria-hidden={!pending || undefined}>
        {pending ? <Spinner size="sm" /> : null}
      </span>
      <Switch
        checked={on}
        disabled={!status || pending}
        aria-label={label}
        onCheckedChange={(next) => void change(next)}
      />
    </Row>
  );
}
