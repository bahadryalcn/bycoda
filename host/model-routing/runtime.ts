import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  AssistantQuotaReader,
  QUOTA_WARM_TIMEOUT_MS,
} from "../assistant/models/assistant-quota-reader";
import { readDisabledModels } from "../providers/disabled-models";
import { readDisabledProviders } from "../providers/disabled-providers";
import { createProviderAccountStatusCache } from "../providers/provider-account-status";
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
  catalog(): Promise<ModelRoutingCatalog>;
  readLimits(target: QuotaTarget): Promise<UsageLimitsReport>;
  command(provider: "claude" | "codex"): Promise<string>;
}): ModelRoutingService {
  const quota = new AssistantQuotaReader({ readLimits: ports.readLimits });
  const catalog = () => ports.catalog().catch(() => undefined);
  const probeAuth = (provider: "claude" | "codex", id: string) =>
    ports
      .command(provider)
      .then((command) => providerAuthStatus(provider, command, id))
      .catch(() => "unknown" as const);
  // Run start waits at most this long for a first sign-in probe; a slow one reads as unknown.
  const accountStatuses = createProviderAccountStatusCache({
    probe: probeAuth,
    firstReadWaitMs: RUN_START_PROBE_WAIT_MS,
  });
  // Stale-while-revalidate for run start: the last catalog answers at once while one refresh
  // runs behind it. Only the very first read (nothing known yet) waits, with a deadline.
  const lastKnown: { value?: ModelRoutingCatalog; at?: number } = {};
  let refreshing: Promise<void> | undefined;
  const refreshCatalog = () =>
    (refreshing ??= catalog()
      .then((value) => {
        // A failed read (undefined) never replaces a known catalog.
        if (value) Object.assign(lastKnown, { value, at: monotonicNow() });
      })
      .finally(() => {
        refreshing = undefined;
      }));
  const runStartCatalog = async () => {
    if (lastKnown.at !== undefined && elapsedSince(lastKnown.at) < CATALOG_FRESH_MS)
      return lastKnown.value;
    const pending = refreshCatalog();
    // The refresh maps failures to undefined, so the discarded promise cannot reject.
    if (lastKnown.value) return lastKnown.value;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RUN_START_CATALOG_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    return lastKnown.value;
  };
  const service = createModelRoutingService({
    store: ports.store,
    accounts: () => hostProviderAccounts(),
    catalog,
    async signals(state, options) {
      const [models, disabled, accounts, providersOff] = await Promise.all([
        options?.awaitQuota ? catalog() : runStartCatalog(),
        readDisabledModels(ports.store),
        hostProviderAccounts(),
        // An unreadable list must not stop routing; every provider then stays usable.
        readDisabledProviders(ports.store).catch(() => undefined),
        // Settings status only: run-start resolution stays non-blocking.
        options?.awaitQuota
          ? (async () => {
              // One shared budget across the accounts actually named by the routing list.
              const started = monotonicNow();
              const targets = new Map(
                state.entries.map((entry) => [
                  `${entry.harness}:${entry.providerAccountId ?? "default"}`,
                  entry,
                ]),
              );
              for (const { harness, providerAccountId } of targets.values()) {
                const left = QUOTA_WARM_TIMEOUT_MS - elapsedSince(started);
                if (left <= 0) break;
                await quota.warm(harness, left, providerAccountId);
              }
            })()
          : undefined,
      ]);
      const auth = new Map<string, boolean>();
      const accountKeys = [
        ...new Set(
          state.entries
            .filter((entry) => entry.harness === "claude" || entry.harness === "codex")
            .map((entry) => `${entry.harness}\n${entry.providerAccountId ?? "default"}`),
        ),
      ];
      const known: { provider: "claude" | "codex"; id: string; key: string }[] = [];
      for (const key of accountKeys) {
        const [provider, id] = key.split("\n") as ["claude" | "codex", string];
        if (id !== "default" && !accounts[provider]?.some((account) => account.id === id))
          auth.set(key, false);
        else known.push({ provider, id, key });
      }
      if (options?.awaitQuota) {
        // The settings status read shows the live state, so it probes every account afresh.
        await Promise.all(
          known.map(async ({ provider, id, key }) => {
            // Operational/unsupported probes are unknown, not proof of sign-out.
            auth.set(key, (await probeAuth(provider, id)) !== "signedOut");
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
      // Match the disabled-model preference's dotted/CLI Claude equivalence, without
      // the picker decoration's intentional fallback when every model is disabled.
      const preferenceKey = (id: string) =>
        id.startsWith("claude:")
          ? id.replace(/^claude:claude-/, "claude:").replace(/\./g, "-")
          : id;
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
          providerAccountKind(accounts, entry.harness, entry.providerAccountId),
        providerOff: (harness) => offProviders.has(harness),
      };
    },
  });
  services.set(ports.store, service);
  return service;
}
