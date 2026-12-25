import { useEffect } from "react";
import { startMachineUpdates } from "../../features/connections/model/machineUpdates";
import { readAppVersion } from "./updater";

/** After an app update, brings the connected computers the owner approved with it to this version. */
export function useMachineUpdates(): void {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Run the approved updates of other computers while the workspace is open.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let closed = false;
    void readAppVersion()
      .then((version) => {
        if (!closed) stop = startMachineUpdates(version);
      })
      .catch((reason: unknown) => console.warn("Could not read the app version", reason));
    return () => {
      closed = true;
      stop?.();
    };
  }, []);
}
