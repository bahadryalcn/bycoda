import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { invoke } from "@tauri-apps/api/core";
import {
  HOST_MODEL_ROUTING,
  ModelRoutingGetResultSchema,
  type ModelRoutingState,
} from "../../../shared/model/host-contracts/model-routing";
import type { DelegateModelRef } from "../../../shared/model/host-contracts/delegation";
import { machineCapabilities } from "../../automations/public/hostMachines";
import { retryOnLocalHostAvailable } from "../../connections/public/localHostRetry";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/public/protocol";
import { remoteRequest } from "../../connections/public/connections";
import {
  hasAuthoritativeProviderAccounts,
  PROVIDER_ACCOUNT_PROVIDERS,
  providerAccountExists,
  supportsProviderAccounts,
  type ProviderAccountProvider,
} from "../../providers/public/providerAccounts";
import {
  pruneAccountSessionDefaults,
  pruneGlobalSessionDefaults,
} from "../../sessions/public/providerSessionDefaults";
import { pruneProjectProviderAccounts } from "../../sessions/public/projectProviders";
import { pruneModelRoutingAccounts } from "./delegationProfile";
import { refreshRendererDelegation } from "./delegationProfileStorage";

type RemovedPredicate = (harness: DelegateModelRef["harness"], accountId: string) => boolean;

function isRemovedAuthoritativeAccount(
  harness: DelegateModelRef["harness"],
  accountId: string,
): boolean {
  return (
    supportsProviderAccounts(harness) &&
    hasAuthoritativeProviderAccounts(harness) &&
    !providerAccountExists(harness, accountId)
  );
}

function pruneLocalAccountStores(isRemoved: RemovedPredicate): void {
  pruneAccountSessionDefaults(isRemoved);
  pruneGlobalSessionDefaults(isRemoved);
  pruneProjectProviderAccounts(isRemoved);
}

async function savePrunedHostRouting(
  machineId: string,
  state: ModelRoutingState,
  isRemoved: RemovedPredicate,
): Promise<ModelRoutingState> {
  let current = state;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const pruned = pruneModelRoutingAccounts(current, isRemoved);
    if (!pruned.changed) return current;
    try {
      const saved = ModelRoutingGetResultSchema.parse(
        await remoteRequest(
          machineId,
          "modelRouting.save",
          { expectedVersion: pruned.expectedVersion, draft: pruned.draft },
          false,
          true,
        ),
      ).state;
      return saved;
    } catch {
      if (attempt > 0) return current;
      current = ModelRoutingGetResultSchema.parse(
        await remoteRequest(machineId, "modelRouting.get", {}),
      ).state;
    }
  }
  return current;
}

/**
 * Removes every reference to a deleted provider account across local defaults, project pins,
 * and this computer's Host model routing (which also propagates to open conversations).
 */
export async function cleanupRemovedProviderAccount(
  provider: ProviderAccountProvider,
  accountId: string,
): Promise<void> {
  const isRemoved: RemovedPredicate = (harness, id) => harness === provider && id === accountId;
  pruneLocalAccountStores(isRemoved);
  try {
    const machines = await invoke<RemoteMachine[]>("remote_machines");
    const machine = machines?.find(isLocalSyncMachine);
    if (!machine || !(await machineCapabilities(machine)).includes(HOST_MODEL_ROUTING)) return;
    const state = ModelRoutingGetResultSchema.parse(
      await remoteRequest(machine.id, "modelRouting.get", {}),
    ).state;
    const saved = await savePrunedHostRouting(machine.id, state, isRemoved);
    refreshRendererDelegation(saved.delegation);
    lastState = JSON.stringify([machine.id, saved]);
  } catch {
    // Local stores are already cleaned; startup reconciliation retries the Host on reconnect.
  }
}

/** Refresh the composer copy from authoritative Host layers. */
export async function syncDelegationProfile(state: ModelRoutingState): Promise<ModelRoutingState> {
  refreshRendererDelegation(state.delegation);
  return state;
}

let started = false;
let lastState = "";
let running = false;
// shortcut: polls because the Host has no model-routing change event; Settings saves refresh
// the local copy at once. Upgrade to a Host change event when one exists.
const SYNC_INTERVAL_MS = 60_000;
/** Started by renderer entry points; refresh also runs while Settings is closed. */
export function startDelegationProfileSync(): void {
  if (started) return;
  started = true;
  let timer: number | undefined;
  // The renderer starts before a cold-booting local Host answers: retry on the short bounded
  // backoff and when a machine reports recovery, instead of waiting out the steady poll.
  const retry = retryOnLocalHostAvailable(() => {
    void tick();
  });
  const tick = async () => {
    if (running) return;
    running = true;
    window.clearTimeout(timer);
    let answered = false;
    try {
      const hasAuthoritative = PROVIDER_ACCOUNT_PROVIDERS.some(hasAuthoritativeProviderAccounts);
      if (hasAuthoritative) pruneLocalAccountStores(isRemovedAuthoritativeAccount);
      const machines = await invoke<RemoteMachine[]>("remote_machines");
      const machine = machines?.find(isLocalSyncMachine);
      if (!machine || !(await machineCapabilities(machine)).includes(HOST_MODEL_ROUTING)) return;
      let state = ModelRoutingGetResultSchema.parse(
        await remoteRequest(machine.id, "modelRouting.get", {}),
      ).state;
      answered = true;
      if (hasAuthoritative) {
        state = await savePrunedHostRouting(machine.id, state, isRemovedAuthoritativeAccount);
      }
      const identity = JSON.stringify([machine.id, state]);
      if (identity === lastState) return;
      refreshRendererDelegation(state.delegation);
      lastState = identity;
    } catch {
      // Keep renderer defaults and retry after transient Host/storage failures.
    } finally {
      running = false;
      if (answered) retry.reset();
      else retry.later();
      timer = window.setTimeout(() => {
        void tick();
      }, SYNC_INTERVAL_MS);
    }
  };
  subscribeAppForeground(() => {
    void tick();
  });
  void tick();
}
