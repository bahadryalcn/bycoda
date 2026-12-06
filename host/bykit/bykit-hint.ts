import { resolveOnPath } from "../mcp/hub/launch";
import type { HostStore } from "../store";
import {
  bundledBykitPath,
  bundledBykitVersion,
  managedBykitPath,
  managedBykitVersion,
} from "./bykit-path";
import {
  PROBED_NATIVE_TOOLS,
  bykitPlatformProfile,
  detectNativeTools,
  formatBykitHint,
  resetNativeToolsCache,
  type BykitHintRole,
  type BykitNativeTools,
  type BykitPlatformProfile,
  type BykitProbedTool,
  type BykitSource,
  type BykitStatusSnapshot,
} from "./bykit-profile";

export {
  bykitPlatformProfile,
  detectNativeTools,
  formatBykitHint,
  resetNativeToolsCache,
  type BykitHintRole,
  type BykitNativeTools,
  type BykitPlatformProfile,
  type BykitProbedTool,
  type BykitSource,
  type BykitStatusSnapshot,
};

/** Keep the editing guard here. Command options are available from the CLI. */
export const BYKIT_HINT = formatBykitHint();
export const BYKIT_CHILD_HINT = formatBykitHint({ role: "child" });

const LOOKUP_DEADLINE_MS = 1_500;
const CACHE_MS = 60_000;
const SETTING_KEY = "bykitInstructions";

type Lookup = (command: string) => Promise<string | undefined>;
type SettingsStore = Pick<HostStore, "ready" | "db">;
let cached: { at: number; found: boolean } | undefined;

function settingsTable(store: SettingsStore) {
  return store.db.exec(
    "CREATE TABLE IF NOT EXISTS host_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
}

/** The owner's Settings switch; on until the desktop publishes a choice. */
export async function readBykitEnabled(store: SettingsStore): Promise<boolean> {
  await store.ready;
  return store.db.scope(async () => {
    await settingsTable(store);
    const row = await store.db
      .prepare("SELECT value FROM host_settings WHERE key=?")
      .get(SETTING_KEY);
    return row?.value !== "false";
  });
}

export async function saveBykitEnabled(store: SettingsStore, raw: unknown): Promise<boolean> {
  if (typeof raw !== "boolean") throw new Error("bykitInstructions must be true or false.");
  await store.ready;
  await store.db.scope(async () => {
    await settingsTable(store);
    await store.db
      .prepare(
        "INSERT INTO host_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(SETTING_KEY, String(raw));
  });
  return raw;
}

/**
 * Whether bykit is usable: the binary bundled with the Host, or one that resolves on PATH.
 * The PATH lookup has a deadline (a slow or
 * hung PATH entry counts as absent) and the answer is reused for a minute.
 */
export async function bykitAvailable(
  lookup: Lookup = (command) => resolveOnPath(command),
  now: () => number = Date.now,
  bundled: () => string | undefined = () => bundledBykitPath(),
): Promise<boolean> {
  if (bundled()) return true;
  if (cached && now() - cached.at < CACHE_MS) return cached.found;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), LOOKUP_DEADLINE_MS);
  });
  const found = await Promise.race([lookup("bykit").catch(() => undefined), deadline]).finally(() =>
    clearTimeout(timer),
  );
  cached = { at: now(), found: !!found };
  return cached.found;
}

/** The instruction block when the owner's switch is on and bykit is installed, otherwise "". */
export async function bykitHint(
  store: SettingsStore,
  lookup?: Lookup,
  now?: () => number,
  bundled?: () => string | undefined,
  options?: {
    platform?: NodeJS.Platform;
    role?: BykitHintRole;
    nativeTools?: Partial<BykitNativeTools>;
  },
): Promise<string> {
  // An unreadable setting must not block the turn; the switch defaults to on.
  const enabled = await readBykitEnabled(store).catch(() => true);
  if (!enabled || !(await bykitAvailable(lookup, now, bundled))) return "";
  const nativeTools =
    options?.nativeTools ??
    (bykitPlatformProfile(options?.platform) === "windows"
      ? {}
      : await detectNativeTools(lookup, now));
  return formatBykitHint({
    platform: options?.platform,
    role: options?.role,
    nativeTools,
  });
}

/** Snapshot of bykit availability, source, version, OS profile and missing native CLI tools. */
export async function readBykitStatus(
  store: SettingsStore,
  options?: {
    lookup?: Lookup;
    now?: () => number;
    platform?: NodeJS.Platform;
    managedPath?: () => string | undefined;
    managedVersion?: () => string | undefined;
    bundledPath?: () => string | undefined;
    bundledVersion?: () => string | undefined;
    nativeTools?: Partial<BykitNativeTools>;
  },
): Promise<BykitStatusSnapshot> {
  const active = (options?.bundledPath ?? bundledBykitPath)();
  const managed = (options?.managedPath ?? managedBykitPath)();
  const [enabled, tools, onPath] = await Promise.all([
    readBykitEnabled(store).catch(() => true),
    options?.nativeTools
      ? Promise.resolve<BykitNativeTools>({
          rg: true,
          jq: true,
          sqlite3: true,
          ...options.nativeTools,
        })
      : detectNativeTools(options?.lookup, options?.now),
    active
      ? Promise.resolve(false)
      : bykitAvailable(options?.lookup, options?.now, () => undefined),
  ]);
  let source: BykitSource;
  let version: string | null = null;
  if (active) {
    if (managed && active === managed) {
      source = "managed";
      version =
        (options?.managedVersion ?? options?.bundledVersion ?? managedBykitVersion)() ?? null;
    } else {
      source = "bundled";
      version = (options?.bundledVersion ?? bundledBykitVersion)() ?? null;
    }
  } else if (onPath) {
    source = "path";
  } else {
    source = "none";
  }
  const missingTools = PROBED_NATIVE_TOOLS.filter((tool) => !tools[tool]);
  return {
    available: source !== "none",
    enabled,
    source,
    version,
    platform: bykitPlatformProfile(options?.platform),
    missingTools,
  };
}

export function resetBykitCache() {
  cached = undefined;
  resetNativeToolsCache();
}
