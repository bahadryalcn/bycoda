import { readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/** A screenshot nothing references is kept this long, so a capture in flight is never swept. */
const ORPHAN_GRACE_MS = 60 * 60 * 1000;
/**
 * Largest screenshot sent to the owner; its base64 form still fits one Host message.
 * shortcut: a larger capture is not shown; upgrade by sending it through the bulk transfer path.
 */
export const NEEDS_HUMAN_SCREENSHOT_SEND_BYTES = 600 * 1024;
const SCREENSHOT_FILE = /^([0-9a-f-]{36})\.jpg$/i;

let socialDirectory: string | undefined;
let referencedProvider: (() => Promise<Set<string>>) | undefined;

/** The Host sets the social data directory once at startup; the queue deletes screenshots under it. */
export function configureNeedsHumanScreenshots(
  directory: string | undefined,
  referencedIds?: () => Promise<Set<string>>,
): void {
  socialDirectory = directory;
  referencedProvider = referencedIds;
}

/** Sweeps with the Host's configured directory and open-item ids; a no-op before configuration. */
export async function sweepConfiguredNeedsHumanScreenshots(
  now: number = Date.now(),
): Promise<void> {
  if (!socialDirectory || !referencedProvider) return;
  await sweepNeedsHumanScreenshots(await referencedProvider(), now);
}

function folder(directory: string): string {
  return join(directory, "needs-human");
}

/** The screenshot as base64 JPEG; undefined when it is gone, not one of ours or too large to send. */
export async function readNeedsHumanScreenshot(
  screenshotId: string | undefined,
  directory: string | undefined = socialDirectory,
): Promise<string | undefined> {
  if (!directory || !screenshotId || !SCREENSHOT_FILE.test(`${screenshotId}.jpg`)) return undefined;
  const bytes = await readFile(join(folder(directory), `${screenshotId}.jpg`)).catch(
    () => undefined,
  );
  if (!bytes?.length || bytes.length > NEEDS_HUMAN_SCREENSHOT_SEND_BYTES) return undefined;
  return bytes.toString("base64");
}

/** Removes one screenshot. A missing file or an id that is not one of ours is ignored. */
export async function deleteNeedsHumanScreenshot(
  screenshotId: string | undefined,
  directory: string | undefined = socialDirectory,
): Promise<void> {
  if (!directory || !screenshotId || !SCREENSHOT_FILE.test(`${screenshotId}.jpg`)) return;
  await rm(join(folder(directory), `${screenshotId}.jpg`), { force: true }).catch(() => undefined);
}

/**
 * Removes screenshots no open item references and that are older than the grace period. Covers
 * captures from detections that never opened an item and files left by an earlier Host run.
 */
export async function sweepNeedsHumanScreenshots(
  referenced: ReadonlySet<string>,
  now: number,
  directory: string | undefined = socialDirectory,
): Promise<void> {
  if (!directory) return;
  const names = await readdir(folder(directory)).catch(() => [] as string[]);
  for (const name of names) {
    const id = SCREENSHOT_FILE.exec(name)?.[1];
    if (!id || referenced.has(id)) continue;
    const info = await stat(join(folder(directory), name)).catch(() => undefined);
    if (info && now - info.mtimeMs > ORPHAN_GRACE_MS)
      await rm(join(folder(directory), name), { force: true }).catch(() => undefined);
  }
}
