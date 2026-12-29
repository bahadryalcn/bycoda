import type {
  ModelRoutingDraft,
  ModelRoutingResolution,
} from "../../src/shared/model/host-contracts/model-routing";
import type { HostProviderAccountCatalog } from "../providers/provider-accounts";
import {
  modelRoutingEntryStatus,
  preferredVoicePool,
  selectModelRouting,
  type ModelRoutingResolveInput,
  type ModelRoutingSignals,
} from "./selector";
import { readModelRouting, saveModelRouting, type ModelRoutingStore } from "./storage";
import { validateModelRoutingDraft, type ModelRoutingCatalog } from "./validation";

export interface ModelRoutingPorts {
  store: ModelRoutingStore;
  accounts(): Promise<HostProviderAccountCatalog>;
  /** `runStart` names the entries a run chooses from; no other provider is waited for then. */
  catalog(options?: {
    runStart: ModelRoutingDraft["entries"];
  }): Promise<ModelRoutingCatalog | undefined>;
  /** `awaitQuota` lets the settings status read wait (bounded) for a first quota sample. */
  signals(
    state: ModelRoutingDraft,
    options?: { awaitQuota?: boolean },
  ): Promise<ModelRoutingSignals>;
  now?: () => number;
}
import type { ModelRoutingService } from "../domains/model-routing/ports";
export type { ModelRoutingService } from "../domains/model-routing/ports";
export function createModelRoutingService(ports: ModelRoutingPorts): ModelRoutingService {
  return {
    get: () => readModelRouting(ports.store),
    async save(expectedVersion, raw, authorize) {
      const [accounts, catalog] = await Promise.all([ports.accounts(), ports.catalog()]);
      return saveModelRouting(
        ports.store,
        (persisted) => validateModelRoutingDraft(raw, accounts, catalog, persisted),
        expectedVersion,
        (ports.now ?? Date.now)(),
        authorize,
      );
    },
    async status() {
      const state = await readModelRouting(ports.store);
      const signals = await ports.signals(state, { awaitQuota: true });
      return state.entries.map((entry) =>
        modelRoutingEntryStatus(
          entry,
          signals,
          undefined,
          state.workCaps?.reservePercent?.[entry.harness],
        ),
      );
    },
    async resolve(input) {
      const state = await readModelRouting(ports.store);
      // Fixed choices bypass availability and quota, including signal I/O.
      const choice =
        !input.choice || input.choice.kind === "default" ? state.roles[input.role] : input.choice;
      const prepare = async () => {
        const request =
          input.voicePriorityFor && choice?.kind !== "fixed"
            ? { ...input, voicePriority: await input.voicePriorityFor(state) }
            : input;
        const poolEffort = [choice, preferredVoicePool(state, request)].some(
          (route) =>
            route?.kind === "pool" && state.pools.find((pool) => pool.id === route.poolId)?.effort,
        );
        const catalog = poolEffort
          ? await ports.catalog({ runStart: state.entries }).catch(() => undefined)
          : undefined;
        return { request, catalog };
      };
      const [signals, { request, catalog }] = await Promise.all([
        input.choice?.kind === "fixed"
          ? {
              available: () => true,
              signedIn: () => true,
              quota: () => ({ unknown: true as const }),
              accountKind: () => undefined,
            }
          : ports.signals(state),
        prepare(),
      ]);
      return selectModelRouting(state, request, signals, catalog);
    },
  };
}

/** Run-start API: an item with a stored target and no choice predates routing and stays fixed.
 * Role-only calls omit fixed; an explicit default always follows the role. */
export function resolveModelChoice(
  service: ModelRoutingService,
  input: ModelRoutingResolveInput,
): Promise<ModelRoutingResolution> {
  return service.resolve({
    ...input,
    choice: input.choice ?? (input.fixed ? { kind: "fixed" } : undefined),
  });
}
