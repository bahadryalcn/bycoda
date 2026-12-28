import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import { projectKey } from "../../../shared/lib/paths";
import { rasterizeSquareLogo } from "../../../shared/lib/rasterizeSquareLogo";
import { remoteMachineFor, remoteRequest } from "../../connections/public/connections";
import {
  readMachineAvailability,
  subscribeAvailability,
} from "../../connections/public/machineAvailability";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { isProjectLocked, subscribeGroupLock } from "../../group-lock/public/projectLock";
import { knownProjectPaths } from "../../projects/public/recents";

export const TAB_GROUP_LOGOS_CHANGED = "bycoda:tab-group-logos-changed";

let logoDisplayRevision = 0;

export function tabGroupLogoDisplayRevision(): number {
  return logoDisplayRevision;
}

export function notifyTabGroupLogosChanged(): void {
  logoDisplayRevision += 1;
  // Appearance sync writes mascots outside a window; there is nothing to repaint there.
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(TAB_GROUP_LOGOS_CHANGED));
}

const DETECTED_KEY = "bycoda:tab-group:detected-logos";
const LOCAL_DETECT_CONCURRENCY = 2;
const REMOTE_DETECT_CONCURRENCY = 2;
const REMOTE_LOGO_SIZE_PX = 128;
/** Its PNG always fits the stored limit, even for an image that hardly compresses. */
const REMOTE_LOGO_FALLBACK_SIZE_PX = 64;
const MAX_REMOTE_LOGO_BASE64_CHARS = Math.ceil((2 * 1024 * 1024 * 4) / 3);
/** Keep persisted localStorage entries bounded so remote icons never crowd out settings. */
const MAX_STORED_DATA_URL_CHARS = 32 * 1024;
const ALLOWED_REMOTE_MIME_TYPES = new Set([
  "image/svg+xml",
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/x-icon",
]);
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/** Project key → app-local copy or shrunk square PNG data URL; `""` means it ships none. */
let detected: Record<string, string> | undefined;
const checked = new Set<string>();
const pendingRemote = new Set<string>();
/** Refusals that can only clear after a Host update/reconnect (not mere availability flips). */
const pendingRemoteOnRecovery = new Set<string>();
/** Projects skipped because their group was locked; retried immediately upon unlock. */
const lockedSkipped = new Set<string>();
const localQueue: string[] = [];
const remoteQueue: string[] = [];
let localRunning = 0;
let remoteRunning = 0;
let remoteWatchInstalled = false;
let lockWatchInstalled = false;

function readDetected(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(DETECTED_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function isStoredShrunkRemoteLogo(value: string | undefined): boolean {
  return (
    typeof value === "string" &&
    value.startsWith("data:image/png;base64,") &&
    value.length <= MAX_STORED_DATA_URL_CHARS
  );
}

function persistDetected(entries: Record<string, string>, keep?: string): void {
  const known = new Set(knownProjectPaths().map((path) => projectKey(path)));
  const pruneUnknown = known.size > 0;
  const storable: Record<string, string> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (pruneUnknown && key !== keep && !checked.has(key) && !known.has(key)) {
      delete entries[key];
      continue;
    }
    if (value.startsWith("data:") && !isStoredShrunkRemoteLogo(value)) continue;
    storable[key] = value;
  }
  try {
    localStorage.setItem(DETECTED_KEY, JSON.stringify(storable));
  } catch {
    // The in-memory result still shows this session; detection reruns next launch.
  }
}

function settle(project: string, path: string): void {
  detected ??= readDetected();
  if (detected[project] === path) return;
  detected[project] = path;
  persistDetected(detected, project);
  notifyTabGroupLogosChanged();
}

function parseRemoteLogoResult(result: unknown): string | undefined {
  if (result === null) return "";
  if (!result || typeof result !== "object" || Array.isArray(result)) return undefined;
  const { mimeType, dataBase64 } = result as { mimeType?: unknown; dataBase64?: unknown };
  if (
    typeof mimeType !== "string" ||
    !ALLOWED_REMOTE_MIME_TYPES.has(mimeType) ||
    typeof dataBase64 !== "string" ||
    !dataBase64 ||
    dataBase64.length > MAX_REMOTE_LOGO_BASE64_CHARS ||
    !BASE64_PATTERN.test(dataBase64)
  ) {
    return undefined;
  }
  return `data:${mimeType};base64,${dataBase64}`;
}

function enqueueRemote(project: string): boolean {
  if (checked.has(project)) return false;
  checked.add(project);
  remoteQueue.push(project);
  return true;
}

function retryRemoteSet(target: Set<string>, environmentId?: string): void {
  if (target.size === 0) return;
  let queued = false;
  for (const project of target) {
    const parsed = parseRemotePath(project);
    if (!parsed) {
      target.delete(project);
      continue;
    }
    if (environmentId && parsed.environmentId !== environmentId) continue;
    if (isProjectLocked(project)) {
      lockedSkipped.add(project);
      ensureLockWatch();
      continue;
    }
    if (!readMachineAvailability(project).available) continue;
    target.delete(project);
    if (enqueueRemote(project)) queued = true;
  }
  if (queued) queueMicrotask(pumpRemote);
}

function ensureRemoteWatch(): void {
  if (remoteWatchInstalled || typeof window === "undefined") return;
  remoteWatchInstalled = true;
  subscribeRemoteRecovered((environmentId) => {
    retryRemoteSet(pendingRemoteOnRecovery, environmentId);
    retryRemoteSet(pendingRemote, environmentId);
  });
  subscribeAvailability(() => retryRemoteSet(pendingRemote));
}

function rememberLocked(project: string): void {
  lockedSkipped.add(project);
  ensureLockWatch();
}

function ensureLockWatch(): void {
  if (lockWatchInstalled || typeof window === "undefined") return;
  lockWatchInstalled = true;
  subscribeGroupLock(() => {
    for (const project of lockedSkipped) {
      if (isProjectLocked(project)) continue;
      lockedSkipped.delete(project);
      requestDetection(project);
    }
    retryRemoteSet(pendingRemote);
    notifyTabGroupLogosChanged();
  });
}

async function detectRemoteProjectLogo(project: string): Promise<void> {
  const parsed = parseRemotePath(project);
  if (!parsed) return;
  if (isProjectLocked(project)) {
    checked.delete(project);
    rememberLocked(project);
    return;
  }
  if (!readMachineAvailability(project).available) {
    checked.delete(project);
    pendingRemote.add(project);
    ensureRemoteWatch();
    return;
  }
  try {
    const machine = await remoteMachineFor(parsed.environmentId);
    if (!machine) {
      checked.delete(project);
      pendingRemote.add(project);
      ensureRemoteWatch();
      return;
    }
    const result = await remoteRequest<unknown>(machine.id, "workspace.run", {
      command: "detect_project_logo",
      args: { cwd: parsed.hostPath },
    });
    if (isProjectLocked(project)) {
      checked.delete(project);
      rememberLocked(project);
      return;
    }
    const rawDataUrl = parseRemoteLogoResult(result);
    if (rawDataUrl === undefined) return;
    if (rawDataUrl === "") {
      settle(project, "");
      return;
    }
    // Only a small square PNG is kept, so storage stays bounded.
    const shrink = (size: number) =>
      rasterizeSquareLogo(rawDataUrl, { size, maxLength: MAX_STORED_DATA_URL_CHARS });
    const shrunk =
      (await shrink(REMOTE_LOGO_SIZE_PX)) ?? (await shrink(REMOTE_LOGO_FALLBACK_SIZE_PX));
    if (isProjectLocked(project)) {
      checked.delete(project);
      rememberLocked(project);
      return;
    }
    settle(project, shrunk ?? "");
  } catch (error) {
    const message = String(error);
    if (
      /Unsupported (host method|remote operation|workspace command)|outside this machine/i.test(
        message,
      )
    ) {
      // Retry only after a Host recovery/reconnect (e.g. Host updated or project registered).
      checked.delete(project);
      pendingRemoteOnRecovery.add(project);
      ensureRemoteWatch();
      return;
    }
    if (/private workspace/i.test(message)) {
      checked.delete(project);
      rememberLocked(project);
      return;
    }
    // Transient outage or lookup failure: retry when the machine becomes available/reconnects.
    checked.delete(project);
    pendingRemote.add(project);
    ensureRemoteWatch();
  }
}

function pumpLocal(): void {
  while (localRunning < LOCAL_DETECT_CONCURRENCY && localQueue.length) {
    const project = localQueue.shift()!;
    localRunning += 1;
    void invoke<string | null>("detect_project_logo", { project })
      .then((path) => {
        if (isProjectLocked(project)) {
          checked.delete(project);
          rememberLocked(project);
          return;
        }
        if (path === null || typeof path === "string") settle(project, path ?? "");
      })
      .catch(() => undefined) // Unavailable outside the desktop app; keep the last answer.
      .finally(() => {
        localRunning -= 1;
        if (localQueue.length) pumpLocal();
      });
  }
}

function pumpRemote(): void {
  while (remoteRunning < REMOTE_DETECT_CONCURRENCY && remoteQueue.length) {
    const project = remoteQueue.shift()!;
    remoteRunning += 1;
    void detectRemoteProjectLogo(project).finally(() => {
      remoteRunning -= 1;
      if (remoteQueue.length) pumpRemote();
    });
  }
}

function detectable(project: string): boolean {
  if (typeof window === "undefined" || !project) return false;
  if (project.startsWith("remote://")) return parseRemotePath(project) !== undefined;
  return true;
}

function requestDetection(project: string): void {
  if (!detectable(project) || checked.has(project)) return;
  if (isProjectLocked(project)) {
    rememberLocked(project);
    return;
  }
  if (parseRemotePath(project)) {
    ensureRemoteWatch();
    checked.add(project);
    remoteQueue.push(project);
    queueMicrotask(pumpRemote);
    return;
  }
  checked.add(project);
  localQueue.push(project);
  queueMicrotask(pumpLocal);
}

/** What is known about the shipped logo right now; never starts a detection. */
function peekDetectedProjectLogo(project: string): string | null {
  if (!detectable(project)) return null;
  if (isProjectLocked(project)) {
    rememberLocked(project);
    return null;
  }
  detected ??= readDetected();
  const value = detected[project];
  if (!value) return null;
  if (parseRemotePath(project) && !isStoredShrunkRemoteLogo(value)) return null;
  return value;
}

/**
 * The logo a local or remote project ships (favicon, app icon), detected once per launch
 * on the owning computer (or served from the cached square PNG for remote projects) so the
 * rail does not flash its mascot first.
 */
export function detectedProjectLogo(project: string): string | null {
  if (!detectable(project)) return null;
  requestDetection(project);
  return peekDetectedProjectLogo(project);
}

export function subscribeTabGroupLogos(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(TAB_GROUP_LOGOS_CHANGED, onChange);
  return () => window.removeEventListener(TAB_GROUP_LOGOS_CHANGED, onChange);
}

/**
 * Reactive `detectedProjectLogo`: starts the detection once per launch and re-renders
 * the caller when the answer arrives. An empty project is never detected.
 */
export function useDetectedProjectLogo(project: string): string | null {
  const logo = useSyncExternalStore(
    subscribeTabGroupLogos,
    () => peekDetectedProjectLogo(project),
    () => null,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- starts logo detection on the owning machine and queues it once per launch
  useEffect(() => {
    requestDetection(project);
  }, [project]);
  return logo;
}
