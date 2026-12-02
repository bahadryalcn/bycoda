import { hostCommand } from "../../../platform/tauri/hostCommand";
import type { HarnessId } from "../../sessions/model/session";

export type ConfigurableBinaryProvider = HarnessId;

const STORAGE_KEY = "bycoda.providerBinaryPaths.v1";

type StoredBinaryPaths = Partial<Record<ConfigurableBinaryProvider, string>>;

function readProviderBinaryPaths(): StoredBinaryPaths {
  if (typeof window === "undefined") return {};
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(value).filter(([, path]) => typeof path === "string"),
    ) as StoredBinaryPaths;
  } catch {
    return {};
  }
}

const runtimeBinaryPaths = readProviderBinaryPaths();

export async function initializeProviderBinaryPaths(): Promise<void> {
  // The Host owns the saved overrides and the ones its running providers use; the local copy
  // only keeps the settings screen synchronous.
  const { saved, active } = await hostCommand<{
    saved: StoredBinaryPaths;
    active: StoredBinaryPaths;
  }>("binary.paths.read", {});
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // The settings screen then shows the last copy; the Host value stays authoritative.
  }
  for (const provider of Object.keys(runtimeBinaryPaths)) {
    delete runtimeBinaryPaths[provider as ConfigurableBinaryProvider];
  }
  Object.assign(runtimeBinaryPaths, active);
}

export function runtimeProviderBinaryPath(provider: ConfigurableBinaryProvider): string | null {
  const path = runtimeBinaryPaths[provider];
  return typeof path === "string" && path.trim() ? path.trim() : null;
}

export function loadProviderBinaryPath(provider: ConfigurableBinaryProvider): string | null {
  const path = readProviderBinaryPaths()[provider];
  return typeof path === "string" && path.trim() ? path.trim() : null;
}

export function providerBinaryPathChangePending(provider: ConfigurableBinaryProvider): boolean {
  return runtimeProviderBinaryPath(provider) !== loadProviderBinaryPath(provider);
}

/**
 * The Host validates and stores the override; it applies to running providers after a restart.
 * Rejects when it was not saved. The local copy follows only a Host save, as the next start
 * replaces it with the Host's.
 */
export async function saveProviderBinaryPath(
  provider: ConfigurableBinaryProvider,
  path: string | null,
): Promise<void> {
  const value = path?.trim();
  await hostCommand("binary.paths.save", { provider, path: value || null });
  const stored = readProviderBinaryPaths();
  if (value) stored[provider] = value;
  else delete stored[provider];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
}
