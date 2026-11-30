import type { AgentModel } from "../../../shared/model/agentModel";
import type { HarnessId } from "../../../shared/model/harnessIdentity";

type Catalog = [harness: HarnessId, models: AgentModel[], live: boolean];
const pending = new Map<HarnessId, Catalog>();
let consumeCatalog: ((...catalog: Catalog) => void) | undefined;

const observers = new Set<(...catalog: Catalog) => void>();

/**
 * Sees every published probe. The Host uses it to hand a probe's result to the window that asked
 * for it: the window and the Host do not share this store.
 */
export function observeProbedCatalogs(observer: (...catalog: Catalog) => void): () => void {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
}

export function publishProbedCatalog(...catalog: Catalog): void {
  for (const observer of observers) observer(...catalog);
  if (consumeCatalog) consumeCatalog(...catalog);
  else pending.set(catalog[0], catalog);
}

/** Attach the session catalog and replay probes completed before it loaded. */
export function attachProbedCatalogConsumer(consume: (...catalog: Catalog) => void): void {
  consumeCatalog = consume;
  for (const catalog of pending.values()) consume(...catalog);
  pending.clear();
}
