import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { providerLaunch } from "../process";
import type { LimitsFetch } from "./limits-fetch";
import {
  MONTHLY_MINUTES,
  SESSION_MINUTES,
  WEEKLY_MINUTES,
  resetTimestamp,
  type NamedWindow,
  type ParsedLimits,
  type WindowKind,
} from "./limits-parse";

/** Reads Antigravity account quota via `agy usage --json`. Credentials stay inside the CLI. */

const REQUEST_MS = 12_000;
const MAX_BODY_BYTES = 256 * 1024;
const AGY_CLI = /^(agy|agy\.exe|agy\.cmd)$/i;
const SIGNED_OUT_PATTERN =
  /please sign in|not signed in|sign in to view|unauthenticated|login required/i;
const UNSUPPORTED_PATTERN =
  /unknown command|unknown flag|unrecognized|invalid subcommand|usage of agy/i;

const AGY_BINARY_CACHE_TTL_MS = 60_000;
const MAX_AGY_BINARY_CACHE = 16;
const agyBinaryCache = new Map<string, { at: number; path: string; signature: string }>();
const agyBinaryScanning = new Map<string, Promise<string | undefined>>();
let agyBinaryGeneration = 0;

const agyFileSignature = (info: BigIntStats) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");

/** Clear cached `agy` usage binary lookups (used in tests and after binary changes). */
export function clearAgyUsageBinaryCache(): void {
  agyBinaryGeneration++;
  agyBinaryCache.clear();
  agyBinaryScanning.clear();
}

async function scanAgyUsageBinary(
  acpPath: string,
): Promise<{ path: string; signature: string } | undefined> {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  const directories = [
    dirname(acpPath),
    ...(process.env.PATH ?? "").split(delimiter),
    join(localAppData, "agy", "bin"),
    join(appData, "npm"),
    join(home, ".local", "agy", "bin"),
    join(home, ".local", "bin"),
  ];
  const windows = process.platform === "win32";
  const names = windows ? ["agy.exe", "agy.cmd", "agy"] : ["agy", "agy.exe", "agy.cmd"];
  for (const directory of new Set(directories.map((dir) => dir.replace(/^"|"$/g, "")))) {
    if (!isAbsolute(directory)) continue;
    for (const name of names) {
      const candidate = join(directory, name);
      try {
        await access(candidate, windows ? constants.F_OK : constants.X_OK);
        const info = await stat(candidate, { bigint: true });
        if (!info.isFile()) continue;
        await providerLaunch(candidate, []);
        return { path: candidate, signature: agyFileSignature(info) };
      } catch {
        // Look for another installed launcher.
      }
    }
  }
  return undefined;
}

async function findAgyUsageBinary(acpPath: string): Promise<string | undefined> {
  const key = [
    dirname(acpPath),
    process.platform,
    process.env.PATH ?? "",
    process.env.LOCALAPPDATA ?? "",
    process.env.APPDATA ?? "",
    homedir(),
  ].join("\0");
  const cached = agyBinaryCache.get(key);
  if (cached && elapsedSince(cached.at) < AGY_BINARY_CACHE_TTL_MS) {
    try {
      const info = await stat(cached.path, { bigint: true });
      if (info.isFile() && agyFileSignature(info) === cached.signature) return cached.path;
    } catch {
      // Removed or replaced: rescan below.
    }
    agyBinaryCache.delete(key);
  }
  const inFlight = agyBinaryScanning.get(key);
  if (inFlight) return inFlight;
  const generation = agyBinaryGeneration;
  const scan = scanAgyUsageBinary(acpPath).then((found) => {
    if (found && generation === agyBinaryGeneration) {
      agyBinaryCache.delete(key);
      while (agyBinaryCache.size >= MAX_AGY_BINARY_CACHE)
        agyBinaryCache.delete(agyBinaryCache.keys().next().value!);
      agyBinaryCache.set(key, { at: monotonicNow(), path: found.path, signature: found.signature });
    }
    return found?.path;
  });
  agyBinaryScanning.set(key, scan);
  const done = () => {
    if (agyBinaryScanning.get(key) === scan) agyBinaryScanning.delete(key);
  };
  scan.then(done, done);
  return scan;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const clamp = (value: number) => Math.min(100, Math.max(0, value));

function finiteNumber(source: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function stringField(source: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function bucketUsedPercent(bucket: Record<string, unknown>): number | null {
  const remainingFraction = finiteNumber(bucket, "remaining_fraction", "remainingFraction");
  if (remainingFraction !== null && remainingFraction >= 0 && remainingFraction <= 1)
    return clamp((1 - remainingFraction) * 100);
  const remainingPercent = finiteNumber(bucket, "remaining_percent", "remainingPercent");
  if (remainingPercent !== null) return clamp(100 - remainingPercent);
  const usedFraction = finiteNumber(bucket, "used_fraction", "usedFraction");
  if (usedFraction !== null && usedFraction >= 0 && usedFraction <= 1)
    return clamp(usedFraction * 100);
  const usedPercent = finiteNumber(
    bucket,
    "used_percent",
    "usedPercent",
    "used_percentage",
    "utilization",
  );
  return usedPercent !== null ? clamp(usedPercent) : null;
}

function classifyMinutes(minutes: number): { kind: WindowKind; windowMinutes: number } {
  if (minutes <= 360) return { kind: "session", windowMinutes: SESSION_MINUTES };
  if (minutes <= 11_520) return { kind: "weekly", windowMinutes: WEEKLY_MINUTES };
  return { kind: "monthly", windowMinutes: MONTHLY_MINUTES };
}

function classifyBucket(
  bucket: Record<string, unknown>,
  resetsAt: number | null,
  resetInSeconds: number | null,
  now: number,
): { kind: WindowKind; windowMinutes: number } {
  const explicitMinutes = finiteNumber(bucket, "window_minutes", "windowMinutes");
  if (explicitMinutes !== null && explicitMinutes > 0) return classifyMinutes(explicitMinutes);
  const explicitSeconds = finiteNumber(
    bucket,
    "window_seconds",
    "windowSeconds",
    "duration_seconds",
    "durationSeconds",
  );
  if (explicitSeconds !== null && explicitSeconds > 0) return classifyMinutes(explicitSeconds / 60);

  const hint = [
    stringField(bucket, "id"),
    stringField(bucket, "name"),
    stringField(bucket, "label"),
    stringField(bucket, "type"),
    stringField(bucket, "window"),
  ]
    .filter(Boolean)
    .join(" ");
  if (/5\s*h|five.?hour|session|short|rolling/i.test(hint))
    return { kind: "session", windowMinutes: SESSION_MINUTES };
  if (/week|7\s*d|seven.?day/i.test(hint)) return { kind: "weekly", windowMinutes: WEEKLY_MINUTES };
  if (/month|30\s*d/i.test(hint)) return { kind: "monthly", windowMinutes: MONTHLY_MINUTES };

  const secondsUntilReset =
    resetInSeconds !== null && resetInSeconds > 0
      ? resetInSeconds
      : resetsAt !== null && resetsAt > now
        ? (resetsAt - now) / 1_000
        : null;
  if (secondsUntilReset !== null) return classifyMinutes(secondsUntilReset / 60);
  return { kind: "session", windowMinutes: SESSION_MINUTES };
}

function slug(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40);
}

type RawGroup = {
  id: string | null;
  name: string | null;
  buckets: Record<string, unknown>[];
};

function extractGroups(body: unknown): RawGroup[] {
  const root = record(body);
  const commandData = record(record(root?.command)?.data);
  const data = record(root?.data);
  const containers = [commandData, data, root].filter(
    (entry): entry is Record<string, unknown> => entry !== null,
  );
  for (const container of containers) {
    if (Array.isArray(container.groups)) {
      return container.groups
        .map(record)
        .filter((group): group is Record<string, unknown> => group !== null)
        .map((group) => {
          const rawBuckets = group.buckets ?? group.windows ?? group.quotas;
          return {
            id: stringField(group, "id"),
            name: stringField(group, "name", "label", "title"),
            buckets: Array.isArray(rawBuckets)
              ? rawBuckets
                  .map(record)
                  .filter((bucket): bucket is Record<string, unknown> => bucket !== null)
              : [],
          };
        })
        .filter((group) => group.buckets.length > 0);
    }
    const directBuckets = container.buckets ?? container.windows ?? container.quotas;
    if (Array.isArray(directBuckets)) {
      const buckets = directBuckets
        .map(record)
        .filter((bucket): bucket is Record<string, unknown> => bucket !== null);
      if (buckets.length > 0) return [{ id: null, name: null, buckets }];
    }
  }
  return [];
}

/**
 * Parses `agy usage --json` output into quota windows.
 * Gemini's pool provides the primary `session`/`weekly` windows; other model groups
 * (e.g. partner Claude/GPT pools) are preserved as model-scoped windows.
 */
export function parseAntigravityUsage(body: unknown, now = Date.now()): ParsedLimits {
  const groups = extractGroups(body);
  if (groups.length === 0) return { windows: [], resetCredits: null };

  const geminiIndex = groups.findIndex((group) =>
    /gemini/i.test(`${group.name ?? ""} ${group.id ?? ""}`),
  );
  const primaryIndex = geminiIndex >= 0 ? geminiIndex : 0;

  const byKey = new Map<string, NamedWindow>();
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const isPrimary = index === primaryIndex;
    const rawModel = isPrimary ? null : (group.name ?? group.id ?? `group_${index}`);
    const model = rawModel ? rawModel.trim().slice(0, 100) || null : null;
    const modelSlug = model ? slug(model) : null;

    for (const bucket of group.buckets) {
      const usedPercent = bucketUsedPercent(bucket);
      if (usedPercent === null) continue;
      const resetInSeconds = finiteNumber(bucket, "reset_in_seconds", "resetInSeconds");
      const resetsAt =
        resetTimestamp(bucket.reset_time) ??
        resetTimestamp(bucket.resetTime) ??
        resetTimestamp(bucket.resets_at) ??
        resetTimestamp(bucket.resetsAt) ??
        (resetInSeconds !== null && resetInSeconds > 0
          ? now + Math.round(resetInSeconds * 1_000)
          : null);
      const { kind, windowMinutes } = classifyBucket(bucket, resetsAt, resetInSeconds, now);
      const key = modelSlug ? `${kind}:${modelSlug}` : kind;
      const candidate: NamedWindow = {
        key,
        kind,
        model,
        window: { usedPercent, windowMinutes, resetsAt },
      };
      const existing = byKey.get(key);
      if (
        !existing ||
        candidate.window.usedPercent > existing.window.usedPercent ||
        (candidate.window.usedPercent === existing.window.usedPercent &&
          candidate.window.resetsAt !== null &&
          (existing.window.resetsAt === null ||
            candidate.window.resetsAt < existing.window.resetsAt))
      ) {
        byKey.set(key, candidate);
      }
    }
  }

  return { windows: [...byKey.values()], resetCredits: null };
}

type CommandOutput = { stdout: string; stderr: string };
type UsageRunner = (path: string, accountId?: string) => Promise<CommandOutput>;

async function runAgyUsage(path: string, accountId?: string): Promise<CommandOutput> {
  const { providerAccountEnvironment } = await import("../providers/provider-accounts");
  const profile = await providerAccountEnvironment({ provider: "antigravity", id: accountId });
  const env = { ...process.env, ...profile?.set };
  for (const key of profile?.remove ?? []) delete env[key];
  const launch = await providerLaunch(path, ["usage", "--json"]);
  return execFileAsync(launch.command, launch.args, {
    env,
    timeout: REQUEST_MS,
    maxBuffer: MAX_BODY_BYTES,
    windowsHide: true,
    encoding: "utf8",
  });
}

function errorOutput(error: unknown): { text: string; timedOut: boolean } {
  const detail = error as {
    stdout?: unknown;
    stderr?: unknown;
    message?: unknown;
    code?: unknown;
    killed?: unknown;
  };
  const parts = [detail?.stderr, detail?.stdout, detail?.message].filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0,
  );
  return {
    text: parts.join("\n"),
    timedOut: detail?.code === "ETIMEDOUT" || detail?.killed === true,
  };
}

export async function fetchAntigravityLimits(
  resolveAntigravity: () => Promise<{ path: string }>,
  run: UsageRunner = runAgyUsage,
  now = Date.now,
  accountId?: string,
): Promise<LimitsFetch> {
  let resolvedPath: string;
  try {
    resolvedPath = (await resolveAntigravity()).path;
  } catch {
    return { status: "unavailable", error: "Antigravity CLI not found", reason: "cliMissing" };
  }
  const path = AGY_CLI.test(basename(resolvedPath.replace(/\\/g, "/")))
    ? resolvedPath
    : await findAgyUsageBinary(resolvedPath);
  if (!path) {
    return { status: "unavailable", error: "Antigravity usage requires the agy CLI" };
  }
  let stdout: string;
  try {
    const result = await run(path, accountId);
    stdout = result.stdout;
  } catch (error) {
    const { text, timedOut } = errorOutput(error);
    if (SIGNED_OUT_PATTERN.test(text))
      return { status: "unavailable", error: "Antigravity not signed in", reason: "signedOut" };
    if (UNSUPPORTED_PATTERN.test(text))
      return {
        status: "unavailable",
        error: "Antigravity CLI does not support usage reporting",
      };
    if (timedOut) return { status: "error", error: "Antigravity usage probe timed out" };
    return { status: "error", error: "Antigravity usage request failed" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    if (SIGNED_OUT_PATTERN.test(stdout))
      return { status: "unavailable", error: "Antigravity not signed in", reason: "signedOut" };
    return { status: "error", error: "Antigravity usage response was not JSON" };
  }
  const limits = parseAntigravityUsage(parsed, now());
  return limits.windows.length > 0
    ? { status: "ok", limits }
    : { status: "unavailable", error: "No Antigravity usage data" };
}
