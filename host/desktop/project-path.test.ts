import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizeProjectPath,
  resetProjectPathCache,
  sameProjectPath,
  warmProjectPaths,
} from "./project-path";

const folders: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function retargetable() {
  const folder = mkdtempSync(join(tmpdir(), "bycoda-project-path-"));
  folders.push(folder);
  const a = join(folder, "a"),
    b = join(folder, "b"),
    alias = join(folder, "alias");
  mkdirSync(a);
  mkdirSync(b);
  const link = (target: string) =>
    symlinkSync(target, alias, process.platform === "win32" ? "junction" : "dir");
  link(a);
  return { a, b, alias, link };
}

describe("normalizeProjectPath", () => {
  it("warms real folder identities and respects cache resets during a cold batch", async () => {
    const { a, b, alias, link } = retargetable();
    await warmProjectPaths([alias, alias, a], process.platform);
    unlinkSync(alias);
    link(b);
    expect(sameProjectPath(alias, a)).toBe(true);
    resetProjectPathCache();
    const pending = warmProjectPaths([alias], process.platform);
    resetProjectPathCache();
    await pending;
    unlinkSync(alias);
    link(a);
    expect(sameProjectPath(alias, a)).toBe(true);
  });

  it("refreshes an expired path off the event loop and serves the known value meanwhile", async () => {
    const { a, b, alias, link } = retargetable();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    expect(normalizeProjectPath(alias)).toBe(normalizeProjectPath(a));
    unlinkSync(alias);
    link(b);
    clock.mockReturnValue(now + 6_000);
    // A synchronous realpath here would block every Host request; the expired
    // value is returned and one asynchronous refresh is started instead.
    expect(normalizeProjectPath(alias)).toBe(normalizeProjectPath(a));
    await vi.waitFor(() => expect(normalizeProjectPath(alias)).toBe(normalizeProjectPath(b)));
  });

  it("keeps a working set larger than the old 512-entry cache so a list pass never re-resolves", () => {
    const { a, b, alias, link } = retargetable();
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const first = normalizeProjectPath(alias);
    expect(first).toBe(normalizeProjectPath(a));
    for (let i = 0; i < 1_200; i++)
      normalizeProjectPath(join(tmpdir(), `bycoda-project-path-working-set-${i}`));
    unlinkSync(alias);
    link(b);
    // Still inside the TTL: an evicted entry would be resolved again, now to b.
    expect(normalizeProjectPath(alias)).toBe(first);
  });

  it("resolves a retargeted junction afresh after the cache is reset", () => {
    const { a, b, alias, link } = retargetable();
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    expect(normalizeProjectPath(alias)).toBe(normalizeProjectPath(a));
    unlinkSync(alias);
    link(b);
    expect(normalizeProjectPath(alias)).toBe(normalizeProjectPath(a));
    resetProjectPathCache();
    expect(normalizeProjectPath(alias)).toBe(normalizeProjectPath(b));
  });

  it("compares a missing folder as written", () => {
    const missingPosix = "/bycoda-project-path-missing/Proj/";
    expect(normalizeProjectPath(missingPosix, "linux")).toBe("/bycoda-project-path-missing/Proj");
    // There a backslash is part of a name, not a separator.
    expect(normalizeProjectPath("/bycoda-project-path-missing/a\\b", "linux")).toBe(
      "/bycoda-project-path-missing/a\\b",
    );
    for (const prefix of ["\\\\?\\", "//?/"])
      expect(
        normalizeProjectPath(`${prefix}G:\\bycoda-project-path-missing\\Proj\\`, "linux"),
      ).toBe("g:/bycoda-project-path-missing/proj");
  });
});

describe("sameProjectPath", () => {
  it("matches equal spellings without a filesystem lookup and differing ones by identity", () => {
    const { a, alias } = retargetable();
    expect(sameProjectPath("Z:/never/resolved", "Z:/never/resolved")).toBe(true);
    expect(sameProjectPath(alias, a)).toBe(true);
    expect(sameProjectPath(alias, join(a, "..", "b"))).toBe(false);
  });
});
