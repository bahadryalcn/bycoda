import { useSyncExternalStore } from "react";
import { readRemoteConnection, subscribeChanges } from "../model/remoteHealth";
import { isReconnecting, subscribeReconnecting } from "../model/remoteReconnect";
import { serverOverview } from "../model/serverOverview";
import type { ServerRecord } from "../model/serverInventory";
import { useForwardStatuses } from "./useForwardStatuses";
export type ForwardSnapshot = ReturnType<typeof useForwardStatuses>;
function subscribe(listener: () => void) {
  const health = subscribeChanges(listener),
    reconnect = subscribeReconnecting(listener);
  return () => {
    health();
    reconnect();
  };
}
const inactive = () => () => {};
export function useServerOverview(servers: ServerRecord[], visible: boolean) {
  const snapshot = () =>
    servers
      .map(({ machine }) =>
        !machine
          ? ""
          : isReconnecting(machine.environmentId)
            ? "reconnecting"
            : readRemoteConnection(machine.environmentId).status,
      )
      .join("|");
  const health = useSyncExternalStore(visible ? subscribe : inactive, snapshot, snapshot);
  const forwards = useForwardStatuses(null, visible);
  return {
    forwards,
    ...serverOverview(
      servers,
      health.split("|"),
      forwards.verified ? forwards.statuses : undefined,
    ),
  };
}
