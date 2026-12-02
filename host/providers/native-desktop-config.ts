import { dirname, join } from "node:path";
import { writeFileAtomic } from "../storage/atomic-write";

/** Disable just the provider's desktop input, keeping its other native tools and owner config. */
export async function withoutNativeComputerUse(
  provider: "codex" | "omp",
  args: string[],
  artifactDirectory: string,
): Promise<string[]> {
  if (provider === "codex") return ["-c", "features.computer_use=false", ...args];
  const overlay = join(dirname(artifactDirectory), "provider-config", "omp-desktop.yml");
  await writeFileAtomic(overlay, "computer:\n  enabled: false\n");
  return [...args, `--config=${overlay}`];
}
