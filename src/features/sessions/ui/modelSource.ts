import { createContext, useContext } from "react";
import type { ProviderRateLimits } from "../../../shared/model/provider-quota";
import {
  findModel,
  hasLiveCatalog,
  modelsFor,
  resolveModel,
  type AgentModel,
} from "../model/models";
import type { HarnessId } from "../model/session";
import type { ModelAccountCatalog } from "../model/accountModelChoices";
import {
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";

/** Where the model picker gets its models and provider availability. The
 * default is this computer's catalog; a remote session supplies its host's. */
export type ModelSource = {
  /** Explicit Host catalogs never fall back to this device's credential profiles. */
  accounts?: ModelAccountCatalog;
  /**
   * False while a remote source has not received the Host's account list for a provider; a
   * saved account is then kept as-is instead of judged missing. Absent means known.
   */
  accountsKnown?(harness: HarnessId): boolean;
  /**
   * The account a saved helper without one means on the computer that runs it. Only Host sources
   * set it: a Host also lists profiles the owner does not keep.
   */
  implicitAccount?(harness: HarnessId): string | undefined;
  /** Present only for non-local sources; local sources use global stores. */
  id?: string;
  /** True when the Host source represents this computer's local sync Host. */
  local?: boolean;
  /** Human-readable name of a non-local source (for example, the remote host's label). */
  label?: string;
  modelsFor(harness: HarnessId): AgentModel[];
  resolve(harness: HarnessId, id?: string): AgentModel;
  find(id: string): AgentModel | undefined;
  available(harness: HarnessId): boolean;
  probed(): boolean;
  /**
   * Reads the provider's own list when it is not known yet, and says whether it is known now.
   * Absent means that this source never shows a bundled stand-in list.
   */
  verify?(harness: HarnessId): Promise<boolean>;
  /** Refresh availability and catalogs, when the source supports it. */
  refresh(harnesses: HarnessId[]): void;
  /** Remote Host quota store when this source runs on another computer. */
  usage?: {
    subscribe: (listener: () => void) => () => void;
    snapshot: () => Record<string, ProviderRateLimits>;
    load: (force?: boolean) => Promise<void>;
  };
};

export const LOCAL_MODEL_SOURCE: ModelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: isHarnessAvailable,
  probed: hasProbedHarnessAvailability,
  verify: async (harness) => {
    await refreshHarnessCatalogs([harness]);
    return hasLiveCatalog(harness);
  },
  refresh: (harnesses) => {
    void probeHarnessAvailability();
    // Codex service tiers can change with account access while the picker is closed.
    if (harnesses.includes("codex")) void refreshHarnessCatalogs(["codex"], { force: true });
    const others = harnesses.filter((harness) => harness !== "codex");
    if (others.length > 0) void refreshHarnessCatalogs(others);
  },
};

export const ModelSourceContext = createContext<ModelSource>(LOCAL_MODEL_SOURCE);

export const useModelSource = () => useContext(ModelSourceContext);
