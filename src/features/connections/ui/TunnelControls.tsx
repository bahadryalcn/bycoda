import { useId, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { isLocalSyncMachine } from "../model/localSync";
import type { RemoteMachine } from "../model/protocol";
import { TunnelRows } from "./TunnelRows";
import { TunnelStartForm, useTunnelDraft, useTunnelStart } from "./TunnelStartForm";
import { issueCopy } from "./tunnelCopy";
import { useTunnelSession } from "./useTunnelSession";
import "./external-tunnels.css";

const machineLabel = (machine: RemoteMachine) =>
  isLocalSyncMachine(machine) ? t("This computer") : machine.name;

/** The status and repair notices a machine's tunnel read can raise. */
function TunnelNotices({ session }: { session: ReturnType<typeof useTunnelSession> }) {
  const { state, overview } = session;
  const [repairNoticeDismissed, setRepairNoticeDismissed] = useState(false);
  return (
    <>
      {overview?.repair && !repairNoticeDismissed ? (
        <Alert tone="info" onDismiss={() => setRepairNoticeDismissed(true)}>
          {t("Tunnel settings were damaged and repaired; {p0} entries could not be recovered.", {
            p0: String(overview.repair.dropped),
          })}
        </Alert>
      ) : null}
      {/* No retry here: the start form has its own "Check again". */}
      {state.issue ? (
        <Alert tone="danger">{issueCopy(state.issue, session.remoteName)}</Alert>
      ) : null}
    </>
  );
}

/** Keyed by machine identity at each entry point, so responses cannot cross hosts. */
export function TunnelControls({
  machine,
  initialLocalUrl = "3000",
  active = true,
}: {
  machine: RemoteMachine;
  initialLocalUrl?: string;
  active?: boolean;
}) {
  useLocale();
  const formId = useId();
  const session = useTunnelSession(machine, active);
  const draft = useTunnelDraft(initialLocalUrl);
  const { canStart, blockedReason, start } = useTunnelStart(session, draft);
  const { state, action } = session;
  return (
    <Text
      as="div"
      size="secondary"
      tone="primary"
      leading="inherit"
      className="external-tunnel-controls"
      aria-busy={state.pending || state.phase === "loading"}
    >
      <TunnelRows session={session} active={active} />
      <TunnelNotices session={session} />
      <TunnelStartForm
        session={session}
        draft={draft}
        machineLabel={machineLabel(machine)}
        formId={formId}
        onStart={start}
        submit={
          <Button
            stableWidth
            type="submit"
            variant="primary"
            loading={state.pending && action === "start"}
            disabled={!canStart}
            disabledReason={blockedReason}
          >
            {t("Share")}
          </Button>
        }
      />
    </Text>
  );
}
