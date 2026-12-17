import { errorText } from "../../../shared/lib/errors";
import { forEachConcurrent } from "../../../shared/lib/concurrent";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { hostCommand } from "../../../platform/tauri/hostCommand";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { HarnessId } from "../../sessions/model/session";
import {
  compareSemver,
  parseOpenCodeVersion,
} from "../../../integrations/harness/providers/opencode/opencodeProtocol";

/**
 * Harnesses with an npm version feed and a self-updater Bycoda can run.
 */
export const UPDATABLE_HARNESSES: ReadonlySet<HarnessId> = new Set([
  "claude",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
]);

export type HarnessUpdate = {
  harness: HarnessId;
  installed: string;
  latest: string;
};

export type HarnessVersionCheck =
  | (HarnessUpdate & { status: "current" })
  | (HarnessUpdate & { status: "behind" })
  | { harness: HarnessId; status: "unknown"; error: string };

export type HarnessUpdateDeps = {
  /** Installed harnesses to check. */
  harnesses: HarnessId[];
  installedVersion: (harness: HarnessId) => Promise<string | undefined>;
  latestVersion: (harness: HarnessId, installed: string) => Promise<string>;
  /** At launch only one CLI runs at a time. Network lookups can still overlap. */
  serialInspections?: boolean;
};

/** Every window keeps its own model catalog, so each has to hear about it. */
const HARNESS_UPDATED_EVENT = "harness-updated";
const updateEventSource = crypto.randomUUID();

type HarnessUpdatedEvent = {
  harness: HarnessId;
  source: string;
};

export function announceHarnessUpdated(harness: HarnessId): Promise<void> {
  return emit(HARNESS_UPDATED_EVENT, { harness, source: updateEventSource });
}

export function onHarnessUpdated(handler: (harness: HarnessId) => void): Promise<UnlistenFn> {
  return listen<HarnessUpdatedEvent>(HARNESS_UPDATED_EVENT, (event) => {
    // The sender awaited its local refresh before announcing the update.
    if (event.payload.source === updateEventSource) return;
    handler(event.payload.harness);
  });
}

export function claimLaunchHarnessUpdateCheck(): Promise<boolean> {
  return hostCommand<boolean>("update.claimLaunchCheck", {});
}

export function fetchLatestHarnessVersion(harness: HarnessId, installed?: string): Promise<string> {
  return hostCommand<string>("update.latestVersion", {
    provider: harness,
    ...(installed ? { installedVersion: installed } : {}),
  });
}

/** Cursor names a build by date and commit, such as `2026.09.28-64d2043`. */
const CURSOR_BUILD = /\d{4}\.\d{2}\.\d{2}-[0-9a-f]+/;

/**
 * The version to compare and display. Cursor keeps its full build, because
 * two builds can share a date.
 */
export function parseHarnessVersion(harness: HarnessId, output: string): string | null {
  if (harness === "cursor") {
    const build = output.match(CURSOR_BUILD)?.[0];
    if (build) return build;
  }
  return parseOpenCodeVersion(output);
}

/**
 * True when `installed` is older than `latest`. A Cursor build from the same
 * day as the feed but with another commit is behind, since the feed names
 * the newest build. Commit hashes have no order, so this is the only way to
 * tell.
 */
export function isHarnessVersionBehind(
  harness: HarnessId,
  installed: string,
  latest: string,
): boolean {
  const order = compareSemver(latest, installed);
  if (order !== 0) return order > 0;
  return harness === "cursor" && installed !== latest;
}

/** One installed-version or release-feed lookup may not outlive this, or its provider's row would check forever. */
const VERSION_LOOKUP_TIMEOUT_MS = 30_000;

/** Bound concurrent CLI `--version` and release-feed checks so bulk checks never flood Windows process creation. */
const VERSION_CHECK_CONCURRENCY = 2;

/**
 * Compares each harness with its newest release. A failed lookup, or one past its deadline,
 * becomes an "unknown" entry for that harness instead of failing the whole check.
 * Installed builds newer than the feed, such as a dev channel, count as
 * current.
 */
export async function checkHarnessVersions({
  harnesses,
  installedVersion,
  latestVersion,
  serialInspections,
}: HarnessUpdateDeps): Promise<HarnessVersionCheck[]> {
  const targets = harnesses.filter((harness) => UPDATABLE_HARNESSES.has(harness));
  const results = Array.from<HarnessVersionCheck>({ length: targets.length });
  let previousInspection = Promise.resolve();
  await forEachConcurrent(targets, VERSION_CHECK_CONCURRENCY, async (harness, index) => {
    try {
      const inspect = () =>
        withTimeout(
          installedVersion(harness),
          VERSION_LOOKUP_TIMEOUT_MS,
          `${harness} version check`,
        );
      // Release the CLI slot before waiting for the registry, including on probe failure.
      const inspection = serialInspections ? previousInspection.then(inspect) : inspect();
      if (serialInspections)
        previousInspection = inspection.then(
          () => {},
          () => {},
        );
      const installedOutput = await inspection;
      const installed = parseHarnessVersion(harness, installedOutput ?? "");
      if (!installed) {
        results[index] = {
          harness,
          status: "unknown",
          error: "The CLI reported no version.",
        };
        return;
      }
      // Include the installed version for native updater planning. OpenCode
      // V1 may be offered V2 through the supported major migration.
      const latestOutput = await withTimeout(
        latestVersion(harness, installed),
        VERSION_LOOKUP_TIMEOUT_MS,
        `${harness} release lookup`,
      );
      const latest = parseHarnessVersion(harness, latestOutput);
      if (!latest) {
        results[index] = {
          harness,
          status: "unknown",
          error: "The release feed returned no version.",
        };
        return;
      }
      const status = isHarnessVersionBehind(harness, installed, latest) ? "behind" : "current";
      results[index] = { harness, status, installed, latest };
    } catch (error) {
      results[index] = {
        harness,
        status: "unknown",
        error: errorText(error),
      };
    }
  });
  return results;
}

/** Only the harnesses behind their newest release. */
export function pendingHarnessUpdates(checks: HarnessVersionCheck[]): HarnessUpdate[] {
  return checks.flatMap((check) =>
    check.status === "behind"
      ? [
          {
            harness: check.harness,
            installed: check.installed,
            latest: check.latest,
          },
        ]
      : [],
  );
}

/**
 * This runs unprompted at launch, so a failed lookup drops that harness
 * silently. Nothing is remembered between launches: a harness still behind
 * is offered again, at whatever release is newest by then.
 */
export async function findHarnessUpdates(deps: HarnessUpdateDeps): Promise<HarnessUpdate[]> {
  return pendingHarnessUpdates(await checkHarnessVersions(deps));
}
