import { invoke } from "@tauri-apps/api/core";
import { remoteRequest } from "../../connections/public/connections";
import { retryOnLocalHostAvailable } from "../../connections/public/localHostRetry";
import type { RemoteMachine } from "../../connections";
import {
  disabledModelIds,
  loadHiddenPickerProviders,
  subscribeModels,
  subscribePickerVisibility,
} from "./models";

const currentLists = () => ({
  disabledModels: disabledModelIds(),
  disabledProviders: [...loadHiddenPickerProviders()].sort(),
});

/** True when this origin has explicitly stored model or provider toggles, so startup never wipes the Host from a fresh dev/webview origin. */
function hasStoredLocalLists(): boolean {
  try {
    return (
      localStorage.getItem("bycoda.disabledModels") !== null ||
      localStorage.getItem("bycoda.hiddenPickerProviders") !== null
    );
  } catch {
    return false;
  }
}

/**
 * Publishes the models and providers turned off in Settings to this desktop's Host: it hides the
 * models from the catalog it serves phones, and automatic model choice skips both. Runs once on
 * load, then after each change; a push that finds the local Host missing or failing retries on a
 * short backoff and when the Host reports recovery, always with the current lists.
 */
export function startModelEnabledHostSync(): () => void {
  let sent = "";
  let epoch = 0;
  let running: Promise<void> | undefined;
  const retry = retryOnLocalHostAvailable(
    () => push(),
    () => {
      sent = "";
      epoch++;
    },
  );
  const push = () => {
    const lists = currentLists();
    const body = JSON.stringify(lists);
    if (body === sent || running) return;
    const attemptEpoch = epoch;
    running = (async () => {
      const machine = await invoke<RemoteMachine | null>("local_host_connect");
      if (!machine) {
        retry.later();
        return;
      }
      // Older Hosts ignore the provider list and keep honoring the model list.
      await remoteRequest(
        machine.id,
        "host.settings.save",
        { ...lists, ackOnly: true, includeUsage: false },
        false,
        true,
      );
      if (attemptEpoch === epoch) sent = body;
      retry.reset();
    })()
      .catch((error) => {
        console.warn("Publishing enabled models failed", error);
        retry.later();
      })
      .finally(() => {
        running = undefined;
        if (JSON.stringify(currentLists()) !== body || attemptEpoch !== epoch) push();
      });
  };
  const initial = currentLists();
  if (
    initial.disabledModels.length > 0 ||
    initial.disabledProviders.length > 0 ||
    hasStoredLocalLists()
  ) {
    push();
  }
  const unsubscribeModels = subscribeModels(push);
  const unsubscribeProviders = subscribePickerVisibility(push);
  return () => {
    unsubscribeModels();
    unsubscribeProviders();
    retry.stop();
  };
}
