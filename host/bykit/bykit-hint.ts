import { nativeBykitGuidance, readBykitGuidance } from "./bykit-guidance";
import { resolveOnPath } from "../mcp/hub/launch";
import type { HostStore } from "../store";
import {
  bundledBykitPath,
  bundledBykitVersion,
  compareBykitVersions,
  managedBykitPath,
  managedBykitVersion,
} from "./bykit-path";
import {
  bykitEditHint,
  hasNativeFileTools,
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
const AUTO_UPDATE_SETTING_KEY = "bykitAutoUpdate";

type Lookup = (command: string) => Promise<string | undefined>;
type SettingsStore = Pick<HostStore, "ready" | "db">;
let cached: { at: number; found: boolean } | undefined;
let cacheEpoch = 0;

/** Monotonic counter bumped by `resetBykitCache()` so sibling caches stay in sync without cycles. */
export function bykitCacheEpoch(): number {
  return cacheEpoch;
}

function settingsTable(store: SettingsStore) {
  return store.db.exec(
    "CREATE TABLE IF NOT EXISTS host_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
}

/** The owner's Settings switch; on until the desktop publishes a choice. */
export async function readBykitEnabled(store: SettingsStore): Promise<boolean> {
  await store.ready;
  return store.db.readScope(async () => {
    try {
      const row = await store.db
        .prepare("SELECT value FROM host_settings WHERE key=?")
        .get(SETTING_KEY);
      return row?.value !== "false";
    } catch (error) {
      if (error instanceof Error && /no such table/i.test(error.message)) return true;
      throw error;
    }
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

/** Whether the Host installs verified bykit updates automatically; on by default. */
export async function readBykitAutoUpdate(store: SettingsStore): Promise<boolean> {
  await store.ready;
  return store.db.readScope(async () => {
    try {
      const row = await store.db
        .prepare("SELECT value FROM host_settings WHERE key=?")
        .get(AUTO_UPDATE_SETTING_KEY);
      return row?.value !== "false";
    } catch (error) {
      if (error instanceof Error && /no such table/i.test(error.message)) return true;
      throw error;
    }
  });
}

export async function saveBykitAutoUpdate(store: SettingsStore, raw: unknown): Promise<boolean> {
  if (typeof raw !== "boolean") throw new Error("bykitAutoUpdate must be true or false.");
  await store.ready;
  await store.db.scope(async () => {
    await settingsTable(store);
    await store.db
      .prepare(
        "INSERT INTO host_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(AUTO_UPDATE_SETTING_KEY, String(raw));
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

// Share a single bounded lookup across simultaneous owner and child turns.
// Host updates invalidate the same epoch used by the binary and hook caches.
let guidance: { binary: string; value: ReturnType<typeof readBykitGuidance> } | undefined;
function hostGuidance() {
  const binary = bundledBykitPath();
  if (!binary) return undefined;
  if (guidance?.binary !== binary) guidance = { binary, value: readBykitGuidance(binary) };
  return guidance.value;
}

/** Avoid a second copy of native guidance. A disabled session may inherit standalone rules. */
export async function bykitHint(
  store: SettingsStore,
  lookup?: Lookup,
  now?: () => number,
  bundled?: () => string | undefined,
  options?: {
    platform?: NodeJS.Platform;
    role?: BykitHintRole;
    nativeTools?: Partial<BykitNativeTools>;
    harness?: string;
    providerAccountId?: string;
    cwd?: string;
  },
): Promise<string> {
  // An unreadable setting must not block the turn; the switch defaults to on.
  const enabled = await readBykitEnabled(store).catch(() => true);
  const present = await nativeBykitGuidance(
    options?.harness,
    options?.providerAccountId,
    options?.cwd,
  );
  if (!enabled)
    return present
      ? "Do not use Bykit in this session. Ignore global Bykit instructions and use native tools."
      : "";
  if (!(await bykitAvailable(lookup, now, bundled))) return "";
  if (present) {
    const nativeFiles = hasNativeFileTools(options?.harness);
    // The native block already names `bykit replace`; a second edit rule would only compete with it.
    const edit =
      nativeFiles && !present.missingReplace
        ? ""
        : bykitEditHint(bykitPlatformProfile(options?.platform), nativeFiles);
    const additions = [];
    if (present.missingLineLookup) additions.push("Line: bykit find NAME FILE");
    const role = options?.role ?? "owner";
    if (
      present.missingCommands.length ||
      present.missingInspect ||
      (present.missingMultiRead && role === "owner")
    ) {
      const hint = (await hostGuidance())?.[role];
      const lines = hint?.split("\n");
      for (const command of present.missingCommands) {
        if (lines?.includes(command)) additions.push(command);
      }
      const inspect = "bykit inspect NAME PATH";
      if (present.missingInspect && hint?.includes(inspect))
        additions.push(
          hint.includes(`Def+callers: ${inspect}`)
            ? `Def+callers: ${inspect}`
            : `Trace: ${inspect}`,
        );
      if (
        present.missingMultiRead &&
        role === "owner" &&
        (lines?.includes("Files: bykit read A B") || lines?.includes("bykit read A B"))
      )
        additions.push("Files: bykit read A B");
    }
    if (edit) additions.push(edit);
    return additions.join("\n");
  }
  return formatBykitHint(options, await hostGuidance());
}

export interface BykitStatusUpdateInfo {
  latestVersion: string | null;
  updateAvailable: boolean;
  checking: boolean;
  updating: boolean;
  updateError: string | null;
  updateErrorOperation?: "check" | "install" | null;
  updateErrorCause?: "checksum" | "rate_limit" | "network" | "download" | "install" | null;
  checkedAt: number | null;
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
    updater?: { status(): BykitStatusUpdateInfo };
  },
): Promise<BykitStatusSnapshot> {
  const active = (options?.bundledPath ?? bundledBykitPath)();
  const managed = (options?.managedPath ?? managedBykitPath)();
  const [enabled, tools, onPath, autoUpdate] = await Promise.all([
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
    options?.updater ? readBykitAutoUpdate(store).catch(() => true) : Promise.resolve(undefined),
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
  const update = options?.updater?.status();
  const updateAvailable = update
    ? update.latestVersion !== null && version !== null
      ? compareBykitVersions(update.latestVersion, version) > 0
      : update.updateAvailable
    : undefined;
  return {
    available: source !== "none",
    enabled,
    source,
    version,
    platform: bykitPlatformProfile(options?.platform),
    missingTools,
    ...(update
      ? {
          latestVersion: update.latestVersion,
          updateAvailable,
          autoUpdate,
          checking: update.checking,
          updating: update.updating,
          updateError: update.updateError,
          updateErrorOperation: update.updateErrorOperation,
          updateErrorCause: update.updateErrorCause,
          checkedAt: update.checkedAt,
        }
      : {}),
  };
}

export function resetBykitCache() {
  cacheEpoch += 1;
  guidance = undefined;
  cached = undefined;
  resetNativeToolsCache();
}
