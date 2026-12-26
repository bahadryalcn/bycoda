import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import type { TurnMetrics } from "../../src/features/sessions/model/session";
import type { AntigravityRange } from "../../src/integrations/harness/providers/antigravity/antigravityUsage";
import { providerAccountEnvironment } from "./provider-accounts";

async function conversation(root: string, id: string) {
  if (!isAbsolute(root)) return;
  const candidates: string[] = [];
  for (const profile of ["antigravity-cli", "antigravity-acp", "antigravity"]) {
    const file = join(root, profile, "conversations", id + ".db");
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || (await realpath(file)) !== resolve(file)) return;
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        const side = await lstat(file + suffix).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (side && (!side.isFile() || side.nlink !== 1)) return;
      }
      candidates.push(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
    }
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

function runWorker<T>(workerData: object, timeoutMs: number) {
  return new Promise<T | undefined>((resolve) => {
    const worker = new Worker(new URL("./antigravity-usage-worker.mjs", import.meta.url), {
      workerData,
      execArgv: [],
      env: {},
    });
    const timer = setTimeout(() => {
      resolve(undefined);
      void worker.terminate().catch(() => undefined);
    }, timeoutMs);
    worker.once("message", resolve);
    worker.once("error", () => resolve(undefined));
    worker.once("exit", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

const snapshot = <T>(file: string, range: AntigravityRange | { id: string; callIds: string[] }) =>
  runWorker<T>({ ...range, file }, 600);

/** Bulk read of a provider's SQLite store for the usage ledger, off the Host's event loop. */
export const scanProviderStore = <T>(scan: object) => runWorker<T>({ scan }, 30_000);

async function profileRoot(id: string, accountId: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) || !accountId) return;

  const profile = await providerAccountEnvironment({ provider: "antigravity", id: accountId });
  if (
    !profile &&
    (process.env.ANTIGRAVITY_GEMINI_DIR ||
      process.env.ANTIGRAVITY_APP_DATA_DIR ||
      process.env.AGY_ACCOUNT)
  )
    return;
  return profile
    ? join(profile.set.HOME, ".gemini")
    : process.env.GEMINI_HOME?.trim() || join(homedir(), ".gemini");
}

export async function readAntigravityRewrites(id: string, accountId: string, callIds: string[]) {
  try {
    const root = await profileRoot(id, accountId);
    if (!root || !callIds.length || callIds.length > 512) return;
    const file = await conversation(root, id);
    if (file) return await snapshot<Map<string, string>>(file, { id, callIds });
  } catch {
    return undefined;
  }
}

export async function readAntigravityUsage(
  range: AntigravityRange,
): Promise<TurnMetrics | undefined> {
  const { id, accountId } = range;
  try {
    const root = await profileRoot(id, accountId);
    if (!root) return;
    // The CLI can commit its final generation just after the prompt resolves.
    for (const wait of [0, 80, 220]) {
      if (wait) await delay(wait);
      const file = await conversation(root, id);
      if (!file) continue;
      const metrics = await snapshot<TurnMetrics>(file, range);
      if (metrics) return metrics;
    }
  } catch {
    // Never fall back from an unavailable account to the default profile.
  }
}
