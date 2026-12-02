import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLoadingPolicy, writeLoadingPolicy } from "./load-policy";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-policy-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const corrupt = (dir: string, text: string) => {
  mkdirSync(join(dir, "mcp-hub"), { recursive: true });
  writeFileSync(join(dir, "mcp-hub", "loading.json"), text);
};

describe("MCP loading policy", () => {
  it("defaults to on demand when missing", async () => {
    expect(await readLoadingPolicy(tempDir())).toEqual({
      version: 1,
      mode: "onDemand",
      direct: [],
      revision: 0,
    });
  });

  it("round-trips a written policy and dedupes direct names", async () => {
    const dir = tempDir();
    await writeLoadingPolicy(dir, { version: 1, mode: "always", direct: ["a", "a", "b"] });
    expect(await readLoadingPolicy(dir)).toEqual({
      version: 1,
      mode: "always",
      direct: ["a", "b"],
      revision: 1,
    });
  });

  it("rejects an invalid policy", async () => {
    await expect(
      writeLoadingPolicy(tempDir(), { version: 1, mode: "onDemand", direct: ["../x"] }),
    ).rejects.toThrow();
  });

  it("rejects a second concurrent save from the same Settings revision", async () => {
    const dir = tempDir();
    const current = await readLoadingPolicy(dir);
    const results = await Promise.allSettled([
      writeLoadingPolicy(dir, { ...current, direct: ["one"] }, current.revision),
      writeLoadingPolicy(dir, { ...current, direct: ["two"] }, current.revision),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { message: expect.stringContaining("changed") },
    });
  });

  it("loads on demand with a corrupt flag and refuses writes until repaired", async () => {
    const dir = tempDir();
    corrupt(dir, "{nope");
    expect(await readLoadingPolicy(dir)).toMatchObject({ mode: "onDemand", corrupt: true });
    await expect(
      writeLoadingPolicy(dir, { version: 1, mode: "always", direct: [] }),
    ).rejects.toThrow(/corrupt/);
    expect(readFileSync(join(dir, "mcp-hub", "loading.json"), "utf8")).toBe("{nope");
    await writeLoadingPolicy(dir, { version: 1, mode: "always", direct: [] }, undefined, {
      repair: true,
    });
    expect(await readLoadingPolicy(dir)).toMatchObject({ mode: "always" });
  });

  it("treats a schema-invalid file as corrupt", async () => {
    const dir = tempDir();
    corrupt(dir, JSON.stringify({ version: 2, mode: "always", direct: [] }));
    expect((await readLoadingPolicy(dir)).corrupt).toBe(true);
  });
});
