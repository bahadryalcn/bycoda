import type { TunnelAccess } from "../../../shared/model/host-contracts/dev-servers";
import { remoteRequest } from "./connections";
import type { RemoteMachine } from "./protocol";

/** Whether paired devices may open this computer's server links. */
export const tunnelAccessApi = {
  status: (machine: RemoteMachine) =>
    remoteRequest<TunnelAccess>(
      machine.id,
      "devServers.tunnelAccess",
      {},
      true,
      true,
      machine.environmentId,
    ),
  setEnabled: (machine: RemoteMachine, enabled: boolean) =>
    remoteRequest<TunnelAccess>(
      machine.id,
      "devServers.setTunnelAccess",
      { enabled },
      false,
      true,
      machine.environmentId,
    ),
};
