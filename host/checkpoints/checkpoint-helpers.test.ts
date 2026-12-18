import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diffLineStats } from "./checkpoint-diff-stats";
import { activeManifestDirectories, inspectActiveManifestFile } from "./manifest-index";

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

  it("computes large pure additions, pure deletions, and localized edits in memory without fallback", () => {
    const lineCount = 12_000; // > 256 KiB
    const largeLines = Array.from(
      { length: lineCount },
      (_, i) => `line-${String(i).padStart(6, "0")}-payload-text\n`,
    );
    const largeBuf = Buffer.from(largeLines.join(""));
    expect(largeBuf.length).toBeGreaterThan(256 * 1024);

    // Pure creation and pure deletion past MAX_INPUT_BYTES.
    expect(diffLineStats(Buffer.alloc(0), largeBuf)).toEqual({
      additions: lineCount,
      deletions: 0,
    });
    expect(diffLineStats(largeBuf, Buffer.alloc(0))).toEqual({
      additions: 0,
      deletions: lineCount,
    });

    // Localized edit inside a > 256 KiB file trims common prefix/suffix lines first.
    const edited = [...largeLines];
    edited.splice(6_000, 2, "replaced-a\n", "replaced-b\n", "added-c\n");
    expect(diffLineStats(largeBuf, Buffer.from(edited.join("")))).toEqual({
      additions: 3,
      deletions: 2,
    });

    // Edge cases with partial-line shared prefixes/suffixes and missing trailing newlines.
    expect(diffLineStats(Buffer.from("a\nb"), Buffer.from("a\nxb"))).toEqual({
      additions: 1,
      deletions: 1,
    });
    expect(diffLineStats(Buffer.from("foo\nbar\nbaz\n"), Buffer.from("xfoo\nbar\nbaz\n"))).toEqual({
      additions: 1,
      deletions: 1,
    });
    expect(diffLineStats(Buffer.from("a\nb"), Buffer.from("x\na\nb"))).toEqual({
      additions: 1,
      deletions: 0,
    });
    expect(diffLineStats(Buffer.from("a\nb\n"), Buffer.from("a\n\nb\n"))).toEqual({
      additions: 1,
      deletions: 0,
    });
    expect(diffLineStats(Buffer.from("a\nb"), Buffer.from("a\nb\nc"))).toEqual({
      additions: 2,
      deletions: 1,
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
    "",
    "   \n\t ",
    '\uFEFF{"cwd":"/repo"}',
    '{"cwd":"/repo",}',
    '{"cwd":"/repo","n":1e+}',
    '{"cwd":"/repo","n":01}',
    '{"cwd":"/repo","n":1.}',
    '{"cwd":"/repo","n":1e}',
    '{"cwd":"/repo"} trailing',
    '{"cwd":"/repo","s":"\\u123"}',
    '{"cwd":"/repo","s":"\\x20"}',
    '{"cwd":"/repo","s":"raw\x01ctrl"}',
    '{"cwd" "/repo"}',
    '{"cwd":"/repo","a":[1,]}',
    '{"cwd":"/repo"',
    "null",
    "[]",
    "123",
    '"str"',
    "true",
  ])("fails closed on malformed manifest JSON: %s", async (payload) => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-manifest-corrupt-"));
    roots.push(dir);
    const file = join(dir, "manifest.json");
    await writeFile(file, payload);
    await expect(activeManifestDirectories([file])).rejects.toMatchObject({ name: "SyntaxError" });
  });

  it("validates every byte position in long skipped strings, including controls and escapes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-manifest-payload-"));
    roots.push(dir);
    const file = join(dir, "manifest.json");
    for (let offset = 0; offset < 8; offset++) {
      const text = "a".repeat(64 + offset) + "\n" + "b".repeat(16);
      const encoded = JSON.stringify({ files: { payload: text }, active: {}, cwd: "/repo" });
      await writeFile(file, encoded);
      expect(await inspectActiveManifestFile(file)).toBe("/repo");
      await writeFile(file, encoded.replace("\\n", "\n"));
      await expect(inspectActiveManifestFile(file)).rejects.toThrow(SyntaxError);
    }
  });

  it("handles unicode escapes, UTF-8 chunk boundaries, duplicate keys, and active/cwd type rules", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-manifest-edges-"));
    roots.push(dir);
    const file = join(dir, "manifest.json");

    // Escaped top-level key names and multi-byte UTF-8 cwd split across 1-byte and 7-byte chunks.
    await writeFile(
      file,
      '{"\\u0063wd":"/repo/\\u015eehir/🚀/\\"q\\"","\\u0061ctive":{"id":"t1"},"files":{}}',
    );
    expect(await inspectActiveManifestFile(file, { chunkSize: 1 })).toBe('/repo/Şehir/🚀/"q"');
    expect(await inspectActiveManifestFile(file, { chunkSize: 7 })).toBe('/repo/Şehir/🚀/"q"');

    // Duplicate top-level keys: last wins (matching JSON.parse).
    await writeFile(file, '{"cwd":"/first","active":{"id":"t1"},"cwd":"/second","active":null}');
    expect(await activeManifestDirectories([file])).toEqual([null]);

    await writeFile(file, '{"cwd":"/first","active":null,"cwd":"/second","active":{"id":"t2"}}');
    expect(await activeManifestDirectories([file])).toEqual(["/second"]);

    // Falsy active values return null.
    for (const falsy of ["null", "false", "0", "-0.0e5", '""']) {
      await writeFile(file, `{"cwd":"/repo","active":${falsy}}`);
      expect(await activeManifestDirectories([file])).toEqual([null]);
    }

    // Truthy non-object active or invalid/missing cwd for active object fails closed.
    for (const invalid of [
      '{"cwd":"/repo","active":true}',
      '{"cwd":"/repo","active":1}',
      '{"cwd":"/repo","active":"yes"}',
      '{"cwd":"","active":{"id":"t1"}}',
      '{"cwd":"/ok","cwd":123,"active":{"id":"t1"}}',
      '{"active":{"id":"t1"}}',
    ]) {
      await writeFile(file, invalid);
      await expect(activeManifestDirectories([file])).rejects.toMatchObject({
        name: "SyntaxError",
      });
    }

    // Excessive nesting fails closed without overflowing the JS call stack.
    await writeFile(file, "[".repeat(5000) + "]".repeat(5000));
    await expect(activeManifestDirectories([file])).rejects.toMatchObject({ name: "SyntaxError" });
  });

  it("streams multi-megabyte manifests without materializing base64 payloads", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-manifest-big-"));
    roots.push(dir);
    const file = join(dir, "manifest.json");
    const payload = "A".repeat(12 * 1024 * 1024);
    await writeFile(
      file,
      `{"files":{"big":{"rawAfter":"${payload}"}},"active":{"id":"t1"},"cwd":"/repo/big"}`,
    );
    expect(await activeManifestDirectories([file])).toEqual(["/repo/big"]);
  });
});
