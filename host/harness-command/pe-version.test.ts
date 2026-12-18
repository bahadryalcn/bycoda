import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readWindowsPeProviderVersion } from "./pe-version";
import { buildSyntheticPe } from "./pe-version.test-support";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("readWindowsPeProviderVersion", () => {
  it("reads verified Claude Code and omp versions from PE RT_VERSION without spawning", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-pe-ver-"));
    dirs.push(dir);
    const claudeExe = join(dir, "claude.exe");
    const ompExe = join(dir, "omp.exe");
    await writeFile(
      claudeExe,
      buildSyntheticPe({
        productName: "Claude Code",
        productVersion: "2.1.352.0",
        fixedVersion: [2, 1, 352, 0],
      }),
    );
    await writeFile(
      ompExe,
      buildSyntheticPe({
        productName: "omp",
        productVersion: "19.5.1.0",
        fixedVersion: [19, 5, 1, 0],
      }),
    );

    await expect(readWindowsPeProviderVersion("claude", claudeExe)).resolves.toBe(
      "2.1.352 (Claude Code)",
    );
    await expect(readWindowsPeProviderVersion("omp", ompExe)).resolves.toBe("omp/19.5.1");
    await expect(readWindowsPeProviderVersion("codex", claudeExe)).resolves.toBeUndefined();
  });

  it("rejects spoofed ProductName, non-zero build numbers, and non-PE files so callers fall back to --version", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-pe-reject-"));
    dirs.push(dir);
    const wrongName = join(dir, "claude.exe");
    const nonZeroBuild = join(dir, "claude-build.exe");
    const plainText = join(dir, "plain.exe");
    await writeFile(
      wrongName,
      buildSyntheticPe({
        productName: "Not Claude",
        productVersion: "2.1.352.0",
        fixedVersion: [2, 1, 352, 0],
      }),
    );
    await writeFile(
      nonZeroBuild,
      buildSyntheticPe({
        productName: "Claude Code",
        productVersion: "2.1.352.7",
        fixedVersion: [2, 1, 352, 7],
      }),
    );
    await writeFile(plainText, "not-a-pe-binary");

    await expect(readWindowsPeProviderVersion("claude", wrongName)).resolves.toBeUndefined();
    await expect(readWindowsPeProviderVersion("claude", nonZeroBuild)).resolves.toBeUndefined();
    await expect(readWindowsPeProviderVersion("claude", plainText)).resolves.toBeUndefined();
    await expect(
      readWindowsPeProviderVersion("claude", join(dir, "claude.cmd")),
    ).resolves.toBeUndefined();
  });
});
