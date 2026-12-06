import { invoke } from "@tauri-apps/api/core";
import { remoteRequest } from "../../connections/public/connections";
import type { RemoteMachine } from "../../connections";

export type HostBykitSource = "managed" | "bundled" | "path" | "none";
export type HostBykitPlatform = "windows" | "macos" | "linux";
export type HostBykitProbedTool = "rg" | "jq" | "sqlite3";

export interface HostBykitStatus {
  available: boolean;
  enabled: boolean;
  source: HostBykitSource;
  version: string | null;
  platform: HostBykitPlatform;
  missingTools: HostBykitProbedTool[];
}

function isHostBykitSource(value: unknown): value is HostBykitSource {
  return value === "managed" || value === "bundled" || value === "path" || value === "none";
}

function isHostBykitPlatform(value: unknown): value is HostBykitPlatform {
  return value === "windows" || value === "macos" || value === "linux";
}

function isHostBykitProbedTool(value: unknown): value is HostBykitProbedTool {
  return value === "rg" || value === "jq" || value === "sqlite3";
}

/** Validates the optional `bykitStatus` object returned by `host.settings.get`. */
export function parseHostBykitStatus(value: unknown): HostBykitStatus | null {
  if (!value || typeof value !== "object") return null;
  const candidate = (value as { bykitStatus?: unknown }).bykitStatus;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const raw = candidate as Record<string, unknown>;
  if (typeof raw.available !== "boolean" || typeof raw.enabled !== "boolean") return null;
  if (!isHostBykitSource(raw.source) || !isHostBykitPlatform(raw.platform)) return null;
  if (raw.version !== null && typeof raw.version !== "string") return null;
  const version = raw.version === null ? null : raw.version.trim() || null;
  if (!Array.isArray(raw.missingTools) || !raw.missingTools.every(isHostBykitProbedTool)) {
    return null;
  }
  return {
    available: raw.available,
    enabled: raw.enabled,
    source: raw.source,
    version,
    platform: raw.platform,
    missingTools: [...raw.missingTools],
  };
}

/** Reads verified bykit readiness from this computer's Host; returns `null` on older Hosts. */
export async function loadHostBykitStatus(): Promise<HostBykitStatus | null> {
  const machine = await invoke<RemoteMachine | null>("local_host_connect");
  if (!machine) throw new Error("bycoda Host on this computer is not running.");
  const response = await remoteRequest<unknown>(machine.id, "host.settings.get", {
    includeUsage: false,
  });
  return parseHostBykitStatus(response);
}
