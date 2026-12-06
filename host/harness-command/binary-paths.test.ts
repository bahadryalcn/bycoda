import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderBinaryPaths } from "./binary-paths";
import { readProviderBinaryOverrides } from "../providers/provider-binary";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function hostDir(contents?: string) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-binary-paths-"));
  dirs.push(dir);
  if (contents !== undefined) writeFileSync(join(dir, "provider-binaries.json"), contents);
  return dir;
}

describe("provider binary overrides", () => {
  it("reads a missing file as no overrides", async () => {
    await expect(readProviderBinaryOverrides(hostDir())).resolves.toEqual({});
  });

  it("refuses a hand-written file that does not parse instead of reading it as empty", async () => {
    // `\U` is not a JSON escape: the natural way to write a Windows path.
    const written = '{"codex": "C:\\tools\\codex.exe", "claude": "C:\\Users\\me\\claude.exe"}';
    const dir = hostDir(written);
    await expect(readProviderBinaryOverrides(dir)).rejects.toThrow(/provider-binaries\.json/);
    const paths = new ProviderBinaryPaths(dir, () => ({}));
    await expect(paths.read()).rejects.toThrow(/not a valid JSON object/);
    await expect(paths.save("grok", null)).rejects.toThrow(/not a valid JSON object/);
    expect(readFileSync(join(dir, "provider-binaries.json"), "utf8")).toBe(written);
  });

  it("keeps entries this Host does not know when a save rewrites the file", async () => {
    const dir = hostDir(JSON.stringify({ codex: "/opt/codex", future: "/opt/future" }));
    const result = await new ProviderBinaryPaths(dir, () => ({})).save("codex", null);
    expect(result.saved).toEqual({});
    expect(JSON.parse(readFileSync(join(dir, "provider-binaries.json"), "utf8"))).toEqual({
      future: "/opt/future",
    });
  });
});
