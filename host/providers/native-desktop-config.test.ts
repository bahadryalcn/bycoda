import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withoutNativeComputerUse } from "./native-desktop-config";

it("removes native computer use without changing other provider launch settings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-native-desktop-config-"));
  const artifactDirectory = join(dir, "attachments");
  try {
    expect(await withoutNativeComputerUse("codex", ["app-server"], artifactDirectory)).toEqual([
      "-c",
      "features.computer_use=false",
      "app-server",
    ]);
    const omp = ["--mode", "rpc", "--config=owner.yml"];
    const result = await withoutNativeComputerUse("omp", omp, artifactDirectory);
    const overlay = join(dir, "provider-config", "omp-desktop.yml");
    expect(result).toEqual([...omp, `--config=${overlay}`]);
    expect(await readFile(overlay, "utf8")).toBe("computer:\n  enabled: false\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
