import { invoke } from "@tauri-apps/api/core";
import type { t as translate } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { createStore } from "../../../shared/lib/store";
import { remoteRequest } from "../../connections/public/connections";
import type { RemoteMachine } from "../../connections";

export type HostBykitSource = "managed" | "bundled" | "path" | "none";
export type HostBykitPlatform = "windows" | "macos" | "linux";
export type HostBykitProbedTool = "rg" | "jq" | "sqlite3";
export type HostBykitUpdateErrorCause =
  | "checksum"
  | "rate_limit"
  | "network"
  | "download"
  | "install";

export interface HostBykitStatus {
  available: boolean;
  enabled: boolean;
  source: HostBykitSource;
  version: string | null;
  platform: HostBykitPlatform;
  missingTools: HostBykitProbedTool[];
  latestVersion?: string | null;
  updateAvailable?: boolean;
  autoUpdate?: boolean;
  checking?: boolean;
  updating?: boolean;
  updateError?: string | null;
  /** Which operation `updateError` came from. Absent on older Hosts. */
  updateErrorOperation?: "check" | "install" | null;
  /** Structured cause of `updateError`. Absent on older Hosts. */
  updateErrorCause?: HostBykitUpdateErrorCause | null;
  checkedAt?: number | null;
}

export interface HostBykitStoreSnapshot {
  status: HostBykitStatus | null;
  checking: boolean;
  updating: boolean;
}

let storeSnapshot: HostBykitStoreSnapshot = {
  status: null,
  checking: false,
  updating: false,
};
const storeListeners = createStore();
let inflightInstall: Promise<HostBykitStatus | null> | null = null;
let statusRequestSeq = 0;
let latestAppliedStatusSeq = 0;

function patchStore(patch: Partial<HostBykitStoreSnapshot>) {
  storeSnapshot = { ...storeSnapshot, ...patch };
  storeListeners.notify();
}

function publishStatus(seq: number, parsed: HostBykitStatus | null): HostBykitStatus | null {
  if (seq > latestAppliedStatusSeq) {
    latestAppliedStatusSeq = seq;
    if (parsed) patchStore({ status: parsed });
  }
  return parsed;
}

export function getHostBykitSnapshot(): HostBykitStoreSnapshot {
  return storeSnapshot;
}

export function subscribeHostBykit(listener: () => void): () => void {
  return storeListeners.subscribe(listener);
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

function isHostBykitUpdateErrorCause(value: unknown): value is HostBykitUpdateErrorCause {
  return (
    value === "checksum" ||
    value === "rate_limit" ||
    value === "network" ||
    value === "download" ||
    value === "install"
  );
}

/** Fallback cause inference for older Hosts that report only raw `updateError` text. */
export function inferBykitUpdateErrorCause(
  detail?: string | null,
): HostBykitUpdateErrorCause | null {
  const text = detail?.trim();
  if (!text) return null;
  if (/checksum mismatch|sha256sums has no/i.test(text)) return "checksum";
  if (/\bhttp 429\b|rate[- ]limit/i.test(text)) return "rate_limit";
  if (/\b(?:ebusy|eperm|eacces)\b|did not contain/i.test(text)) return "install";
  if (/\bhttp [45]\d{2}\b|unexpected bykit release tag/i.test(text)) return "download";
  if (
    /\b(?:timeout|timed out|abort(?:ed)?|fetch failed|enotfound|econnrefused|econnreset|etimedout|eai_again|network)\b/i.test(
      text,
    )
  ) {
    return "network";
  }
  return null;
}

/** Localized heading and optional recovery guidance for a Host bykit update failure. */
export function describeBykitUpdateError(
  t: typeof translate,
  options: {
    cause?: HostBykitUpdateErrorCause | null;
    detail?: string | null;
    operation?: "check" | "install" | null;
  },
): { title: string; guidance: string | null; headline: string } {
  const title =
    options.operation === "install"
      ? t("Could not update bykit.")
      : options.operation === "check"
        ? t("Could not check for bykit updates.")
        : t("{p0} update failed", { p0: "bykit" });
  const cause = options.cause ?? inferBykitUpdateErrorCause(options.detail);
  const guidance =
    cause === "checksum"
      ? t("The downloaded file failed verification. Try again.")
      : cause === "rate_limit"
        ? t("GitHub rate-limited the request. Wait a few minutes and try again.")
        : cause === "network"
          ? t("Could not reach GitHub. Check your connection and try again.")
          : cause === "download"
            ? t("Could not download the release from GitHub. Try again later.")
            : cause === "install"
              ? t("Could not replace the installed binary. Close active sessions and try again.")
              : null;
  return {
    title,
    guidance,
    headline: guidance ? `${title} ${guidance}` : title,
  };
}

function optionalStringOrNull(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  return value.trim() || null;
}

/** Validates the optional `bykitStatus` object returned by `host.settings.get` and update RPCs. */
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
  const latestVersion = optionalStringOrNull(raw.latestVersion);
  const updateError = optionalStringOrNull(raw.updateError);
  const checkedAt =
    raw.checkedAt === null
      ? null
      : typeof raw.checkedAt === "number" && Number.isFinite(raw.checkedAt)
        ? raw.checkedAt
        : undefined;
  return {
    available: raw.available,
    enabled: raw.enabled,
    source: raw.source,
    version,
    platform: raw.platform,
    missingTools: [...raw.missingTools],
    ...(latestVersion !== undefined ? { latestVersion } : {}),
    ...(typeof raw.updateAvailable === "boolean" ? { updateAvailable: raw.updateAvailable } : {}),
    ...(typeof raw.autoUpdate === "boolean" ? { autoUpdate: raw.autoUpdate } : {}),
    ...(typeof raw.checking === "boolean" ? { checking: raw.checking } : {}),
    ...(typeof raw.updating === "boolean" ? { updating: raw.updating } : {}),
    ...(updateError !== undefined ? { updateError } : {}),
    ...(raw.updateErrorOperation === "check" ||
    raw.updateErrorOperation === "install" ||
    raw.updateErrorOperation === null
      ? { updateErrorOperation: raw.updateErrorOperation }
      : {}),
    ...(isHostBykitUpdateErrorCause(raw.updateErrorCause) || raw.updateErrorCause === null
      ? { updateErrorCause: raw.updateErrorCause }
      : {}),
    ...(checkedAt !== undefined ? { checkedAt } : {}),
  };
}

async function localHost(): Promise<RemoteMachine> {
  const machine = await invoke<RemoteMachine | null>("local_host_connect");
  if (!machine) throw new Error("bycoda Host on this computer is not running.");
  return machine;
}

/** Reads verified bykit readiness from this computer's Host; returns `null` on older Hosts. */
export async function loadHostBykitStatus(): Promise<HostBykitStatus | null> {
  const seq = ++statusRequestSeq;
  const machine = await localHost();
  const response = await remoteRequest<unknown>(machine.id, "host.settings.get", {
    includeUsage: false,
  });
  return publishStatus(seq, parseHostBykitStatus(response));
}

/** Checks GitHub for a newer bykit release on this computer's Host without downloading it. */
export async function checkHostBykitUpdate(): Promise<HostBykitStatus | null> {
  const seq = ++statusRequestSeq;
  patchStore({ checking: true });
  try {
    const machine = await localHost();
    const response = await remoteRequest<unknown>(machine.id, "bykit.update.check", {});
    return publishStatus(seq, parseHostBykitStatus(response));
  } finally {
    patchStore({ checking: false });
  }
}

/** Raised when `bykit.update.install` rejects, carrying the Host's refreshed status and cause when available. */
export class HostBykitInstallError extends Error {
  readonly causeCode: HostBykitUpdateErrorCause | null;
  readonly status: HostBykitStatus | null;

  constructor(cause: unknown, status: HostBykitStatus | null) {
    super(errorText(cause), { cause });
    this.name = "HostBykitInstallError";
    this.causeCode =
      status?.updateErrorOperation === "install" && status.updateError
        ? (status.updateErrorCause ?? null)
        : null;
    this.status = status;
  }
}

/** Downloads, verifies SHA-256, and installs the latest bykit release on this computer's Host. */
export function installHostBykitUpdate(): Promise<HostBykitStatus | null> {
  if (inflightInstall) return inflightInstall;
  patchStore({ updating: true });
  const run = (async () => {
    try {
      const machine = await localHost();
      try {
        const response = await remoteRequest<unknown>(machine.id, "bykit.update.install", {});
        // A read that began while the install ran saw the old version, so order this by its end.
        return publishStatus(++statusRequestSeq, parseHostBykitStatus(response));
      } catch (error) {
        // A rejected install RPC carries only error text; read the Host's current status so
        // structured causes (such as rate-limited HTTP 403) reach the UI. Older Hosts omit it.
        const refreshed = await remoteRequest<unknown>(machine.id, "host.settings.get", {
          includeUsage: false,
        })
          .then((response) => publishStatus(++statusRequestSeq, parseHostBykitStatus(response)))
          .catch(() => null);
        throw new HostBykitInstallError(error, refreshed);
      }
    } finally {
      inflightInstall = null;
      patchStore({ updating: false });
    }
  })();
  inflightInstall = run;
  return run;
}

/** Persists the Host's automatic bykit update policy and returns the refreshed status. */
export async function saveHostBykitAutoUpdate(enabled: boolean): Promise<HostBykitStatus | null> {
  const seq = ++statusRequestSeq;
  const machine = await localHost();
  const response = await remoteRequest<unknown>(
    machine.id,
    "host.settings.save",
    { bykitAutoUpdate: enabled, includeUsage: false },
    false,
    true,
  );
  return publishStatus(seq, parseHostBykitStatus(response));
}
