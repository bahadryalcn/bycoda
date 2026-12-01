import { inspectHarnessBinary } from "../../core/child";

/** Configuration failures must never fall back from a resumed conversation to a new one. */
export class OmpCompactionError extends Error {}

/** `omp --version` prints `omp/19.4.0`. */
function ompAtLeast(version: string | undefined, minimum: readonly number[]): boolean {
  const parts = version?.match(/(?:^|[\s/v])(\d+)\.(\d+)\.(\d+)(?![\w.-])/);
  if (!parts) return false;
  const found = parts.slice(1).map(Number);
  const different = found.findIndex((part, index) => part !== minimum[index]);
  return different < 0 || found[different] > minimum[different];
}

/** Earlier omp releases persist this RPC toggle into the user's global profile. */
export const supportsOmpSessionCompaction = (version: string | undefined): boolean =>
  ompAtLeast(version, [18, 2, 1]);

/**
 * The release whose source was checked: there, `--no-tools` also leaves out MCP, extensions and
 * custom tools. Older releases have the flag too, so finding it in their help proves nothing.
 */
export const supportsOmpReadOnlyText = (version: string | undefined): boolean =>
  ompAtLeast(version, [19, 4, 0]);

export async function ompSessionCompactionAvailable(): Promise<boolean> {
  try {
    return supportsOmpSessionCompaction((await inspectHarnessBinary("omp")).version);
  } catch {
    return false;
  }
}
