import type {
  HostModelCatalog,
  RemoteProvider,
} from "../../src/features/connections/model/protocol";
import type { AgentModel } from "../../src/features/sessions/model/models";
import type { CodexCatalogStore } from "./codex-catalog-store";

type Entry = {
  value: HostModelCatalog;
  binaries?: string;
  probed: number;
  running?: Promise<void>;
  /** Shared discoveries this folder waits for, beside `running`. */
  shared: Map<RemoteProvider, Promise<void>>;
  pending: Set<RemoteProvider>;
  providerWaiters: Map<RemoteProvider, Set<() => void>>;
  failures: Partial<Record<RemoteProvider, { attempts: number; retryAt: number }>>;
  accessed: number;
  readers: number;
  weight: number;
  fingerprintRetryAt?: number;
  /** What the last read returned, so a refresh that changes nothing notifies nobody. */
  served?: string;
  /** Fires when a failed or provisional provider is due, so subscribers read and retry it. */
  wake?: ReturnType<typeof setTimeout>;
};
/** A provider's list; `provisional` marks a stand-in (static fallback) to retry like a failure. */
export type DiscoveredModels = AgentModel[] | { models: AgentModel[]; provisional: true };
/** Narrows a catalog read so callers validating one provider/model do not block on every CLI. */
export type ModelCatalogReadOptions = {
  /** Wait only for this provider's discovery instead of every provider. */
  provider?: RemoteProvider;
  /** When `provider` already lists this model id, return immediately without waiting. */
  model?: string;
  /**
   * Wait only for these providers, and only for one that has no list yet; `[]` waits for none.
   * Whatever starts or runs an agent reads this way: another provider can be slow or broken.
   */
  waitFor?: readonly RemoteProvider[];
  /** The longest that `waitFor` waits. Without it, a provider's own discovery limit decides. */
  waitMs?: number;
};
/** A provider whose last discovery failed or returned a stand-in, with its backoff over. */
const due = (entry: Entry, provider: RemoteProvider, now: number) =>
  (entry.value.errors[provider] !== undefined || entry.failures[provider] !== undefined) &&
  (entry.failures[provider]?.retryAt ?? 0) <= now;
const signature = (entry: Entry) =>
  JSON.stringify([entry.value.models, entry.value.errors, [...entry.pending].sort()]);
// Discovery spawns every provider CLI, so an unchanged CLI is re-probed hourly; a binary change,
// an explicit refresh or a failed provider's backoff probes sooner.
const MAX_AGE_MS = 60 * 60_000;
const PREVIEW_WAIT_MS = 150;
// Each discovery starts a provider CLI. A new folder probes them all, and on Windows that many
// starts at once held a turn's own git commands for seconds. A new folder shows known lists
// meanwhile, so the background work can take turns.
const MAX_DISCOVERIES = 3;
// A provider may take minutes to list its models. A read of every provider answers without it then,
// and names it in `pending`.
const FULL_WAIT_MS = 20_000;
const RETRY_MS = 30_000;
const MAX_ENTRIES = 32;
const MAX_BYTES = 8 * 1024 * 1024;
const IDLE_MS = 30 * 60_000;
/** The backoff doubles this often: up to 8 minutes, and up to an hour for a shared discovery. */
const RETRY_DOUBLINGS = 4;
const SHARED_RETRY_DOUBLINGS = 7;
const retryAfter = (attempts: number, doublings: number) =>
  Date.now() + Math.min(MAX_AGE_MS, RETRY_MS * 2 ** Math.min(attempts - 1, doublings));

/**
 * The one discovery of a provider whose list is the same in every folder. A folder's own refresh
 * ends without it, so it never holds back a retry of the others.
 */
type SharedDiscovery = {
  binaries: string;
  running?: Promise<DiscoveredModels>;
  models?: AgentModel[];
  at: number;
  error?: unknown;
  attempts: number;
  retryAt: number;
};

/** Waits for `work`, at most `ms`. */
async function atMost(work: Promise<unknown> | undefined, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Share discovery across callers and publish each provider independently. */
export class ModelCatalogCache {
  private entries = new Map<string, Entry>();
  private codexIdentity?: string | null;
  private discoveries = 0;
  private readonly waitingDiscoveries: { awaited: () => boolean; start: () => void }[] = [];
  private readonly shared = new Map<RemoteProvider, SharedDiscovery>();

  constructor(
    private readonly providers: RemoteProvider[],
    private readonly fingerprint: () => Promise<string>,
    private readonly discover: (provider: RemoteProvider, cwd: string) => Promise<DiscoveredModels>,
    /** Called when a catalog differs from what its last read returned; never alters read(). */
    public onChange?: () => void,
    private readonly codex?: {
      store: CodexCatalogStore;
      identity(): Promise<string | null>;
    },
    /** Providers that list the same models in every folder, so one discovery serves them all. */
    private readonly folderIndependent: ReadonlySet<RemoteProvider> = new Set(),
  ) {}

  // A subscriber reloads by reading, and every read revalidates in the background, so an
  // unconditional notification would reload forever. Only a real difference notifies.
  private notify(entry?: Entry) {
    if (entry && signature(entry) === entry.served) return;
    try {
      this.onChange?.();
    } catch (error) {
      console.warn("Model catalog change listener failed", error);
    }
  }

  clear() {
    for (const entry of this.entries.values()) clearTimeout(entry.wake);
    this.entries.clear();
    // A list that depends on no folder does not depend on the changed settings either. It takes
    // long to read, so only a failure is forgotten, and a running discovery is joined.
    for (const [provider, { running, models }] of this.shared)
      if (!running && !models) this.shared.delete(provider);
    this.notify();
  }

  // Revalidation runs only inside read(), and a stream subscriber reads only when notified.
  // Without this wake a failed or stand-in list would stay until something else read.
  private scheduleWake(entry: Entry) {
    clearTimeout(entry.wake);
    const times = [
      ...this.providers.flatMap((provider) =>
        entry.shared.has(provider) ? [] : (entry.failures[provider]?.retryAt ?? []),
      ),
      ...(entry.fingerprintRetryAt ? [entry.fingerprintRetryAt] : []),
    ];
    if (!times.length) return;
    entry.wake = setTimeout(() => this.notify(), Math.max(1_000, Math.min(...times) - Date.now()));
    entry.wake.unref?.();
  }

  /** Runs one discovery within the Host-wide limit, or at once when a caller waits for it. */
  private async limited<T>(awaited: () => boolean, work: () => Promise<T>): Promise<T> {
    if (this.discoveries < MAX_DISCOVERIES || awaited()) this.discoveries++;
    else await new Promise<void>((start) => this.waitingDiscoveries.push({ awaited, start }));
    try {
      return await work();
    } finally {
      this.discoveries--;
      this.startWaiting();
    }
  }

  /** Starts what fits the limit. An awaited discovery never waits for a slow one of another provider. */
  private startWaiting() {
    const awaited = this.waitingDiscoveries.filter((waiting) => waiting.awaited());
    const others = this.waitingDiscoveries.filter((waiting) => !awaited.includes(waiting));
    for (const waiting of [...awaited, ...others]) {
      if (!awaited.includes(waiting) && this.discoveries >= MAX_DISCOVERIES) return;
      this.waitingDiscoveries.splice(this.waitingDiscoveries.indexOf(waiting), 1);
      this.discoveries++;
      waiting.start();
    }
  }

  /** Joins the running discovery, or answers from the last one until its age or backoff is over. */
  private discoverShared(
    provider: RemoteProvider,
    cwd: string,
    binaries: string,
    force: boolean,
  ): Promise<DiscoveredModels> {
    const last = this.shared.get(provider);
    if (last?.running) return last.running;
    const known = last?.binaries === binaries && !force ? last : undefined;
    if (known?.models && Date.now() - known.at < MAX_AGE_MS) return Promise.resolve(known.models);
    if (known && known.retryAt > Date.now()) return Promise.reject(known.error);
    const next: SharedDiscovery = {
      binaries,
      at: 0,
      attempts: known?.attempts ?? 0,
      retryAt: 0,
    };
    this.shared.set(provider, next);
    next.running = this.limited(
      () => [...this.entries.values()].some((entry) => entry.providerWaiters.has(provider)),
      () => this.discover(provider, cwd),
    )
      .then(
        (discovered) => {
          next.attempts = 0;
          next.at = Date.now();
          if (Array.isArray(discovered)) next.models = discovered;
          return discovered;
        },
        (error: unknown) => {
          next.error = error;
          next.retryAt = retryAfter(++next.attempts, SHARED_RETRY_DOUBLINGS);
          throw error;
        },
      )
      .finally(() => {
        next.running = undefined;
      });
    return next.running;
  }

  private resolveProviderWaiters(entry: Entry, provider?: RemoteProvider) {
    if (provider) {
      const waiters = entry.providerWaiters.get(provider);
      if (!waiters) return;
      entry.providerWaiters.delete(provider);
      for (const resolve of waiters) resolve();
      return;
    }
    for (const waiters of entry.providerWaiters.values()) {
      for (const resolve of waiters) resolve();
    }
    entry.providerWaiters.clear();
  }

  private waitForProvider(entry: Entry, provider: RemoteProvider): Promise<void> {
    if (!entry.pending.has(provider)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let waiters = entry.providerWaiters.get(provider);
      if (!waiters) {
        waiters = new Set();
        entry.providerWaiters.set(provider, waiters);
      }
      waiters.add(resolve);
      this.startWaiting();
    });
  }

  async read(
    cwd: string,
    progressive = false,
    force = false,
    options?: ModelCatalogReadOptions,
  ): Promise<HostModelCatalog> {
    const identity = await this.codex?.identity();
    if (identity !== this.codexIdentity) {
      this.codexIdentity = identity;
      this.entries.clear();
    }
    this.prune();
    let entry = this.entries.get(cwd);
    if (!entry) {
      const saved = identity ? await this.codex?.store.read(cwd, identity) : undefined;
      entry = this.entries.get(cwd);
      if (identity !== this.codexIdentity) return { models: { codex: [] }, errors: {} };
      // Provider lists rarely differ between folders, so a new folder shows the most recently
      // read folder's lists (all pending) until its own discovery lands. Codex has its own store.
      const { codex: _codex, ...recent } = [...this.entries.values()].at(-1)?.value.models ?? {};
      entry ??= {
        value: {
          models: { ...recent, ...(this.codex ? { codex: saved ?? [] } : {}) },
          errors: {},
        },
        probed: 0,
        pending: new Set(this.providers),
        providerWaiters: new Map(),
        failures: {},
        accessed: Date.now(),
        readers: 0,
        weight: 0,
        shared: new Map(),
      };
      this.entries.set(cwd, entry);
    }
    entry.accessed = Date.now();
    // Map order breaks equal-clock LRU ties without a global timestamp counter.
    this.entries.delete(cwd);
    this.entries.set(cwd, entry);
    entry.readers++;
    try {
      if (!entry.running) {
        // Checking binaries also runs in the background, within the preview budget. A fresh
        // entry revalidates silently: only providers due for a retry show as pending.
        const current = entry;
        const now = Date.now();
        current.pending = new Set(
          current.probed === 0 || now - current.probed >= MAX_AGE_MS
            ? this.providers
            : this.providers.filter(
                (provider) => current.shared.has(provider) || due(current, provider, now),
              ),
        );
        current.running = this.refresh(cwd, current, force, identity).finally(() => {
          for (const provider of this.providers)
            if (!current.shared.has(provider)) {
              current.pending.delete(provider);
              this.resolveProviderWaiters(current, provider);
            }
          current.running = undefined;
          current.weight = Buffer.byteLength(JSON.stringify(current.value));
          if (this.entries.get(cwd) === current) this.scheduleWake(current);
          this.prune();
          // A failed fingerprint publishes errors and clears pending without a provider landing.
          this.notify(current);
        });
      }
      const targetProvider = options?.provider;
      const targetModel = options?.model;
      const hasTargetModel =
        !force &&
        !!targetProvider &&
        !!targetModel &&
        !!entry.value.models[targetProvider]?.some((candidate) => candidate.id === targetModel);
      if (options?.waitFor) {
        const current = entry;
        const missing = options.waitFor.filter(
          (provider) => !current.value.models[provider]?.length && current.pending.has(provider),
        );
        const waiting = Promise.all(
          missing.map((provider) => this.waitForProvider(current, provider)),
        );
        if (missing.length)
          await (options.waitMs === undefined ? waiting : atMost(waiting, options.waitMs));
      } else if (targetProvider) {
        if (!hasTargetModel && entry.pending.has(targetProvider)) {
          await this.waitForProvider(entry, targetProvider);
        }
      } else if (progressive && !(this.codex && entry.value.models.codex?.length)) {
        await atMost(this.settled(entry), PREVIEW_WAIT_MS);
      } else if (!progressive) {
        await atMost(this.settled(entry), FULL_WAIT_MS);
      }
      const identityChanged = this.codex && identity !== (await this.codex.identity());
      const models = { ...entry.value.models, ...(identityChanged ? { codex: [] } : {}) };
      entry.served = signature(entry);
      return {
        models,
        errors: { ...entry.value.errors },
        ...(entry.pending.size ? { pending: [...entry.pending] } : {}),
      };
    } finally {
      entry.readers--;
      this.prune();
    }
  }

  private prune() {
    const now = Date.now();
    let bytes = [...this.entries.values()].reduce((total, entry) => total + entry.weight, 0);
    for (const [cwd, entry] of this.entries) {
      if (entry.running || entry.shared.size || entry.readers) continue;
      if (now - entry.accessed < IDLE_MS && this.entries.size <= MAX_ENTRIES && bytes <= MAX_BYTES)
        continue;
      clearTimeout(entry.wake);
      this.entries.delete(cwd);
      bytes -= entry.weight;
    }
  }

  /** Resolves when no discovery for this folder runs. */
  private async settled(entry: Entry): Promise<void> {
    await entry.running;
    await Promise.all(entry.shared.values());
  }

  private async refresh(cwd: string, entry: Entry, force: boolean, identity?: string | null) {
    try {
      if (!force && (entry.fingerprintRetryAt ?? 0) > Date.now()) return;
      const binaries = await this.fingerprint();
      delete entry.fingerprintRetryAt;
      const fresh = !force && entry.binaries === binaries && Date.now() - entry.probed < MAX_AGE_MS;
      // Healthy providers keep their cached result when another provider fails.
      const providers = fresh
        ? this.providers.filter(
            (provider) => entry.shared.has(provider) || due(entry, provider, Date.now()),
          )
        : this.providers;
      entry.pending = new Set(providers);
      for (const provider of this.providers) {
        if (!entry.pending.has(provider)) this.resolveProviderWaiters(entry, provider);
      }
      if (!fresh) {
        entry.failures = {};
        entry.binaries = binaries;
        entry.probed = Date.now();
      }
      const backoff = (provider: RemoteProvider) => {
        const attempts = (entry.failures[provider]?.attempts ?? 0) + 1;
        entry.failures[provider] = {
          attempts,
          retryAt: Math.max(
            retryAfter(attempts, RETRY_DOUBLINGS),
            this.shared.get(provider)?.retryAt ?? 0,
          ),
        };
      };
      const land = async (provider: RemoteProvider, discovery: Promise<DiscoveredModels>) => {
        try {
          const discovered = await discovery;
          const models = Array.isArray(discovered) ? discovered : discovered.models;
          if (provider === "codex" && this.codex) {
            if (identity !== (await this.codex.identity()) || this.entries.get(cwd) !== entry) {
              entry.value.models.codex = [];
              return;
            }
            entry.value.models.codex = models;
            if (identity) {
              await this.codex.store.write(cwd, identity, models).catch(() => {
                // The in-memory catalog still serves the successful result.
              });
            }
          } else entry.value.models[provider] = models;
          delete entry.value.errors[provider];
          if (Array.isArray(discovered)) delete entry.failures[provider];
          else backoff(provider);
        } catch (error) {
          entry.value.errors[provider] = error instanceof Error ? error.message : String(error);
          backoff(provider);
        } finally {
          entry.shared.delete(provider);
          entry.pending.delete(provider);
          this.resolveProviderWaiters(entry, provider);
          this.notify(entry);
        }
      };
      await Promise.all(
        providers.map((provider) => {
          if (!this.folderIndependent.has(provider))
            return land(
              provider,
              this.limited(
                () => entry.providerWaiters.has(provider),
                () => this.discover(provider, cwd),
              ),
            );
          if (entry.shared.has(provider)) return undefined;
          const shared = land(provider, this.discoverShared(provider, cwd, binaries, force)).then(
            () => {
              if (this.entries.get(cwd) === entry && !entry.running) this.scheduleWake(entry);
            },
          );
          entry.shared.set(provider, shared);
          return undefined;
        }),
      );
    } catch (error) {
      entry.fingerprintRetryAt = Date.now() + RETRY_MS;
      for (const provider of this.providers)
        entry.value.errors[provider] = error instanceof Error ? error.message : String(error);
    }
  }
}
