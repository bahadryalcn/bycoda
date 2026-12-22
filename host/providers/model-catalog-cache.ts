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
const RETRY_MS = 30_000;
const MAX_ENTRIES = 32;
const MAX_BYTES = 8 * 1024 * 1024;
const IDLE_MS = 30 * 60_000;

/** Share discovery across callers and publish each provider independently. */
export class ModelCatalogCache {
  private entries = new Map<string, Entry>();
  private codexIdentity?: string | null;
  private discoveries = 0;
  private readonly waitingDiscoveries: { awaited: () => boolean; start: () => void }[] = [];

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
    this.notify();
  }

  // Revalidation runs only inside read(), and a stream subscriber reads only when notified.
  // Without this wake a failed or stand-in list would stay until something else read.
  private scheduleWake(entry: Entry) {
    clearTimeout(entry.wake);
    const times = [
      ...Object.values(entry.failures).map((failure) => failure.retryAt),
      ...(entry.fingerprintRetryAt ? [entry.fingerprintRetryAt] : []),
    ];
    if (!times.length) return;
    entry.wake = setTimeout(() => this.notify(), Math.max(1_000, Math.min(...times) - Date.now()));
    entry.wake.unref?.();
  }

  /** Runs one discovery within the Host-wide limit; one a caller waits for goes first. */
  private async limited<T>(awaited: () => boolean, work: () => Promise<T>): Promise<T> {
    if (this.discoveries < MAX_DISCOVERIES) this.discoveries++;
    else await new Promise<void>((start) => this.waitingDiscoveries.push({ awaited, start }));
    try {
      return await work();
    } finally {
      // A finished discovery hands its place on, so the count changes only when nobody waits.
      const index = this.waitingDiscoveries.findIndex((waiting) => waiting.awaited());
      const [next] = this.waitingDiscoveries.splice(Math.max(index, 0), 1);
      if (next) next.start();
      else this.discoveries--;
    }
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
    if (!entry.running || !entry.pending.has(provider)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let waiters = entry.providerWaiters.get(provider);
      if (!waiters) {
        waiters = new Set();
        entry.providerWaiters.set(provider, waiters);
      }
      waiters.add(resolve);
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
            : this.providers.filter((provider) => due(current, provider, now)),
        );
        current.running = this.refresh(cwd, current, force, identity).finally(() => {
          current.pending.clear();
          this.resolveProviderWaiters(current);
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
      if (targetProvider) {
        if (!hasTargetModel && entry.pending.has(targetProvider)) {
          await this.waitForProvider(entry, targetProvider);
        }
      } else if (progressive && !(this.codex && entry.value.models.codex?.length)) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            entry.running,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, PREVIEW_WAIT_MS);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      } else if (!progressive) {
        await entry.running;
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
      if (entry.running || entry.readers) continue;
      if (now - entry.accessed < IDLE_MS && this.entries.size <= MAX_ENTRIES && bytes <= MAX_BYTES)
        continue;
      clearTimeout(entry.wake);
      this.entries.delete(cwd);
      bytes -= entry.weight;
    }
  }

  private async refresh(cwd: string, entry: Entry, force: boolean, identity?: string | null) {
    try {
      if (!force && (entry.fingerprintRetryAt ?? 0) > Date.now()) return;
      const binaries = await this.fingerprint();
      delete entry.fingerprintRetryAt;
      const fresh = !force && entry.binaries === binaries && Date.now() - entry.probed < MAX_AGE_MS;
      // Healthy providers keep their cached result when another provider fails.
      const providers = fresh
        ? this.providers.filter((provider) => due(entry, provider, Date.now()))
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
          retryAt: Date.now() + Math.min(MAX_AGE_MS, RETRY_MS * 2 ** Math.min(attempts - 1, 4)),
        };
      };
      await Promise.all(
        providers.map(async (provider) => {
          try {
            const discovered = await this.limited(
              () => entry.providerWaiters.has(provider),
              () => this.discover(provider, cwd),
            );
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
            entry.pending.delete(provider);
            this.resolveProviderWaiters(entry, provider);
            this.notify(entry);
          }
        }),
      );
    } catch (error) {
      entry.fingerprintRetryAt = Date.now() + RETRY_MS;
      for (const provider of this.providers)
        entry.value.errors[provider] = error instanceof Error ? error.message : String(error);
    }
  }
}
