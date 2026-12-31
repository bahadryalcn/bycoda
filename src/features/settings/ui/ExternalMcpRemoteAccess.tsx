import { useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { Code } from "../../../shared/ui/Code";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Row } from "../../../shared/ui/settings";
import { Switch } from "../../../shared/ui/Switch";
import { remoteRequest } from "../../connections/public/connections";
import type { RemoteMachine } from "../../connections";
import { readRemoteMcpStatus, type RemoteMcpStatus } from "../model/externalMcp";
import styles from "./ExternalMcpAccess.module.css";

/**
 * The owner's opt-in to let MCP clients on other computers reach this Host through its public
 * tunnel. Off by default. Remote clients still sign in with OAuth and need the owner's
 * match-code approval; tokens created in Settings keep working on this computer only.
 */
export function ExternalMcpRemoteAccess({
  machine,
  status,
  onChange,
}: {
  machine: RemoteMachine;
  /** Undefined when the Host did not report the setting. */
  status: RemoteMcpStatus | undefined;
  onChange: (status: RemoteMcpStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const label = t("Remote MCP access");
  async function change(enabled: boolean) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const next = readRemoteMcpStatus(
        await remoteRequest<unknown>(machine.id, "mcp.remote.set", { enabled }),
      );
      if (!next) throw new Error("Invalid remote MCP status");
      onChange(next);
    } catch {
      // The Host keeps its previous setting when the change fails; the switch shows it.
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Row
      id="remote-mcp-access"
      label={label}
      info={t(
        "Lets MCP clients on other computers connect through this computer's public tunnel. Each client signs in with OAuth and needs your approval with the code its browser shows. Tokens created here work only on this computer. Off by default.",
      )}
      feedback={
        !status ? (
          <InlineError>{t("Remote MCP access is unavailable. Refresh to try again.")}</InlineError>
        ) : failed ? (
          <InlineError>{t("Remote MCP access could not be changed. Try again.")}</InlineError>
        ) : !status.enabled ? undefined : status.urls.length ? (
          <div className={styles.identity}>
            {status.urls.map((url) => (
              <div key={url} className={styles.actions}>
                <Code size="caption" className="min-w-0 break-all">
                  {url}
                </Code>
                <CopyButton iconOnly size="sm" text={url} label={t("Copy public MCP address")} />
              </div>
            ))}
          </div>
        ) : (
          <InlineMessage tone="warning">
            {t(
              "No public tunnel is running for this computer. Start one in Settings → Devices & sharing to get a public MCP address.",
            )}
          </InlineMessage>
        )
      }
    >
      <Switch
        checked={status?.enabled === true}
        busy={busy}
        disabled={!status}
        aria-label={label}
        onCheckedChange={(enabled) => void change(enabled)}
      />
    </Row>
  );
}
