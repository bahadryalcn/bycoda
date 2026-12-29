import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Row } from "../../../shared/ui/settings";
import { Spinner } from "../../../shared/ui/Spinner";
import { Switch } from "../../../shared/ui/Switch";
import {
  canPairPhone,
  canTurnOn,
  readPhoneAccess,
  readyPhoneRoutes,
  switchPhoneAccess,
} from "../model/phoneAccess";
import { phonePairingApi } from "../model/phonePairingApi";
import { localizeMobileAccessText } from "../model/phonePairingContract";
import type { PhoneAccess } from "../model/phonePairingTypes";
import type { RemoteMachine } from "../model/protocol";

/**
 * Whether phones may connect to this computer, on every private network it has: the home network
 * and Tailscale go on and off together. Reading never turns anything on.
 * Without this computer's Host the row stays, so a search still lands on it and says why.
 */
export function PhoneAccessRow({
  machine,
  active,
}: {
  machine: RemoteMachine | undefined;
  active: boolean;
}) {
  const label = t("Allow my phones to connect");
  const [access, setAccess] = useState<PhoneAccess>();
  const [readError, setReadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads the Host's phone listeners each time the tab shows; a late answer after unmount is dropped.
  useEffect(() => {
    alive.current = true;
    if (!active || !machine) return;
    void readPhoneAccess(phonePairingApi, machine).then(
      (next) => {
        if (!alive.current) return;
        setReadError(false);
        setAccess(next);
      },
      () => {
        if (!alive.current) return;
        setReadError(true);
        setAccess(undefined);
      },
    );
    return () => {
      alive.current = false;
    };
  }, [active, machine, revision]);

  const change = async (on: boolean) => {
    if (!access || !machine) return;
    setPending(true);
    setError("");
    try {
      const next = await switchPhoneAccess(phonePairingApi, machine, on, access);
      if (next.failure) throw next.failure.reason;
      if (alive.current) setAccess(next.access);
    } catch (reason) {
      if (!alive.current) return;
      setError(errorText(reason));
      // One of the two may have changed before the other failed.
      setRevision((value) => value + 1);
    } finally {
      if (alive.current) setPending(false);
    }
  };

  const ready = access ? readyPhoneRoutes(access) : [];
  const on = ready.length > 0;
  const possible = access !== undefined && canPairPhone(access);
  const feedback = !machine ? (
    <InlineMessage tone="neutral" live="off">
      {t("The host on this computer is not running.")}
    </InlineMessage>
  ) : error ? (
    <InlineError details={error}>{t("Could not change phone access.")}</InlineError>
  ) : readError ? (
    <InlineError retry={{ onRetry: () => setRevision((value) => value + 1) }}>
      {t("Status unavailable")}
    </InlineError>
  ) : on && access?.lan?.networkHint ? (
    <InlineMessage tone="warning">{localizeMobileAccessText(access.lan.networkHint)}</InlineMessage>
  ) : on && access?.tailscale && canTurnOn(access.tailscale) ? (
    <InlineMessage
      tone="neutral"
      live="off"
      action={{ label: t("Use Tailscale too"), onClick: () => void change(true) }}
    >
      {access.tailscale.reason
        ? localizeMobileAccessText(access.tailscale.reason, machine?.name)
        : t("Phones can connect over Tailscale as well, so they work away from home.")}
    </InlineMessage>
  ) : access && !possible ? (
    <InlineMessage tone="neutral" live="off">
      {access.lan?.reason
        ? localizeMobileAccessText(access.lan.reason, machine?.name)
        : t("This computer is not on a network.")}
    </InlineMessage>
  ) : undefined;

  return (
    <Row
      id="connections-phone"
      label={label}
      info={t(
        "Paired phones reach this computer over your home network or Tailscale, encrypted. Away from home, the phone and this computer both need Tailscale on. It is never open to the public internet.",
      )}
      description={
        !on
          ? undefined
          : ready.includes("tailscale")
            ? t("Works at home and away")
            : t("Works at home only")
      }
      descriptionVisible
      feedback={feedback}
    >
      <span className="connections-inline-status" aria-hidden={!pending || undefined}>
        {pending ? <Spinner size="sm" /> : null}
      </span>
      <Switch
        checked={on}
        disabled={!possible || pending}
        aria-label={label}
        onCheckedChange={(next) => void change(next)}
      />
    </Row>
  );
}
