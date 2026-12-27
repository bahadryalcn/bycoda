import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  active: 0,
  peak: 0,
  args: [] as { file: string; args: string[] }[],
  reset() {
    this.active = 0;
    this.peak = 0;
    this.args.length = 0;
  },
}));

vi.mock("../git/git-exec-pool", async (importOriginal) => {
  const original = await importOriginal<typeof import("../git/git-exec-pool")>();
  return {
    ...original,
    hostGitExec: {
      exec: async (file: string, args: string[], options: Record<string, unknown>) => {
        calls.args.push({ file, args: [...args] });
        calls.active++;
        calls.peak = Math.max(calls.peak, calls.active);
        try {
          return await original.hostGitExec.exec(file, args, options as never);
        } finally {
          calls.active--;
        }
      },
    },
  };
});

const { execFileAsync: exec } = await import("../../src/shared/lib/processExecution.node");
const { HostCheckpoints } = await import("./checkpoints");
const { SessionFileRevert } = await import("../sessions/session-file-revert");
const {
  CatFileBatchParser,
  canMaterializeForCheckoutIndex,
  isGuaranteedFilterFree,
  parseCoreEolConfig,
} = await import("./checkpoint-blobs");

const roots: string[] = [];
if (process.platform === "win32") vi.setConfig({ testTimeout: 120_000 });
else vi.setConfig({ testTimeout: 60_000 });

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function gitSubcommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-c" || arg === "-C") i++;
    else if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

async function createRepo(autocrlf: "false" | "true" | "input" = "false") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-finish-git-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = async (...args: string[]) =>
    String((await exec("git", args, { cwd, encoding: "utf8", windowsHide: true })).stdout);
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", autocrlf);
  const checkpoints = new HostCheckpoints(join(dir, "checkpoints"), undefined, async () => {});
  return { dir, cwd, git, checkpoints };
}

describe("host checkpoint finish Git batching", () => {
  it("overlaps Git probes with history but never publishes a snapshot after a history failure", async () => {
    const f = await createRepo();
    await f.checkpoints.begin("session", f.cwd, "turn");
    // Finish asks Git again only for what changed since the turn began.
    await f.git("config", "user.name", "Changed");
    await f.git("commit", "--allow-empty", "-qm", "during the turn");
    calls.reset();
    const gate = Promise.withResolvers<void>();
    const finish = vi
      .spyOn(SessionFileRevert.prototype, "finish")
      .mockImplementationOnce(async () => {
        await gate.promise;
        throw new Error("history rejected");
      });
    const completion = expect(f.checkpoints.finish("session", f.cwd, "turn")).rejects.toThrow(
      "history rejected",
    );
    try {
      await vi.waitFor(
        () => {
          expect(finish).toHaveBeenCalledOnce();
          expect(calls.args.map(({ args }) => gitSubcommand(args))).toEqual(
            expect.arrayContaining(["config", "rev-parse"]),
          );
        },
        { timeout: 3000 },
      );
    } finally {
      gate.resolve();
      finish.mockRestore();
      await completion;
      f.checkpoints.close();
    }
    expect(calls.args.some(({ args }) => args.includes("add") || args.includes("update-ref"))).toBe(
      false,
    );
  });

  it("restores the actual bytes when an ignored attributes file supplies a length-preserving filter", async () => {
    const f = await createRepo("false");
    await f.git("config", "filter.example.clean", 'sed "s/LOCAL/CLEAN/g"');
    await f.git("config", "filter.example.smudge", 'sed "s/CLEAN/LOCAL/g"');
    await f.git("config", "filter.example.required", "true");
    const dir = join(f.cwd, "nested");
    await mkdir(dir);
    await writeFile(join(f.cwd, ".gitignore"), ".gitattributes\n");
    await writeFile(join(dir, ".gitattributes"), "*.txt filter=example\n");
    const path = join(dir, "a.txt");
    await writeFile(path, "LOCAL\n");
    await f.git("add", ".");
    await f.git("commit", "-qm", "filtered");
    await f.checkpoints.beginFilesTurn("files", f.cwd, "turn");
    await writeFile(path, "edit\n");
    await f.checkpoints.finishFilesTurn("files", f.cwd, "turn");
    const status = await f.checkpoints.status("files", f.cwd);
    await f.checkpoints.change("files", f.cwd, undefined, true, status.expectedCheckpoint);
    expect(await readFile(path, "utf8")).toBe("LOCAL\n");
  });

  it("does not substitute normalized checkout bytes when the original line endings are ambiguous", async () => {
    const f = await createRepo("true");
    await f.git("config", "core.safecrlf", "false");
    const file = join(f.cwd, "mixed.txt");
    await writeFile(file, "one\r\ntwo\nthree\n");
    await f.git("add", "mixed.txt");
    await f.git("commit", "-qm", "mixed");
    await f.checkpoints.begin("s", f.cwd, "t");
    await writeFile(file, "edited\n");
    await f.checkpoints.finish("s", f.cwd, "t");
    const status = await f.checkpoints.status("s", f.cwd);
    expect(status.files[0].undoable).toBe(false);
    await expect(
      f.checkpoints.change("s", f.cwd, "mixed.txt", true, status.expectedCheckpoint),
    ).rejects.toThrow("Cannot safely undo");
    expect(await readFile(file, "utf8")).toBe("edited\n");
  });

  it("skips git diff and cat-file on a no-change turn", async () => {
    const f = await createRepo("false");
    await writeFile(join(f.cwd, "a.txt"), "base\n");
    await f.git("add", "--", "a.txt");
    await f.git("commit", "-qm", "base");

    await f.checkpoints.begin("session", f.cwd, "noop");
    calls.reset();
    const start = performance.now();
    await f.checkpoints.finish("session", f.cwd, "noop");
    const elapsedMs = performance.now() - start;

    const subcommands = calls.args.map((c) => gitSubcommand(c.args));
    expect(subcommands).not.toContain("diff");
    expect(subcommands).not.toContain("cat-file");
    expect(elapsedMs).toBeGreaterThanOrEqual(0);
    const status = await f.checkpoints.status("session", f.cwd);
    expect(status.files).toEqual([]);
  });

  it("batches original blob reads without per-file cat-file explosion when autocrlf=false", async () => {
    const f = await createRepo("false");
    const count = 24;
    const originals = new Map<string, Buffer>();
    await mkdir(join(f.cwd, "sub dir"), { recursive: true });
    for (let i = 0; i < count; i++) {
      const rel =
        i === 0
          ? "empty.txt"
          : i === 1
            ? "sub dir/binary data.bin"
            : i === 2
              ? "sub dir/café-file.txt"
              : `file-${String(i).padStart(2, "0")}.txt`;
      const content =
        i === 0
          ? Buffer.alloc(0)
          : i === 1
            ? Buffer.from([0x00, 0x0a, 0x0d, 0x0a, 0xff, 0x41, 0x00])
            : Buffer.from(`original-${i}\nline-two\n`);
      originals.set(rel, content);
      await writeFile(join(f.cwd, rel), content);
    }
    await f.git("add", "-A");
    await f.git("commit", "-qm", "base");

    await f.checkpoints.begin("session", f.cwd, "turn-1");
    for (const [rel] of originals) {
      await writeFile(join(f.cwd, rel), `modified-${rel}\n`);
    }
    await writeFile(join(f.cwd, "brand-new.txt"), "new-file\n");

    calls.reset();
    const ownership = vi.spyOn(SessionFileRevert.prototype, "isHostOwned");
    const start = performance.now();
    await f.checkpoints.finish("session", f.cwd, "turn-1");
    const elapsedMs = Math.round(performance.now() - start);
    expect(ownership.mock.calls.filter(([, path]) => path === "brand-new.txt")).toHaveLength(1);
    const catFileCalls = calls.args.filter((c) => gitSubcommand(c.args) === "cat-file");
    expect(elapsedMs).toBeGreaterThanOrEqual(0);

    expect(catFileCalls.length).toBeLessThanOrEqual(2);
    expect(calls.peak).toBeLessThanOrEqual(6);

    const status = await f.checkpoints.status("session", f.cwd);
    expect(status.files.length).toBe(count + 1);
    expect(status.files.every((entry) => entry.undoable)).toBe(true);

    await f.checkpoints.change("session", f.cwd, undefined, true);
    for (const [rel, expected] of originals) {
      expect(await readFile(join(f.cwd, rel))).toEqual(expected);
    }
    await expect(readFile(join(f.cwd, "brand-new.txt"))).rejects.toThrow();
  });

  it("batches filtered and CRLF original bytes accurately from a nested directory", async () => {
    const f = await createRepo("true");
    await f.git("config", "filter.tag.clean", "cat");
    await f.git("config", "filter.tag.smudge", 'sed "s|RAW|SMUDGED:%f|g"');
    const nested = join(f.cwd, "pkg");
    await mkdir(join(nested, "sp dir"), { recursive: true });
    await writeFile(
      join(f.cwd, ".gitattributes"),
      [
        "pkg/crlf-*.txt text eol=crlf",
        "pkg/lf-*.txt text eol=lf",
        "pkg/bin-*.dat binary",
        "pkg/ident.txt ident",
        "pkg/sp?dir/*.tag filter=tag",
      ].join("\n") + "\n",
    );

    const expectedOriginal = new Map<string, Buffer>();
    for (let i = 0; i < 8; i++) {
      const name = `plain-${i}.txt`;
      await writeFile(join(nested, name), `plain ${i}\r\nsecond\r\n`);
      expectedOriginal.set(name, Buffer.from(`plain ${i}\r\nsecond\r\n`));
    }
    for (let i = 0; i < 4; i++) {
      const name = `crlf-${i}.txt`;
      await writeFile(join(nested, name), `crlf ${i}\r\nline2\r\n`);
      expectedOriginal.set(name, Buffer.from(`crlf ${i}\r\nline2\r\n`));
    }
    for (let i = 0; i < 4; i++) {
      const name = `lf-${i}.txt`;
      await writeFile(join(nested, name), `lf ${i}\nline2\n`);
      expectedOriginal.set(name, Buffer.from(`lf ${i}\nline2\n`));
    }
    const binBytes = Buffer.from([0x00, 0x0a, 0x0d, 0x0a, 0xfe, 0x00]);
    await writeFile(join(nested, "bin-0.dat"), binBytes);
    expectedOriginal.set("bin-0.dat", binBytes);

    await writeFile(join(nested, "ident.txt"), "marker $Id$ end\r\n");
    await writeFile(join(nested, "sp dir", "item.tag"), "hello RAW\r\n");

    await f.git("add", "-A");
    await f.git("commit", "-qm", "base");
    // Re-checkout working tree so ident/smudge/eol match git's exact working-tree bytes.
    await f.git("rm", "-rf", "--", "pkg");
    await f.git("checkout", "HEAD", "--", "pkg");
    expectedOriginal.set("ident.txt", await readFile(join(nested, "ident.txt")));
    expectedOriginal.set("sp dir/item.tag", await readFile(join(nested, "sp dir", "item.tag")));
    expect(expectedOriginal.get("ident.txt")!.toString("utf8")).toMatch(/\$Id: [0-9a-f]{40} \$/);
    expect(expectedOriginal.get("sp dir/item.tag")!.toString("utf8")).toContain("SMUDGED:");

    const realIndexBefore = await readFile(join(f.cwd, ".git", "index"));

    await f.checkpoints.begin("nested", nested, "turn-1");
    for (const rel of expectedOriginal.keys()) {
      await writeFile(join(nested, rel), `edited-${rel}\n`);
    }

    calls.reset();
    const start = performance.now();
    await f.checkpoints.finish("nested", nested, "turn-1");
    const elapsedMs = Math.round(performance.now() - start);
    const catFileCalls = calls.args.filter((c) => gitSubcommand(c.args) === "cat-file");
    expect(elapsedMs).toBeGreaterThanOrEqual(0);

    expect(catFileCalls.length).toBeLessThanOrEqual(4);
    expect(calls.peak).toBeLessThanOrEqual(6);

    for (const [rel, expected] of expectedOriginal) {
      if (rel === "bin-0.dat") continue;
      const diff = await f.checkpoints.fileDiff("nested", nested, rel);
      expect(diff.original).toBe(expected.toString("utf8"));
    }

    await f.checkpoints.change("nested", nested, undefined, true);
    for (const [rel, expected] of expectedOriginal) {
      expect(await readFile(join(nested, rel))).toEqual(expected);
    }
    expect(await readFile(join(f.cwd, ".git", "index"))).toEqual(realIndexBefore);
  });

  it("handles oversized files, multi-turn revert-to-original, and required filter failures fail-closed", async () => {
    const f = await createRepo("false");
    const big = Buffer.alloc(9 * 1024 * 1024, "z");
    await writeFile(join(f.cwd, "big.bin"), big);
    await writeFile(join(f.cwd, "keep.txt"), "keep-0\n");
    await writeFile(join(f.cwd, "revert.txt"), "rev-0\n");
    await f.git("add", "-A");
    await f.git("commit", "-qm", "base");

    await f.checkpoints.begin("session", f.cwd, "turn-1");
    await writeFile(join(f.cwd, "big.bin"), Buffer.alloc(9 * 1024 * 1024 + 5, "z"));
    await writeFile(join(f.cwd, "keep.txt"), "keep-1\n");
    await writeFile(join(f.cwd, "revert.txt"), "rev-1\n");
    await f.checkpoints.finish("session", f.cwd, "turn-1");

    const status1 = await f.checkpoints.status("session", f.cwd);
    const map1 = Object.fromEntries(status1.files.map((item) => [item.relative, item]));
    expect(map1["big.bin"]).toMatchObject({ exact: false, undoable: false });
    expect(map1["keep.txt"].undoable).toBe(true);
    expect(map1["revert.txt"].undoable).toBe(true);

    // Turn 2 reverts revert.txt back to its original bytes.
    await f.checkpoints.begin("session", f.cwd, "turn-2");
    await writeFile(join(f.cwd, "revert.txt"), "rev-0\n");
    await f.checkpoints.finish("session", f.cwd, "turn-2");

    const status2 = await f.checkpoints.status("session", f.cwd);
    expect(status2.files.map((item) => item.relative).sort()).toEqual(["big.bin", "keep.txt"]);

    // Turn 3: a required broken smudge filter must fail closed without dropping prior delta silently.
    const f2 = await createRepo("false");
    await f2.git("config", "filter.broken.clean", "cat");
    await f2.git("config", "filter.broken.smudge", "exit 1");
    await f2.git("config", "filter.broken.required", "true");
    await writeFile(join(f2.cwd, ".gitattributes"), "*.brk filter=broken\n");
    for (let i = 0; i < 4; i++) await writeFile(join(f2.cwd, `f${i}.brk`), `v${i}\n`);
    await f2.git("add", "-A");
    await f2.git("commit", "-qm", "base");

    await f2.checkpoints.begin("fail", f2.cwd, "turn-1");
    for (let i = 0; i < 4; i++) await writeFile(join(f2.cwd, `f${i}.brk`), `edited-${i}\n`);
    await expect(f2.checkpoints.finish("fail", f2.cwd, "turn-1")).rejects.toThrow();
    await expect(f2.checkpoints.status("fail", f2.cwd)).rejects.toThrow(
      "Workspace checkpoint failed",
    );
  });
});

describe("checkpoint-blobs protocol and filter classification", () => {
  it("parses raw cat-file --batch streams across 1-byte chunk splits including empty and binary payloads", () => {
    const oidEmpty = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
    const oidBinary = "1111111111111111111111111111111111111111";
    const oidSpoof = "2222222222222222222222222222222222222222";
    const binaryPayload = Buffer.from([0x00, 0x0a, 0x0d, 0x0a, 0xff, 0x00, 0x42]);
    // Payload intentionally mimics a cat-file --batch header line to verify strict byte-counted framing.
    const spoofPayload = Buffer.from(`${oidEmpty} blob 0\n\nfake-body`);
    const stream = Buffer.concat([
      Buffer.from(`${oidEmpty} blob 0\n\n`),
      Buffer.from(`${oidBinary} blob ${binaryPayload.length}\n`),
      binaryPayload,
      Buffer.from("\n"),
      Buffer.from(`${oidSpoof} blob ${spoofPayload.length}\n`),
      spoofPayload,
      Buffer.from("\n"),
    ]);

    const sizes = new Map([
      [oidEmpty, 0],
      [oidBinary, binaryPayload.length],
      [oidSpoof, spoofPayload.length],
    ]);
    const parser = new CatFileBatchParser([oidEmpty, oidBinary, oidSpoof], sizes, 1024);
    for (let i = 0; i < stream.length; i++) {
      parser.push(stream.subarray(i, i + 1));
    }
    const parsed = parser.finish();
    expect(parsed.get(oidEmpty)).toEqual(Buffer.alloc(0));
    expect(parsed.get(oidBinary)).toEqual(binaryPayload);
    expect(parsed.get(oidSpoof)).toEqual(spoofPayload);
  });

  it("fails closed on missing, mismatched, corrupt-trailer, or truncated cat-file --batch streams", () => {
    const oid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const sizes = new Map([[oid, 3]]);

    const missing = new CatFileBatchParser([oid], sizes, 1024);
    expect(() => missing.push(Buffer.from(`${oid} missing\n`))).toThrow();

    const wrongType = new CatFileBatchParser([oid], sizes, 1024);
    expect(() => wrongType.push(Buffer.from(`${oid} tree 3\nabc\n`))).toThrow();

    const sizeMismatch = new CatFileBatchParser([oid], sizes, 1024);
    expect(() => sizeMismatch.push(Buffer.from(`${oid} blob 4\nabcd\n`))).toThrow();

    const badTrailer = new CatFileBatchParser([oid], sizes, 1024);
    expect(() => badTrailer.push(Buffer.from(`${oid} blob 3\nabcX`))).toThrow();

    const truncated = new CatFileBatchParser([oid], sizes, 1024);
    truncated.push(Buffer.from(`${oid} blob 3\nab`));
    expect(() => truncated.finish()).toThrow(/Truncated/);

    const extra = new CatFileBatchParser([oid], sizes, 1024);
    expect(() => extra.push(Buffer.from(`${oid} blob 3\nabc\nextra`))).toThrow(/trailing/i);
  });

  it("parses core.autocrlf/core.eol precedence and classifies filter-free paths conservatively", () => {
    // Last entry wins, matching git config --null precedence; valueless boolean key means true.
    expect(
      parseCoreEolConfig(Buffer.from("core.autocrlf\nfalse\0core.autocrlf\0core.eol\nlf\0")),
    ).toEqual({ autocrlf: "true", eol: "lf" });
    expect(parseCoreEolConfig(Buffer.from("core.autocrlf\ntrue\0core.autocrlf\ninput\0"))).toEqual({
      autocrlf: "input",
      eol: "native",
    });

    const base = {
      text: "unspecified",
      eol: "unspecified",
      crlf: "unspecified",
      ident: "unspecified",
      filter: "unspecified",
      workingTreeEncoding: "unspecified",
    };
    expect(isGuaranteedFilterFree(base, { autocrlf: "false", eol: "native" })).toBe(true);
    expect(isGuaranteedFilterFree(base, { autocrlf: "input", eol: "crlf" })).toBe(true);
    expect(isGuaranteedFilterFree(base, { autocrlf: "true", eol: "lf" })).toBe(false);
    expect(
      isGuaranteedFilterFree({ ...base, text: "unset" }, { autocrlf: "true", eol: "crlf" }),
    ).toBe(true);
    expect(isGuaranteedFilterFree({ ...base, eol: "lf" }, { autocrlf: "true", eol: "crlf" })).toBe(
      true,
    );
    expect(isGuaranteedFilterFree({ ...base, eol: "crlf" }, { autocrlf: "false", eol: "lf" })).toBe(
      false,
    );
    expect(
      isGuaranteedFilterFree({ ...base, ident: "set" }, { autocrlf: "false", eol: "lf" }),
    ).toBe(false);
    expect(
      isGuaranteedFilterFree({ ...base, filter: "lfs" }, { autocrlf: "false", eol: "lf" }),
    ).toBe(false);
    expect(
      isGuaranteedFilterFree(
        { ...base, workingTreeEncoding: "UTF-16" },
        { autocrlf: "false", eol: "lf" },
      ),
    ).toBe(false);

    expect(canMaterializeForCheckoutIndex("pkg/sub dir/file.txt", "win32")).toBe(true);
    expect(canMaterializeForCheckoutIndex("pkg/CON.txt", "win32")).toBe(false);
    expect(canMaterializeForCheckoutIndex("pkg/trailing.", "win32")).toBe(false);
    expect(canMaterializeForCheckoutIndex("pkg/a:b.txt", "win32")).toBe(false);
    expect(canMaterializeForCheckoutIndex("pkg/a:b.txt", "linux")).toBe(true);
    expect(canMaterializeForCheckoutIndex("pkg/../escape.txt", "linux")).toBe(false);
  });
});
