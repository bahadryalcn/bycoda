import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diffLineStats } from "./checkpoint-diff-stats";
import { activeManifestDirectories } from "./manifest-index";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("diffLineStats", () => {
  it("computes exact line additions and deletions matching git numstat semantics", () => {
    expect(diffLineStats(Buffer.from("a\n"), Buffer.from("a\n"))).toEqual({
      additions: 0,
      deletions: 0,
    });
    expect(diffLineStats(Buffer.alloc(0), Buffer.from("one\ntwo\n"))).toEqual({
      additions: 2,
      deletions: 0,
    });
    expect(diffLineStats(Buffer.from("one\ntwo"), Buffer.alloc(0))).toEqual({
      additions: 0,
      deletions: 2,
    });
    // Removing a trailing newline replaces the final line, as git diff --numstat reports.
    expect(diffLineStats(Buffer.from("a\n"), Buffer.from("a"))).toEqual({
      additions: 1,
      deletions: 1,
    });
    expect(diffLineStats(Buffer.from("a\nb\nc\n"), Buffer.from("a\nx\ny\nc\n"))).toEqual({
      additions: 2,
      deletions: 1,
    });
    // Binary buffers report zero counts.
    expect(diffLineStats(Buffer.from([0x61, 0x00, 0x0a]), Buffer.from("b\n"))).toEqual({
      additions: 0,
      deletions: 0,
    });
  });

  it("returns undefined past the Myers edit-distance cap so callers fall back safely", () => {
    const a = Buffer.from(Array.from({ length: 2500 }, (_, i) => `old-${i}\n`).join(""));
    const b = Buffer.from(Array.from({ length: 2500 }, (_, i) => `new-${i}\n`).join(""));
    expect(diffLineStats(a, b)).toBeUndefined();
    expect(diffLineStats(Buffer.alloc(1 << 20, 10), Buffer.from("x"))).toBeUndefined();
  });
});

describe("activeManifestDirectories", () => {
  it("extracts top-level cwd and active while ignoring nested keys named active", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-manifest-stream-"));
    roots.push(dir);
    const file = join(dir, "manifest.json");
    await writeFile(
      file,
      JSON.stringify({
        cwd: 'C:\\work\\repo "quoted"',
        head: null,
        shared: false,
        files: {
          active: {
            before: null,
            after: { oid: "a".repeat(40), mode: "100644" },
            exact: true,
            rawAfter: "A".repeat(128 * 1024),
          },
        },
      }),
    );
    expect(await activeManifestDirectories([file])).toEqual([null]);

    await writeFile(
      file,
      JSON.stringify({
        files: { nested: { active: false, payload: "B".repeat(128 * 1024) } },
        active: { id: "turn-1", tree: "", dirty: {} },
        cwd: "/repo/after-files",
      }),
    );
    expect(await activeManifestDirectories([join(dir, "missing.json"), file])).toEqual([
      null,
      "/repo/after-files",
    ]);
  });

  it.each([
    "broken json",
    '{"cwd":"/repo",}',
    '{"cwd":"/repo","n":1e+}',
    '{"cwd":"/repo"} trailing',
    '{"cwd":"/repo","s":"\\u123"}',
    '{"cwd":"/repo"',
  ])("fails closed on malformed manifest JSON: %s", async (payload) => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-manifest-corrupt-"));
    roots.push(dir);
    const file = join(dir, "manifest.json");
    await writeFile(file, payload);
    await expect(activeManifestDirectories([file])).rejects.toMatchObject({ name: "SyntaxError" });
  });
});
