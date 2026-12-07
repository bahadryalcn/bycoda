import { join } from "node:path";
import type {
  HarnessBinaryPaths,
  HarnessBinaryPathsResult,
  HarnessBinaryProvider,
} from "../../src/shared/model/host-contracts/harness-command";
import {
  configuredBinary,
  readProviderBinaryFile,
  readProviderBinaryOverrides,
} from "../providers/provider-binary";
import { writeFileAtomic } from "../storage/atomic-write";

/**
 * The Host's provider binary overrides (`<host dir>/provider-binaries.json`). A saved override
 * reaches running providers when the Host restarts, so `active` and `saved` can differ.
 */
export class ProviderBinaryPaths {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly directory: string,
    private readonly active: () => HarnessBinaryPaths,
  ) {}

  async read(): Promise<HarnessBinaryPathsResult> {
    return {
      saved: (await readProviderBinaryOverrides(this.directory)) as HarnessBinaryPaths,
      active: { ...this.active() },
    };
  }

  /** Validates like a configured binary, then stores or (null) clears the override. */
  save(provider: HarnessBinaryProvider, path: string | null): Promise<HarnessBinaryPathsResult> {
    const work = this.queue.then(async () => {
      // A file that does not parse throws here, so a save never replaces the owner's entries;
      // entries this Host does not know are written back unchanged.
      const file = await readProviderBinaryFile(this.directory);
      const value = path?.trim();
      if (value) {
        await configuredBinary(provider, value, true);
        file[provider] = value;
      } else delete file[provider];
      await writeFileAtomic(
        join(this.directory, "provider-binaries.json"),
        `${JSON.stringify(file, null, 2)}\n`,
      );
      return {
        saved: (await readProviderBinaryOverrides(this.directory)) as HarnessBinaryPaths,
        active: { ...this.active() },
      };
    });
    // Later saves still run after a failed one.
    this.queue = work.catch(() => undefined);
    return work;
  }
}
