import { useEffect, useLayoutEffect, useRef } from "react";
import { sealPairTicket } from "../../../integrations/account-pair-crypto";
import { nearbyAad, type NearbyRequest } from "../../../integrations/nearby-pair";
import { t, useLocale } from "../../../shared/i18n";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { createPairRequestHandler } from "../../account";
import { remoteRequest, useRemoteMachines } from "../model/connections";
import { createDesktopPairingCode } from "../model/connectSchemePairing";
import { isLocalSyncMachine } from "../model/localSync";
import type { RemoteMachine } from "../model/protocol";
import { usePhoneApprovalRequest } from "./PhoneApprovalRequest";

const POLL_MS = 5_000;

const answer = (machine: RemoteMachine, params: Record<string, unknown>) =>
  remoteRequest(machine.id, "desktop.nearby.answer", params, false, true, machine.environmentId);

/** Allowed: a normal one-time pairing ticket, sealed to the key the compared code covers. */
async function allow(machine: RemoteMachine, request: NearbyRequest) {
  // Unlike an account request, this one may come from somebody else's computer: projects only.
  const source = await createDesktopPairingCode(machine, { readAllFiles: false });
  try {
    const sealed = await sealPairTicket(
      JSON.stringify(source.code),
      request.publicKey,
      nearbyAad(request.id, machine.environmentId),
    );
    await answer(machine, { id: request.id, ...sealed });
  } catch (error) {
    await source.cancel();
    throw error;
  }
}

/**
 * Asks the owner before a computer on this network or tailnet is allowed to connect to this one.
 * Needs no account. Renders only the approval dialog; mount once with the workspace notices.
 */
export function NearbyConnectRequests() {
  useLocale();
  const { machines } = useRemoteMachines();
  const local = machines.find(isLocalSyncMachine);
  const localId = local?.id;
  const environmentId = local?.environmentId;
  const { confirm, dialog } = usePhoneApprovalRequest();
  const latest = useRef({ confirm, local });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the running poll's view of this computer and the dialog current without restarting the poll
  useLayoutEffect(() => {
    latest.current = { confirm, local };
  }, [confirm, local]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads this computer's Host for waiting connection requests while the app is visible
  useEffect(() => {
    if (!localId || !environmentId) return;
    const machine = () => {
      const current = latest.current.local;
      if (current?.environmentId !== environmentId)
        throw new Error("This request is no longer being handled.");
      return current;
    };
    const handle = createPairRequestHandler<NearbyRequest>({
      api: {
        denyPairRequest: async ({ params }) => {
          await answer(machine(), { id: params.id, deny: true });
        },
      },
      approve: async () => undefined,
      ask: (request, _approve, endsAt) =>
        latest.current.confirm({
          endsAt,
          title: t("Allow {p0} to connect?", { p0: request.name }),
          message: t("It can then use this computer. Allow only if it shows the code {p0}.", {
            p0: request.code,
          }),
          confirmLabel: t("Allow"),
          cancelLabel: t("Deny"),
          pendingLabel: t("Connecting…"),
          onConfirm: () => allow(machine(), request),
        }),
    });
    const poll = startForegroundPolling(async () => {
      try {
        const { requests } = await remoteRequest<{ requests: NearbyRequest[] }>(
          localId,
          "desktop.nearby.list",
          {},
          true,
          false,
          environmentId,
        );
        handle(requests);
      } catch (error) {
        // A Host from before this method never has requests; other failures are read again.
        if (/unsupported|unknown (?:host )?method/i.test(String(error))) poll.stop();
      }
    }, POLL_MS);
    return () => {
      handle.dispose();
      poll.stop();
    };
  }, [localId, environmentId]);

  return dialog;
}
