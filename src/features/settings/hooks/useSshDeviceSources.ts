import { useEffect, useState } from "react";
import type { ServerRecord } from "../../connections/public/serverInventory";
import { errorText } from "../../../shared/lib/errors";
import {
  installSshDeviceSourceHandoff,
  supplySshDeviceSources,
  type SshDeviceSource,
} from "../model/sshDeviceSources";

export type SshDeviceSourcesState = {
  /** Whether this computer's Host advertises SSH device sources; false hides every SSH surface. */
  supported: boolean;
  loaded: boolean;
  sources: SshDeviceSource[];
  /** Problems this computer found before sending a saved server, by source ID. */
  problems: Record<string, string>;
  servers: ServerRecord[];
  error?: string;
  refresh: () => void;
};

/**
 * Loads this Host's SSH device sources after handing every `needsDesktop` source its saved server.
 * One run per mount and per `refresh`; there is no polling. Mount this where the Devices panel or
 * Device sources settings are open.
 */
export function useSshDeviceSources(enabled = true): SshDeviceSourcesState {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<Omit<SshDeviceSourcesState, "refresh">>({
    supported: false,
    loaded: false,
    sources: [],
    problems: {},
    servers: [],
  });
  // Reason: read the Host's sources once when the surface opens or refreshes, ignoring a late reply.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Load the sources and resupply saved servers while the surface is mounted.
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    installSshDeviceSourceHandoff();
    supplySshDeviceSources()
      .then((result) => {
        if (!active) return;
        if (!result) {
          setState({ supported: false, loaded: true, sources: [], problems: {}, servers: [] });
          return;
        }
        setState({
          supported: true,
          loaded: true,
          sources: result.sources,
          problems: result.problems,
          servers: result.servers,
        });
      })
      .catch((reason: unknown) => {
        if (active) setState((current) => ({ ...current, loaded: true, error: errorText(reason) }));
      });
    return () => {
      active = false;
    };
  }, [enabled, version]);
  return { ...state, refresh: () => setVersion((value) => value + 1) };
}
