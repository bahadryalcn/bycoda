import { useEffect, useState } from "react";
import {
  isPrimaryWorkspaceWindow,
  trackPrimaryWorkspaceWindow,
} from "../../../features/sessions/data/primaryWorkspaceWindow";
import { currentWindowLabel, listenWindow } from "../../../platform/tauri/listenWindow";

/** Whether this is the primary workspace window, also after the previous one closed. */
export function usePrimaryWorkspaceWindow(): boolean {
  const [primary, setPrimary] = useState(isPrimaryWorkspaceWindow);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follows which window the app names as primary; it changes when that window closes.
  useEffect(() => {
    let disposed = false;
    const unlisten = listenWindow<string>("workspace-primary-changed", ({ payload }) =>
      setPrimary(payload === currentWindowLabel()),
    );
    void trackPrimaryWorkspaceWindow().then(() => {
      if (!disposed) setPrimary(isPrimaryWorkspaceWindow());
    });
    return () => {
      disposed = true;
      unlisten();
    };
  }, []);
  return primary;
}
