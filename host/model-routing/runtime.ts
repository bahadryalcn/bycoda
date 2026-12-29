import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import type { ModelRoutingDraft } from "../../src/shared/model/host-contracts/model-routing";
import {
  AssistantQuotaReader,
  QUOTA_WARM_TIMEOUT_MS,
} from "../assistant/models/assistant-quota-reader";
import { readDisabledModels } from "../providers/disabled-models";
import { readDisabledProviders } from "../providers/disabled-providers";
import { createProviderAccountStatusCache } from "../providers/provider-account-status";
import {
  applyProviderAccountStyles,
  readProviderAccountStyles,
} from "../providers/provider-account-styles";
import {
  hostProviderAccounts,
  type HostProviderAccountCatalog,
} from "../providers/provider-accounts";
import { providerAuthStatus } from "../providers/provider-auth";
import type { QuotaTarget, UsageLimitsReport } from "../usage/limits-report";
import { providerAccountKind } from "./account-kind";
import { createModelRoutingService, type ModelRoutingService } from "./service";
import type { ModelRoutingStore } from "./storage";
import type { ModelRoutingCatalog } from "./validation";

const RUN_START_PROBE_WAIT_MS = 1_000;
const RUN_START_CATALOG_WAIT_MS = 2_000;
/** A little less, so that a list is there for the fast providers when a slow one is not. */
const RUN_START_PROVIDER_WAIT_MS = 1_500;
const STATUS_AUTH_WAIT_MS = 2_000;
const CATALOG_FRESH_MS = 30_000;

const services = new WeakMap<ModelRoutingStore, ModelRoutingService>();
/**
 * Same store-owned service for owner RPC and in-process run-start callers. A store whose Host
 * composition registered no service (embedded Hosts, standalone fixtures) gets a store-only
 * one: an empty document resolves `notConfigured`, so items keep their own model.
 */
export function hostModelRoutingService(store: ModelRoutingStore): ModelRoutingService {
  let service = services.get(store);
  if (!service) {
    // shortcut: no catalog, auth or quota probes; saves accept only account-free entries.
    // Upgrade by registering createHostModelRoutingService in that composition.
    service = createModelRoutingService({
      store,
      accounts: async () => ({}),
      catalog: async () => undefined,
      signals: async () => ({
        available: () => true,
        signedIn: () => true,
        quota: () => ({ unknown: true }),
        accountKind: () => undefined,
      }),
    });
    services.set(store, service);
  }
  return service;
}

/** Composition ports use the same Host catalog, CLI paths and quota APIs as existing callers. */
export function createHostModelRoutingService(ports: {
  store: ModelRoutingStore;
  /**
   * Every known model list, after waiting for every provider or only for those in `waitFor`.
   * `pending` names those that did not answer within `waitMs`.
   */
  catalog(
    waitFor?: readonly string[],
    waitMs?: number,
  ): Promise<ModelRoutingCatalog & { pending?: readonly string[] }>;
  readLimits(target: QuotaTarget): Promise<UsageLimitsReport>;
  command(provider: "claude" | "codex"): Promise<string>;
}): ModelRoutingService {
  const quota = new AssistantQuotaReader({ readLimits: ports.readLimits });
  const authProbes = new Map<string, ReturnType<typeof providerAuthStatus>>();
  const probeAuth = (provider: "claude" | "codex", id: string) => {
    const key = `${provider}\n${id}`;
    const pending = authProbes.get(key);
    if (pending) return pending;
    const probe = ports
      .command(provider)
      .then((command) => providerAuthStatus(provider, command, id))
      .catch(() => "unknown" as const)
      .finally(() => authProbes.delete(key));
    authProbes.set(key, probe);
    return probe;
  };
  // Run start waits at most this long for a first sign-in probe; a slow one reads as unknown.
  const accountStatuses = createProviderAccountStatusCache({
    probe: probeAuth,
    firstReadWaitMs: RUN_START_PROBE_WAIT_MS,
  });
  // Stale-while-revalidate for run start: the last catalog answers at once while one refresh
  // runs behind it. Only the very first read (nothing known yet) waits, with a deadline.
  // A read waits only for the providers in the list: another one can be slow or broken.
  const lastKnown: { value?: Awaited<ReturnType<typeof ports.catalog>>; at?: number } = {};
  /** Providers without a list that a read has waited for: no other run start waits again. */
  const awaited = new Set<string>();
  const refreshing = new Map<string, Promise<void>>();
  const refreshCatalog = (providers: readonly string[]) => {
    const key = providers.join("\n");
    const running = refreshing.get(key);
    if (running) return running;
    const refresh = ports
      .catalog(providers, RUN_START_PROVIDER_WAIT_MS)
      .catch(() => undefined)
      .then((value) => {
        // A failed read (undefined) never replaces a known catalog.
        if (!value) return;
        const models = { ...value.models };
        // Preserve populated lists when a provider is omitted or still being read again.
        for (const [provider, list] of Object.entries(lastKnown.value?.models ?? {}))
          if (list?.length && !(provider in models)) models[provider] = list;
        for (const provider of value.pending ?? [])
          if (!models[provider]?.length && lastKnown.value?.models[provider]?.length)
            models[provider] = lastKnown.value.models[provider];
        Object.assign(lastKnown, { value: { ...value, models }, at: monotonicNow() });
        for (const provider of providers) awaited.add(provider);
      })
      .finally(() => {
        refreshing.delete(key);
      });
    refreshing.set(key, refresh);
    return refresh;
  };
  const readCatalog = async (entries: ModelRoutingDraft["entries"], fresh: boolean) => {
    const providers = [...new Set(entries.map((entry) => entry.harness))].sort();
    const missing = providers.filter((provider) => !lastKnown.value?.models[provider]?.length);
    const usable =
      !fresh && !!lastKnown.value && missing.every((provider) => awaited.has(provider));
    if (
      usable &&
      !missing.length &&
      lastKnown.at !== undefined &&
      elapsedSince(lastKnown.at) < CATALOG_FRESH_MS
    )
      return lastKnown.value;
    const pending = refreshCatalog(providers);
    if (usable) return lastKnown.value;
    await withTimeout(pending, RUN_START_CATALOG_WAIT_MS, "Model routing catalog").catch(
      () => undefined,
    );
    return lastKnown.value;
  };
  const readAuth = async (
    entries: ModelRoutingDraft["entries"],
    accounts: HostProviderAccountCatalog,
    fresh: boolean,
  ) => {
    const auth = new Map<string, boolean>();
    const accountKeys = new Set(
      entries
        .filter((entry) => entry.harness === "claude" || entry.harness === "codex")
        .map((entry) => `${entry.harness}\n${entry.providerAccountId ?? "default"}`),
    );
    const known: { provider: "claude" | "codex"; id: string; key: string }[] = [];
    for (const key of accountKeys) {
      const [provider, id] = key.split("\n") as ["claude" | "codex", string];
      if (id !== "default" && !accounts[provider]?.some((account) => account.id === id))
        auth.set(key, false);
      else known.push({ provider, id, key });
    }
    if (fresh) {
      await Promise.all(
        known.map(async ({ provider, id, key }) => {
          const status = await withTimeout(
            probeAuth(provider, id),
            STATUS_AUTH_WAIT_MS,
            "Model routing sign-in",
          ).catch(() => "unknown" as const);
          // A slow or unsupported probe is unknown, not proof of sign-out.
          auth.set(key, status !== "signedOut");
        }),
      );
    } else {
      // Run start reuses the last known sign-in state instead of spawning a CLI per account.
      const statuses = await accountStatuses.read({
        claude: known.filter((a) => a.provider === "claude").map((a) => ({ id: a.id })),
        codex: known.filter((a) => a.provider === "codex").map((a) => ({ id: a.id })),
      } as HostProviderAccountCatalog);
      for (const { key } of known) auth.set(key, statuses.get(key) !== "signed-out");
    }
    return auth;
  };
  const service = createModelRoutingService({
    store: ports.store,
    accounts: () => hostProviderAccounts(),
    // Run-start effort and availability share one bounded fetch. Saves validate live data.
    catalog: (options) =>
      options ? readCatalog(options.runStart, false) : ports.catalog().catch(() => undefined),
    async signals(state, options) {
      const fresh = options?.awaitQuota === true;
      const accountsRead = hostProviderAccounts();
      const stylesRead = readProviderAccountStyles(ports.store).catch(() => ({}));
      const authRead = accountsRead.then((accounts) => readAuth(state.entries, accounts, fresh));
      const [models, disabled, rawAccounts, styles, providersOff, auth] = await Promise.all([
        readCatalog(state.entries, fresh),
        readDisabledModels(ports.store),
        accountsRead,
        stylesRead,
        // An unreadable list must not stop routing; every provider then stays usable.
        readDisabledProviders(ports.store).catch(() => undefined),
        authRead,
        // Settings status only: run-start resolution stays non-blocking.
        fresh
          ? (async () => {
              // One shared budget across the accounts actually named by the routing list.
              const started = monotonicNow();
              const targets = new Map(
                state.entries.map((entry) => [
                  `${entry.harness}:${entry.providerAccountId ?? "default"}`,
                  entry,
                ]),
              );
              await Promise.all(
                [...targets.values()].map(async ({ harness, providerAccountId }) => {
                  const left = QUOTA_WARM_TIMEOUT_MS - elapsedSince(started);
                  if (left <= 0) return;
                  await quota.warm(harness, left, providerAccountId);
                }),
              );
            })()
          : undefined,
      ]);
      // Match the disabled-model preference's dotted/CLI Claude equivalence, without
      // the picker decoration's intentional fallback when every model is disabled.
      const preferenceKey = (id: string) =>
        id.startsWith("claude:")
          ? id.replace(/^claude:claude-/, "claude:").replace(/\./g, "-")
          : id;
      const accounts = applyProviderAccountStyles(rawAccounts, styles);
      const off = new Set((disabled ?? []).map(preferenceKey));
      const offProviders = new Set(providersOff ?? []);
      return {
        // A provider turned off in the desktop's provider list is skipped like a disabled model.
        available: (entry) =>
          !offProviders.has(entry.harness) &&
          !off.has(preferenceKey(entry.model)) &&
          !!models?.models[entry.harness]?.some((model) => model.id === entry.model),
        signedIn: (entry) =>
          auth.get(`${entry.harness}\n${entry.providerAccountId ?? "default"}`) ?? true,
        quota: (entry) => quota.reading(entry.harness, entry.providerAccountId, entry.model),
        accountKind: (entry) =>
          providerAccountKind(accounts, entry.harness, entry.providerAccountId, styles),
        providerOff: (harness) => offProviders.has(harness),
      };
    },
  });
  services.set(ports.store, service);
  return service;
}
