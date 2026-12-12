import { useEffect, useRef, useState } from "react";
import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import { t } from "../../../shared/i18n";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Row } from "../../../shared/ui/settings";
import { Spinner } from "../../../shared/ui/Spinner";
import { Switch } from "../../../shared/ui/Switch";
import { phonePairingApi } from "../model/phonePairingApi";
import type { RemoteMachine } from "../model/protocol";
import { errorText } from "../../../shared/lib/errors";

/**
 * One of this computer's phone listeners: the local network one, or the Tailscale one, which
 * is bound to this computer's tailnet address only. Reading never enables anything; turning
 * it off acts at once, since turning it on again is one click.
 */
export function LocalNetworkAccessRow({
  machine,
  active,
  mode = "lan",
}: {
  machine: RemoteMachine;
  active: boolean;
  mode?: "lan" | "tailscale";
}) {
  const lan = mode === "lan";
  const label = lan ? t("Local network access") : t("Tailscale (private)");
  const [status, setStatus] = useState<MobileAccessStatus>();
  const [readError, setReadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads the Host's network listener each time the tab shows; a late answer after unmount is dropped.
  useEffect(() => {
    alive.current = true;
    if (!active) return;
    setReadError(false);
    void phonePairingApi.access(machine, mode).then(
      (next) => {
        if (alive.current) {
          setReadError(false);
          setStatus(next);
        }
      },
      () => {
        if (alive.current) {
          setReadError(true);
          setStatus(undefined);
        }
      },
    );
    return () => {
      alive.current = false;
    };
  }, [active, machine, mode, revision]);

  const change = async (on: boolean) => {
    setPending(true);
    setError("");
    try {
      const next = on
        ? await phonePairingApi.enable(machine, mode)
        : await phonePairingApi.disable?.(machine, mode);
      if (alive.current && next) setStatus(next);
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      if (alive.current) setPending(false);
    }
  };

  const on = status?.state === "ready";
  // No tailnet address means Tailscale is not running or signed in on this computer.
  const noTailnet =
    !readError && !lan && status?.state === "unavailable" && !status.addresses?.length;
  const feedback = error ? (
    <InlineError details={error}>
      {lan ? t("Could not change local network access.") : t("Could not save changes")}
    </InlineError>
  ) : readError ? (
    <InlineError retry={{ onRetry: () => setRevision((value) => value + 1) }}>
      {t("Status unavailable")}
    </InlineError>
  ) : status?.networkHint ? (
    <InlineMessage tone="warning">{status.networkHint}</InlineMessage>
  ) : noTailnet ? (
    <InlineMessage tone="neutral">
      {t(
        "Tailscale is not connected on this computer. Install Tailscale and sign in, then check again.",
      )}
    </InlineMessage>
  ) : status && !on && status.state !== "setup-required" && status.reason ? (
    <InlineMessage tone="neutral">{status.reason}</InlineMessage>
  ) : undefined;

  return (
    <>
      <Row
        label={label}
        info={
          lan
            ? t(
                "Phones on the same Wi-Fi or local network can reach this computer. Pairing and workspace data are encrypted.",
              )
            : t(
                "Only devices signed in to the same Tailscale network can connect. This computer is never reachable from the public internet.",
              )
        }
        feedback={feedback}
      >
        <span className="connections-inline-status" aria-hidden={!pending || undefined}>
          {pending ? <Spinner size="sm" /> : null}
        </span>
        <Switch
          checked={on}
          disabled={!status || pending || noTailnet}
          aria-label={label}
          onCheckedChange={(next) => void change(next)}
        />
      </Row>
    </>
  );
}
