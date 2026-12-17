import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  isBundledHostUpgradeActive,
  type BundledHostStatus,
} from "../../features/connections/public/bundledHostStatus";
import { ensureLocalHost } from "../../features/connections/public/localHost";
import {
  startLocalHost,
  type LocalHostState,
} from "../../features/connections/public/localHostService";
import { errorText } from "../../shared/lib/errors";
import { elapsedSince, monotonicNow } from "../../shared/lib/time/timestamps";

export const BOOT_HOST_POLL_MS = 400;
export const BOOT_HOST_WAIT_TIMEOUT_MS = 60_000;
/** Hold the status caption back briefly so a sub-frame local probe never flashes text. */
export const BOOT_HOST_NOTICE_DELAY_MS = 150;

export type BootHostPhase = "idle" | "starting" | "updating" | "failed";

export interface BootHostWaitSnapshot {
  phase: BootHostPhase;
  error?: string;
}

export interface BootLocalHostDeps {
  isDesktop: () => boolean;
  connect: () => Promise<unknown>;
  readStatus: () => Promise<{ state: LocalHostState } | null>;
  readBundleStatus: () => Promise<BundledHostStatus | null>;
  start: () => Promise<void>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  pollMs?: number;
  timeoutMs?: number;
}

const defaultDeps: BootLocalHostDeps = {
  isDesktop: isTauri,
  connect: ensureLocalHost,
  readStatus: () => invoke<{ state: LocalHostState } | null>("local_host_status").catch(() => null),
  readBundleStatus: () =>
    invoke<BundledHostStatus | null>("local_host_bundle_status").catch(() => null),
  start: startLocalHost,
  now: monotonicNow,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

let snapshot: BootHostWaitSnapshot = { phase: "idle" };
const listeners = new Set<() => void>();
let activeControl: { retry: () => void; proceed: () => void } | null = null;

function setSnapshot(next: BootHostWaitSnapshot): void {
  if (snapshot.phase === next.phase && snapshot.error === next.error) return;
  snapshot = next;
  for (const listener of Array.from(listeners)) listener();
}

export function readBootHostWait(): BootHostWaitSnapshot {
  return snapshot;
}

export function subscribeBootHostWait(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function retryBootLocalHost(): void {
  activeControl?.retry();
}

export function continueWithoutBootLocalHost(): void {
  activeControl?.proceed();
}

export function resetBootHostWaitForTests(): void {
  activeControl = null;
  setSnapshot({ phase: "idle" });
}

function isConcurrentStartMessage(message: string): boolean {
  return (
    message.includes("already starting") ||
    message.includes("being updated") ||
    message.includes("still starting") ||
    message.includes("isolated package smoke")
  );
}

function phaseForStatus(
  state: LocalHostState,
  bundle: BundledHostStatus | null,
): "starting" | "updating" {
  if (state === "updating") {
    // Fast-starting a stopped, already-current service holds the install lock without updating.
    if (
      bundle?.state !== "upgraded" &&
      bundle?.installed &&
      bundle?.bundled &&
      bundle.installed === bundle.bundled
    ) {
      return "starting";
    }
    return "updating";
  }
  return "starting";
}

/**
 * Ensures this computer's Host is answering before workspace restoration and draft hydration run.
 * When the Host is still starting, updating or stopped (for example right after OS login or when
 * configured not to run in the background), starts it if needed and publishes the progress phase
 * for `BootLoading` instead of opening an error-filled fallback workspace.
 */
export async function ensureBootLocalHost(
  overrides: Partial<BootLocalHostDeps> = {},
): Promise<void> {
  const deps: BootLocalHostDeps = { ...defaultDeps, ...overrides };
  if (!deps.isDesktop()) return;
  const prefetchedBundle = await deps.readBundleStatus();
  const upgradingAtBoot = isBundledHostUpgradeActive(prefetchedBundle);
  if (!upgradingAtBoot) {
    try {
      await deps.connect();
      return;
    } catch {
      // Inspect lifecycle status below before deciding whether to wait or start the Host.
    }
  }

  const initialStatus = upgradingAtBoot
    ? { state: "updating" as LocalHostState }
    : await deps.readStatus();
  if (!initialStatus?.state || initialStatus.state === "absent") {
    return;
  }

  const pollMs = deps.pollMs ?? BOOT_HOST_POLL_MS;
  const timeoutMs = deps.timeoutMs ?? BOOT_HOST_WAIT_TIMEOUT_MS;

  await new Promise<void>((resolve) => {
    let settled = false;
    let attemptToken = 0;

    const finish = () => {
      if (settled) return;
      settled = true;
      activeControl = null;
      setSnapshot({ phase: "idle" });
      resolve();
    };

    const runAttempt = async (
      initialState?: LocalHostState,
      knownBundle?: BundledHostStatus | null,
    ) => {
      const token = ++attemptToken;
      const startedAt = deps.now();
      let startAttempted = false;

      let bundle = knownBundle !== undefined ? knownBundle : await deps.readBundleStatus();
      if (settled || token !== attemptToken) return;
      setSnapshot({
        phase: isBundledHostUpgradeActive(bundle)
          ? "updating"
          : phaseForStatus(initialState ?? "starting", bundle),
      });
      let firstIteration = true;

      while (!settled && token === attemptToken) {
        if (!firstIteration) {
          bundle = await deps.readBundleStatus();
          if (settled || token !== attemptToken) return;
        }
        firstIteration = false;

        if (isBundledHostUpgradeActive(bundle)) {
          // Do not connect or start boot queries against a retiring local Host while
          // the bundled upgrade is checking/applying. The loop remains bounded by timeoutMs
          // and Continue so a stalled installer can never block the app indefinitely.
          setSnapshot({ phase: "updating" });
          if (elapsedSince(startedAt, deps.now()) >= timeoutMs) {
            setSnapshot({ phase: "failed" });
            return;
          }
          await deps.sleep(pollMs);
          continue;
        }

        try {
          await deps.connect();
          finish();
          return;
        } catch {
          // Still unreachable; inspect status and start if stopped.
        }
        if (settled || token !== attemptToken) return;

        const [status, latestBundle] = await Promise.all([
          deps.readStatus(),
          deps.readBundleStatus(),
        ]);
        if (settled || token !== attemptToken) return;
        bundle = latestBundle;

        if (isBundledHostUpgradeActive(bundle)) {
          setSnapshot({ phase: "updating" });
          if (elapsedSince(startedAt, deps.now()) >= timeoutMs) {
            setSnapshot({ phase: "failed" });
            return;
          }
          await deps.sleep(pollMs);
          continue;
        }

        const state = status?.state;
        if (!state || state === "absent") {
          finish();
          return;
        }

        if (bundle?.state === "failed" && state !== "running" && state !== "starting") {
          setSnapshot({
            phase: "failed",
            error: bundle.message ?? undefined,
          });
          return;
        }

        setSnapshot({ phase: phaseForStatus(state, bundle) });

        if (state === "stopped" && !startAttempted) {
          startAttempted = true;
          try {
            await deps.start();
            if (settled || token !== attemptToken) return;
            try {
              await deps.connect();
              finish();
              return;
            } catch {
              // Fall through to bounded polling while the newly started Host finishes binding.
            }
          } catch (reason: unknown) {
            if (settled || token !== attemptToken) return;
            const message = errorText(reason);
            if (!isConcurrentStartMessage(message)) {
              try {
                await deps.connect();
                finish();
                return;
              } catch {
                if (!settled && token === attemptToken) {
                  setSnapshot({ phase: "failed", error: message });
                }
                return;
              }
            }
          }
        }

        if (elapsedSince(startedAt, deps.now()) >= timeoutMs) {
          setSnapshot({ phase: "failed" });
          return;
        }

        await deps.sleep(pollMs);
      }
    };

    activeControl = {
      retry: () => {
        if (settled) return;
        void runAttempt("starting");
      },
      proceed: finish,
    };

    void runAttempt(initialStatus.state, prefetchedBundle);
  });
}
