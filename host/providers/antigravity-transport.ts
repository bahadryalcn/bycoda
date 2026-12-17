import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { binaryFileSignature, launchChainSignature, providerLaunch } from "../process";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";

export type AntigravityTransport = "acp" | "stream-json";

const HELP_DEADLINE_MS = 10_000;
const HELP_MAX_BYTES = 1024 * 1024;
const AGY_CLI = /^(agy|agy\.exe|agy\.cmd|agy\.bat)$/i;
// `agy --help` lists subcommands as "  acp   Start the Agent Client Protocol ...".
const ACP_SUBCOMMAND = /^\s+acp\s{2,}\S/m;
const TRANSPORT_CACHE_FILE = "antigravity-transport-cache.json";
const TRANSPORT_CACHE_VERSION = 1;
const TRANSPORT_CACHE_TTL_MS = 24 * 60 * 60_000;
const TRANSPORT_CACHE_FUTURE_SKEW_MS = 60_000;
const MAX_DETECTED = 16;
const MAX_PERSISTED = 32;

type HelpRunner = (path: string) => Promise<string>;
type LaunchSpec = { command: string; args: string[] };

type CachedTransportEntry = {
  at: number;
  savedAt: number;
  path: string;
  signature: string;
  transport: AntigravityTransport;
};

type PersistedTransportEntry = {
  path: string;
  signature: string;
  transport: AntigravityTransport;
  savedAt: number;
};

type PersistedTransportCache = {
  version: number;
  entries: Record<string, PersistedTransportEntry>;
};

type CacheBinding = {
  directory: string;
  cachePath: string;
  entries: Map<string, CachedTransportEntry>;
  loadPromise?: Promise<void>;
  persistQueue: Promise<void>;
  persistPending?: Promise<void>;
  invalidatedBeforeLoad: boolean;
  closed: boolean;
  closeController: AbortController;
};

const detected = new Map<string, Promise<boolean>>();
const bindings: CacheBinding[] = [];
let detectedGeneration = 0;

function activeBinding(): CacheBinding | undefined {
  return bindings.at(-1);
}

function parsePersistedTransportCache(text: string): PersistedTransportCache {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid Antigravity transport cache");
  const record = parsed as { version?: unknown; entries?: unknown };
  if (
    record.version !== TRANSPORT_CACHE_VERSION ||
    !record.entries ||
    typeof record.entries !== "object" ||
    Array.isArray(record.entries)
  )
    throw new Error("Unsupported Antigravity transport cache format");
  const entries: Record<string, PersistedTransportEntry> = {};
  for (const [key, value] of Object.entries(record.entries as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    if (
      typeof entry.path === "string" &&
      entry.path.length > 0 &&
      typeof entry.signature === "string" &&
      entry.signature.length > 0 &&
      (entry.transport === "acp" || entry.transport === "stream-json") &&
      typeof entry.savedAt === "number" &&
      Number.isFinite(entry.savedAt) &&
      entry.savedAt > 0
    ) {
      entries[key] = {
        path: entry.path,
        signature: entry.signature,
        transport: entry.transport,
        savedAt: entry.savedAt,
      };
    }
  }
  return { version: TRANSPORT_CACHE_VERSION, entries };
}

function persistCache(binding: CacheBinding): Promise<void> {
  if (binding.closed) return Promise.resolve();
  if (binding.persistPending) return binding.persistPending;
  const write = binding.persistQueue
    .then(async () => {
      if (binding.persistPending === write) binding.persistPending = undefined;
      if (binding.closed) return;
      // Avoid recreating a deleted isolated test directory if an earlier instance was not closed.
      if (!(await stat(binding.directory).catch(() => undefined))?.isDirectory()) return;
      const entries: Record<string, PersistedTransportEntry> = {};
      for (const [key, cached] of binding.entries) {
        entries[key] = {
          path: cached.path,
          signature: cached.signature,
          transport: cached.transport,
          savedAt: cached.savedAt,
        };
      }
      const payload: PersistedTransportCache = {
        version: TRANSPORT_CACHE_VERSION,
        entries,
      };
      await writeFileAtomic(binding.cachePath, `${JSON.stringify(payload, null, 2)}\n`);
    })
    .catch(() => undefined);
  binding.persistPending = write;
  binding.persistQueue = write;
  return write;
}

function loadCache(binding: CacheBinding): Promise<void> {
  if (binding.loadPromise) return binding.loadPromise;
  binding.loadPromise = (async () => {
    try {
      const state = await readStateFile(binding.cachePath, parsePersistedTransportCache, {
        quarantine: false,
      });
      if (state.status !== "ok" || binding.closed) return;
      const nowWall = Date.now();
      const nowMono = monotonicNow();
      let droppedInvalidated = false;
      for (const [key, entry] of Object.entries(state.value.entries)) {
        if (binding.invalidatedBeforeLoad) {
          droppedInvalidated = true;
          continue;
        }
        if (
          entry.savedAt > nowWall + TRANSPORT_CACHE_FUTURE_SKEW_MS ||
          nowWall - entry.savedAt >= TRANSPORT_CACHE_TTL_MS
        )
          continue;
        if (binding.entries.has(key)) continue;
        if (binding.entries.size >= MAX_PERSISTED) break;
        binding.entries.set(key, {
          at: nowMono - Math.max(0, nowWall - entry.savedAt),
          savedAt: entry.savedAt,
          path: entry.path,
          signature: entry.signature,
          transport: entry.transport,
        });
      }
      if (droppedInvalidated) await persistCache(binding);
    } catch {
      /* A missing or unreadable cache simply rebuilds from live probes. */
    }
  })();
  return binding.loadPromise;
}

/**
 * Bind persistent Antigravity transport caching to a Host data directory.
 * Returns a disposer for Host shutdown; callers without a binding stay strictly in-memory.
 */
export function configureAntigravityTransportCache(directory: string): () => void {
  const binding: CacheBinding = {
    directory,
    cachePath: join(directory, TRANSPORT_CACHE_FILE),
    entries: new Map(),
    persistQueue: Promise.resolve(),
    invalidatedBeforeLoad: false,
    closed: false,
    closeController: new AbortController(),
  };
  bindings.push(binding);
  detectedGeneration++;
  detected.clear();
  return () => {
    if (binding.closed) return;
    const wasActive = activeBinding() === binding;
    binding.closed = true;
    binding.closeController.abort(new DOMException("Host stopping", "AbortError"));
    const index = bindings.indexOf(binding);
    if (index >= 0) bindings.splice(index, 1);
    if (wasActive) {
      detectedGeneration++;
      detected.clear();
    }
  };
}

/** Forget remembered Antigravity transport detections, e.g. after a binary override change. */
export async function invalidateAntigravityTransportCache(): Promise<void> {
  detectedGeneration++;
  detected.clear();
  const binding = activeBinding();
  if (!binding || binding.closed) return;
  binding.invalidatedBeforeLoad = true;
  const hadEntries = binding.entries.size > 0;
  binding.entries.clear();
  if (hadEntries) await persistCache(binding);
  else await loadCache(binding);
}

async function runHelp(
  path: string,
  resolvedLaunch?: LaunchSpec,
  signal?: AbortSignal,
): Promise<string> {
  const launch = resolvedLaunch ?? (await providerLaunch(path, ["--help"]));
  const { stdout, stderr } = await execFileAsync(launch.command, launch.args, {
    timeout: HELP_DEADLINE_MS,
    maxBuffer: HELP_MAX_BYTES,
    windowsHide: true,
    encoding: "utf8",
    lane: "background",
    signal,
  });
  return `${stdout}\n${stderr}`;
}

async function resolveHelpLaunch(
  path: string,
): Promise<{ launch?: LaunchSpec; signature?: string }> {
  try {
    const launch = await providerLaunch(path, ["--help"]);
    const signature = await launchChainSignature(path, launch);
    return { launch, signature };
  } catch {
    return { signature: await binaryFileSignature(path) };
  }
}

/** True when this agy CLI build offers its built-in `acp` server subcommand. */
export async function agySupportsAcp(path: string, run?: HelpRunner): Promise<boolean> {
  const binding = activeBinding();
  const generation = detectedGeneration;
  const { launch, signature } = await resolveHelpLaunch(path);
  const key = `${path}\0${signature ?? "missing"}`;

  const existing = detected.get(key);
  if (existing) return existing;

  if (binding && signature) {
    await loadCache(binding);
    if (generation === detectedGeneration && !binding.closed) {
      const cached = binding.entries.get(path);
      if (
        cached &&
        cached.path === path &&
        cached.signature === signature &&
        elapsedSince(cached.at) < TRANSPORT_CACHE_TTL_MS
      ) {
        return cached.transport === "acp";
      }
    }
  }

  // Re-check after awaiting cache load so concurrent cold callers share one probe.
  const inFlight = detected.get(key);
  if (inFlight) return inFlight;

  const invoke = run
    ? () => run(path)
    : () => runHelp(path, launch, binding?.closeController.signal);
  // A failing or silent help means an old or broken CLI: headless stream-json still works,
  // but transient timeouts/spawn failures are never cached permanently or persisted.
  const probe = invoke().then(
    async (help) => {
      if (!help.trim()) {
        if (detected.get(key) === probe) detected.delete(key);
        return false;
      }
      const supportsAcp = ACP_SUBCOMMAND.test(help);
      if (binding && signature && generation === detectedGeneration && !binding.closed) {
        const transport: AntigravityTransport = supportsAcp ? "acp" : "stream-json";
        binding.entries.delete(path);
        while (binding.entries.size >= MAX_PERSISTED)
          binding.entries.delete(binding.entries.keys().next().value!);
        binding.entries.set(path, {
          at: monotonicNow(),
          savedAt: Date.now(),
          path,
          signature,
          transport,
        });
        await persistCache(binding);
      }
      // A bound Host reuses the timestamped entry. Keeping a resolved promise
      // here would bypass expiry for the lifetime of the process.
      if (binding && detected.get(key) === probe) detected.delete(key);
      return supportsAcp;
    },
    () => {
      if (detected.get(key) === probe) detected.delete(key);
      return false;
    },
  );
  if (generation === detectedGeneration) {
    while (detected.size >= MAX_DETECTED) detected.delete(detected.keys().next().value!);
    detected.set(key, probe);
  }
  return probe;
}

let lastTransport: AntigravityTransport | undefined;

/** Steer needs ACP. Before the first resolution the transport is unknown and steer is offered. */
export function antigravitySteerOffered(): boolean {
  return lastTransport !== "stream-json";
}

/** Transport and launch args for a resolved Antigravity binary. */
export async function antigravityLaunch(
  path: string,
  platform: NodeJS.Platform = process.platform,
  run?: HelpRunner,
): Promise<{ transport: AntigravityTransport; args: string[] }> {
  const launch: { transport: AntigravityTransport; args: string[] } = AGY_CLI.test(basename(path))
    ? (await agySupportsAcp(path, run))
      ? { transport: "acp", args: ["acp"] }
      : { transport: "stream-json", args: [] }
    : { transport: "acp", args: platform === "linux" ? ["--uid="] : [] };
  lastTransport = launch.transport;
  return launch;
}
