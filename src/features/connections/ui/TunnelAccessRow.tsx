import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { InlineError } from "../../../shared/ui/InlineError";
import { Row } from "../../../shared/ui/settings";
import { Spinner } from "../../../shared/ui/Spinner";
import { Switch } from "../../../shared/ui/Switch";
import { isDesktopAccessUnsupportedError } from "../model/desktopAccess";
import type { RemoteMachine } from "../model/protocol";
import { tunnelAccessApi } from "../model/tunnelAccess";

/**
 * Lets paired devices open websites running on this computer. On by default; hidden on a Host
 * that does not have the setting.
 */
export function TunnelAccessRow({ machine, active }: { machine: RemoteMachine; active: boolean }) {
  const label = t("Open server links on paired devices");
  const [enabled, setEnabled] = useState<boolean>();
  const [unsupported, setUnsupported] = useState(false);
  const [readError, setReadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads the Host's devServers.tunnelAccess setting while the page is open and drops late answers on unmount.
  useEffect(() => {
    alive.current = true;
    if (!active) return;
    setReadError(false);
    void tunnelAccessApi.status(machine).then(
      (next) => {
        if (!alive.current) return;
        setUnsupported(false);
        setEnabled(next.enabled);
      },
      (reason) => {
        if (!alive.current) return;
        if (isDesktopAccessUnsupportedError(reason)) setUnsupported(true);
        else setReadError(true);
        setEnabled(undefined);
      },
    );
    return () => {
      alive.current = false;
    };
  }, [active, machine, revision]);

  if (unsupported) return null;

  const change = async (next: boolean) => {
    setPending(true);
    setError("");
    try {
      const result = await tunnelAccessApi.setEnabled(machine, next);
      if (alive.current) setEnabled(result.enabled);
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      if (alive.current) setPending(false);
    }
  };

  return (
    <Row
      label={label}
      info={t(
        "Paired computers and phones can open websites running on this computer from chat links. bycoda's own ports stay closed. Turning this off closes open connections.",
      )}
      feedback={
        error ? (
          <InlineError details={error}>{t("Could not change server link access.")}</InlineError>
        ) : readError ? (
          <InlineError retry={{ onRetry: () => setRevision((value) => value + 1) }}>
            {t("Status unavailable")}
          </InlineError>
        ) : undefined
      }
    >
      <span className="connections-inline-status" aria-hidden={!pending || undefined}>
        {pending ? <Spinner size="sm" /> : null}
      </span>
      <Switch
        checked={enabled === true}
        disabled={enabled === undefined || pending}
        aria-label={label}
        onCheckedChange={(next) => void change(next)}
      />
    </Row>
  );
}
