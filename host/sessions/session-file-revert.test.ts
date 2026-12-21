import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
  readdir,
  realpath,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { HostCheckpoints } from "../checkpoints/checkpoints";
import { hostGitExec } from "../git/git-exec-pool";
import {
  type FileRevertBeginReuse,
  MAX_NON_GIT_SCAN_FILES,
  reverseProviderUpdate,
  SessionFileRevert,
  TOO_MANY_FILES_FOR_TURN_HISTORY,
} from "./session-file-revert";
import { acquireRevertFileGuard, createRevertGuardSession } from "./session-file-revert-guard";

const fsSpy = vi.hoisted(() => ({ hardLinksSupported: true, readdirPaths: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      if (!fsSpy.hardLinksSupported) throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" });
      return actual.link(...args);
    },
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      fsSpy.readdirPaths.push(String(args[0]));
      return (actual.readdir as (...a: Parameters<typeof actual.readdir>) => unknown)(...args);
    }) as typeof actual.readdir,
  };
});

const roots: string[] = [];
afterEach(async () => {
  fsSpy.hardLinksSupported = true;
  fsSpy.readdirPaths.length = 0;
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});
async function fixture(gitRepo = true) {
  const root = await mkdtemp(join(tmpdir(), "bycoda-file-revert-"));
  roots.push(root);
  await mkdir(join(root, "repo"));
  const cwd = await realpath(join(root, "repo"));
  const git = async (...args: string[]) =>
    (await execFileAsync("git", args, { cwd, windowsHide: true, encoding: "utf8" })).stdout.trim();
  await writeFile(join(cwd, "a.txt"), "base\n");
  if (gitRepo) {
    await git("init", "-q");
    await git("config", "user.name", "Test");
    await git("config", "user.email", "test@example.invalid");
    await git("config", "core.autocrlf", "false");
    await git("add", ".");
    await git("commit", "-qm", "initial");
  }
  const checkpoints = new HostCheckpoints(join(root, "checkpoints"), undefined, async () => {});
  return {
    root,
    cwd,
    git,
    checkpoints,
    write: (path: string, text: string) => writeFile(join(cwd, path), text),
    read: (path: string) => readFile(join(cwd, path), "utf8"),
    turn: async (id: string, edit: () => Promise<unknown>) => {
      await checkpoints.beginFilesTurn("s", cwd, `run-${id}`, id);
      await edit();
      await checkpoints.finishFilesTurn("s", cwd, `run-${id}`);
    },
  };
}
describe("session message file revert", () => {
  it("rechecks shared parents after a tracked folder becomes a nested repository", async () => {
    const f = await fixture();
    const history = new SessionFileRevert(join(f.root, "history"));
    const paths = ["dir/a.txt", "dir/b.txt"];
    await mkdir(join(f.cwd, "dir"));
    for (const path of paths) await f.write(path, "initial");
    await f.git("add", "dir");
    await f.git("commit", "-qm", "siblings");
    for (const path of paths) await f.write(path, path);
    const first: FileRevertBeginReuse = {};
    await history.begin("first", f.cwd, "one", "one", undefined, { reuseOut: first });
    for (const path of paths)
      expect(first.baseline?.get(path)?.raw).toBe(Buffer.from(path).toString("base64"));

    await f.git("init", "-q", "dir");
    await f.write("a.txt", "still visible");
    const second: FileRevertBeginReuse = {};
    await history.begin("second", f.cwd, "two", "two", undefined, { reuseOut: second });
    expect(second.baseline?.has("a.txt")).toBe(true);
    for (const path of paths) expect(second.baseline?.has(path)).toBe(false);
  });

  it.each([false, true])(
    "never captures or reverts the Host's own database files inside a workspace (git: %s)",
    async (gitRepo) => {
      // CI macOS: a non-Git workspace that held the active host.db had its -shm read and closed
      // by turn history, which drops the POSIX locks SQLite holds on it in this process.
      const f = await fixture(gitRepo);
      const db = join(f.cwd, "host.db");
      const checkpoints = new HostCheckpoints(
        join(f.cwd, "checkpoints"),
        undefined,
        async () => {},
        [db, `${db}-wal`, `${db}-shm`, `${db}-journal`, join(f.cwd, "attachments")],
      );
      await mkdir(join(f.cwd, "attachments"));
      for (const name of ["host.db", "host.db-wal", "host.db-shm", "attachments/blob", "data.db"])
        await f.write(name, `${name} before\n`);
      await checkpoints.beginFilesTurn("s", f.cwd, "run-one", "one");
      for (const name of ["host.db", "host.db-wal", "host.db-shm", "attachments/blob", "data.db"])
        await f.write(name, `${name} after\n`);
      await checkpoints.finishFilesTurn("s", f.cwd, "run-one");
      const plan = await checkpoints.filesRevertPlan("s", f.cwd, "one");
      // A user's own database stays ordinary workspace content.
      expect(plan.files.map((file) => file.path).sort()).toEqual(["data.db"]);
      expect(await checkpoints.filesRevert("s", f.cwd, "one")).toEqual({
        reverted: ["data.db"],
        skipped: [],
      });
      expect(await f.read("data.db")).toBe("data.db before\n");
      for (const name of ["host.db", "host.db-wal", "host.db-shm", "attachments/blob"])
        expect(await f.read(name)).toBe(`${name} after\n`);
    },
    60_000,
  );

  it("settles a turn stopped before its provider ran without reading the workspace again", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "run-one", "one");
    // Someone else edits while the stopped turn winds down: not this turn's change.
    await f.write("a.txt", "outside edit\n");
    const listed = vi.spyOn(hostGitExec, "exec");
    try {
      await f.checkpoints.finishFilesTurn("s", f.cwd, "run-one", true, true);
      // No second `git ls-files` over the checkout: Stop is not held behind a workspace scan.
      expect(listed.mock.calls.filter(([, args]) => args?.[0] === "ls-files")).toEqual([]);
    } finally {
      listed.mockRestore();
    }
    const plan = await f.checkpoints.filesRevertPlan("s", f.cwd, "one");
    expect(plan.unavailable).toBeUndefined();
    expect(plan.files).toEqual([]);
    // The next turn starts from a fresh baseline and still captures its own edit.
    await f.turn("two", () => f.write("a.txt", "second turn\n"));
    expect(
      (await f.checkpoints.filesRevertPlan("s", f.cwd, "two")).files.map((file) => file.path),
    ).toEqual(["a.txt"]);
  }, 60_000);

  it("captures files in listed order up to the budget and reports a change beyond it as unavailable", async () => {
    const f = await fixture();
    await mkdir(join(f.cwd, "0dir"));
    for (const name of ["x", "y", "z"]) await f.write(`0dir/${name}.txt`, `${name}\n`);
    await f.write("big.txt", "b".repeat(6000));
    for (let index = 0; index < 9; index++) await f.write(`f${index}.txt`, `${index}\n`);
    // Git lists 0dir/* first and they fit; big.txt spends the budget, so it and every file
    // listed after it are excluded.
    const history = new SessionFileRevert(join(f.root, "small"), 4096, async () => {});
    await history.begin("s", f.cwd, "run-one", "one");
    await f.write("0dir/y.txt", "edited\n");
    await history.finish("s", f.cwd, "run-one");
    const plan = await history.plan("s", f.cwd, "one");
    expect(plan.unavailable).toBeUndefined();
    expect(plan.files.map((file) => [file.path, file.action, file.conflict])).toEqual([
      ["0dir/y.txt", "restore", undefined],
    ]);
    await history.begin("s", f.cwd, "run-two", "two");
    await f.write("f8.txt", "edited\n");
    await history.finish("s", f.cwd, "run-two");
    expect((await history.plan("s", f.cwd, "two")).unavailable).toBeTruthy();
  }, 60_000);

  it("stops capturing the baseline once the turn is cancelled, and a run that still entered stays honest", async () => {
    const f = await fixture();
    for (let index = 0; index < 20; index++) await f.write(`f${index}.txt`, `${index}\n`);
    let checks = 0;
    await f.checkpoints.beginFilesTurn("s", f.cwd, "run-one", "one", () => ++checks > 2);
    // The scan ended at the first cancelled check instead of reading all 21 files.
    expect(checks).toBe(3);
    await f.write("f19.txt", "changed\n");
    // Without the "never entered" proof the partial baseline is reported, never trusted.
    await f.checkpoints.finishFilesTurn("s", f.cwd, "run-one", true);
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).unavailable).toBeTruthy();
  }, 60_000);

  it("retains and reverts queued-message history using its opaque RPC block ID", async () => {
    const f = await fixture();
    const messageId = "queue-drain:session:row";
    await f.checkpoints.beginFilesTurn("s", f.cwd, "run-one", messageId);
    await f.write("new.txt", "queued change\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "run-one", "add", [
      { path: "new.txt", kind: "add", contents: "queued change\n" },
    ]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "run-one");
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, messageId)).files).toEqual([
      { path: "new.txt", action: "delete", conflict: undefined },
    ]);
    expect((await f.checkpoints.filesRevert("s", f.cwd, messageId)).reverted).toEqual(["new.txt"]);
    await expect(f.read("new.txt")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      f.checkpoints.forgetFilesFromMessage("s", f.cwd, messageId),
    ).resolves.toBeUndefined();
  });

  it.each([false, true])(
    "protects ignored first-Add overwrites and permits proven ignored Delete/Add (prior delete: %s)",
    async (priorDelete) => {
      const f = await fixture();
      await f.write(".gitignore", "ignored.txt\n");
      await f.write("ignored.txt", "peer bytes before turn\n");
      await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
      await f.write("ignored.txt", "provider replacement\n");
      await f.write("proven-new.txt", "new\n");
      if (priorDelete)
        await f.checkpoints.claimFilesProof("s", f.cwd, "one", "delete", [
          { path: "ignored.txt", kind: "delete", contents: "peer bytes before turn\n" },
        ]);
      await f.checkpoints.claimFilesProof("s", f.cwd, "one", "add", [
        { path: "ignored.txt", kind: "add", contents: "provider replacement\n" },
        { path: "proven-new.txt", kind: "add", contents: "new\n" },
      ]);
      await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
      const plan = await f.checkpoints.filesRevertPlan("s", f.cwd, "one");
      expect(plan.unavailable).toBeUndefined();
      const ignored = plan.files.find((file) => file.path === "ignored.txt");
      if (priorDelete) expect(ignored?.conflict).toBeUndefined();
      else expect(ignored?.conflict).toMatch(/ignored.*unavailable/);
      const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
      expect(result.reverted, JSON.stringify(result)).toContain("proven-new.txt");
      expect(result.skipped.map((file) => file.path)).toEqual(priorDelete ? [] : ["ignored.txt"]);
      expect(await f.read("ignored.txt")).toBe(
        priorDelete ? "peer bytes before turn\n" : "provider replacement\n",
      );
      await expect(f.read("proven-new.txt")).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
  it.each(["baseline", "peer-before", "skipped"])(
    "skips an AddFile overwrite with unknown old contents (%s), while reverting proven new files",
    async (source) => {
      const f = await fixture();
      if (source === "skipped") await f.write("a.txt", "x".repeat(8 * 1024 * 1024 + 1));
      await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
      if (source === "peer-before") await f.write("a.txt", "peer before provider overwrite\n");
      await f.write("a.txt", "provider overwrite\n");
      await f.write("proven-new.txt", "new\n");
      await f.checkpoints.claimFilesProof("s", f.cwd, "one", "add-overwrite", [
        { path: "a.txt", kind: "add", contents: "provider overwrite\n" },
        { path: "proven-new.txt", kind: "add", contents: "new\n" },
      ]);
      await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
      const plan = await f.checkpoints.filesRevertPlan("s", f.cwd, "one");
      expect(plan.unavailable).toBeUndefined();
      expect(plan.files.find((file) => file.path === "a.txt")?.conflict).toMatch(
        /Pre-edit contents.*unavailable/,
      );
      expect(plan.files.find((file) => file.path === "proven-new.txt")?.conflict).toBeUndefined();
      const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
      expect(result.reverted).toEqual(["proven-new.txt"]);
      expect(result.skipped.map((file) => file.path)).toEqual(["a.txt"]);
      expect(await f.read("a.txt")).toBe("provider overwrite\n");
      await expect(f.read("proven-new.txt")).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
  it("chains late delete/add proofs and ignores duplicate completed notifications", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await rm(join(f.cwd, "a.txt"));
    await f.write("a.txt", "mine\n");
    // Both notifications arrive after the replacement file already exists.
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "delete", [
      { path: "a.txt", kind: "delete", contents: "base\n" },
    ]);
    const added = [{ path: "a.txt", kind: "add" as const, contents: "mine\n" }];
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "add", added);
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "add", added);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect(await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).toEqual({
      files: [{ path: "a.txt", action: "restore", conflict: undefined }],
    });
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).reverted).toEqual(["a.txt"]);
    expect(await f.read("a.txt")).toBe("base\n");
  });
  it("preserves a peer's pre-edit bytes supplied by the authoritative delete proof", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.write("a.txt", "peer before\n");
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "delete", [
      { path: "a.txt", kind: "delete", contents: "peer before\n" },
    ]);
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "add", [
      { path: "a.txt", kind: "add", contents: "mine\n" },
    ]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).skipped).toEqual([]);
    expect(await f.read("a.txt")).toBe("peer before\n");
  });
  it("skips foreign writes after a proven edit and between two proven own edits", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "delete", [
      { path: "a.txt", kind: "delete", contents: "base\n" },
    ]);
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "add", [
      { path: "a.txt", kind: "add", contents: "mine\n" },
    ]);
    await f.write("a.txt", "peer after\n");
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect(
      (await f.checkpoints.filesRevert("s", f.cwd, "one")).skipped.map((entry) => entry.path),
    ).toEqual(["a.txt"]);
    expect(await f.read("a.txt")).toBe("peer after\n");
    await f.checkpoints.beginFilesTurn("s", f.cwd, "two");
    await f.write("a.txt", "first own\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "two", "delete1", [
      { path: "a.txt", kind: "delete", contents: "peer after\n" },
    ]);
    await f.checkpoints.claimFilesProof("s", f.cwd, "two", "add1", [
      { path: "a.txt", kind: "add", contents: "first own\n" },
    ]);
    await f.write("a.txt", "peer between\n");
    await f.write("a.txt", "second own\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "two", "delete2", [
      { path: "a.txt", kind: "delete", contents: "peer between\n" },
    ]);
    await f.checkpoints.claimFilesProof("s", f.cwd, "two", "add2", [
      { path: "a.txt", kind: "add", contents: "second own\n" },
    ]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "two");
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "two")).files[0].conflict).toMatch(
      /between edits/,
    );
    expect((await f.checkpoints.filesRevert("s", f.cwd, "two")).reverted).toEqual([]);
    expect(await f.read("a.txt")).toBe("second own\n");
  });
  it("reverses update hunks while retaining peer bytes outside those hunks", async () => {
    const f = await fixture();
    await f.write("a.txt", "\uFEFFinitial prefix\nbase\nend\n");
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.write("a.txt", "\uFEFFpeer prefix\nmine\nend\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "update", [
      { path: "a.txt", kind: "update", contents: "@@ -2 +2 @@\n-base\n+mine\n" },
    ]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).skipped).toEqual([]);
    expect(await f.read("a.txt")).toBe("\uFEFFpeer prefix\nbase\nend\n");
  });
  it.each(["@@ -1 +1 @@\n-base\n+not current\n", "not a patch", "@@ -1,2 +1 @@\n-base\n+mine\n"])(
    "does not authorize a stale baseline for invalid update evidence: %s",
    async (contents) => {
      const f = await fixture();
      await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
      await f.write("a.txt", "mine\n");
      await f.checkpoints.claimFilesProof("s", f.cwd, "one", "invalid", [
        { path: "a.txt", kind: "update", contents },
      ]);
      await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
      expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).unavailable).toBeTruthy();
      await expect(f.checkpoints.filesRevert("s", f.cwd, "one")).rejects.toThrow();
      expect(await f.read("a.txt")).toBe("mine\n");
    },
  );
  it("deletes a proven creation and refuses empty or unsupported proof rather than baseline fallback", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.write("new.txt", "new\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "one", "create", [
      { path: "new.txt", kind: "add", contents: "new\n" },
    ]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).reverted).toEqual(["new.txt"]);
    await expect(f.read("new.txt")).rejects.toMatchObject({ code: "ENOENT" });
    await f.checkpoints.beginFilesTurn("s", f.cwd, "two");
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claimFilesProof("s", f.cwd, "two", "unknown", []);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "two");
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "two")).unavailable).toBeTruthy();
  });
  it("validates multiple update hunks, zero-count ranges and final-newline evidence", () => {
    expect(
      reverseProviderUpdate(
        "new\npeer\ntail",
        "@@ -1 +1 @@\n-old\n+new\n@@ -3 +3 @@\n-end\n\\ No newline at end of file\n+tail\n\\ No newline at end of file\n",
      ),
    ).toBe("old\npeer\nend");
    expect(reverseProviderUpdate("new\nbase\n", "@@ -0,0 +1 @@\n+new\n")).toBe("base\n");
    expect(reverseProviderUpdate("base\n", "@@ -1 +0,0 @@\n-old\n")).toBe("old\nbase\n");
    expect(() => reverseProviderUpdate("new\r\n", "@@ -1 +1 @@\n-old\n+new\n")).toThrow();
    expect(() =>
      reverseProviderUpdate("new\n", "@@ -1 +1 @@\n-old\n+new\n@@ -1 +1 @@\n-old\n+new\n"),
    ).toThrow();
    expect(() =>
      reverseProviderUpdate(
        "new\npeer\n",
        "@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n",
      ),
    ).toThrow();
  });
  it("retires committed aggregate review entries while retaining message history", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "committed\n"));
    await f.git("add", ".");
    await f.git("commit", "-qm", "accepted changes");
    await f.turn("two", () => f.write("new.txt", "new own\n"));
    const review = await f.checkpoints.status("s", f.cwd);
    expect(review.files.map((file) => file.path)).toEqual([join(f.cwd, "new.txt")]);
    expect(
      (await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).files.map((file) => file.path),
    ).toContain("a.txt");
  });
  it("preserves existing checkpoint review and per-file Undo after a lightweight turn", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "mine\n"));
    const status = await f.checkpoints.status("s", f.cwd);
    expect(status.files).toHaveLength(1);
    expect(status.files[0].undoable).toBe(true);
    await f.checkpoints.change("s", f.cwd, "a.txt", true, status.expectedCheckpoint);
    expect(await f.read("a.txt")).toBe("base\n");
  });
  it("does not let stale legacy metadata block safe new files or authorize ambiguous old files", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "ambiguous old\n"));
    const manifest = join(f.root, "checkpoints", "s", "manifest.json");
    const record = JSON.parse(await readFile(manifest, "utf8"));
    record.shared = true;
    record.error = "old interrupted capture";
    await writeFile(manifest, JSON.stringify(record));
    await f.turn("two", () => f.write("new.txt", "new own\n"));
    const status = await f.checkpoints.status("s", f.cwd);
    expect(status.files.find((file) => file.path.endsWith("a.txt"))?.undoable).toBe(false);
    expect(status.files.find((file) => file.path.endsWith("new.txt"))?.undoable).toBe(true);
    await f.checkpoints.change("s", f.cwd, "new.txt", true, status.expectedCheckpoint);
    await expect(f.read("new.txt")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await f.read("a.txt")).toBe("ambiguous old\n");
  });
  it("retains Unicode and object-prototype-like filenames as ordinary files", async () => {
    const f = await fixture();
    await f.write("__proto__", "before\n");
    await f.write("çalışma.txt", "önce\n");
    await f.turn("one", async () => {
      await f.write("__proto__", "after\n");
      await f.write("çalışma.txt", "sonra\n");
    });
    const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
    expect(result.skipped).toEqual([]);
    expect(result.reverted.sort()).toEqual(["__proto__", "çalışma.txt"].sort());
    expect(await f.read("__proto__")).toBe("before\n");
    expect(await f.read("çalışma.txt")).toBe("önce\n");
  });
  it.runIf(process.platform === "win32")(
    "holds parent directories and denies new writers until publication completes",
    async () => {
      const f = await fixture();
      await mkdir(join(f.cwd, "dir"));
      const path = join(f.cwd, "dir", "a.txt");
      await writeFile(path, "current\n");
      const guard = await acquireRevertFileGuard(f.cwd, path);
      try {
        await expect(rename(join(f.cwd, "dir"), join(f.cwd, "renamed"))).rejects.toThrow();
        await expect(open(path, "r+")).rejects.toThrow();
        await rename(path, join(f.cwd, "dir", "rescue"));
        await expect(open(join(f.cwd, "dir", "rescue"), "r+")).rejects.toThrow();
      } finally {
        await guard.release();
      }
      await rename(join(f.cwd, "dir"), join(f.cwd, "renamed"));
    },
  );
  it.runIf(process.platform === "win32")(
    "serves several files from one guard helper and survives a busy file",
    async () => {
      const f = await fixture();
      const busy = join(f.cwd, "busy.txt");
      const other = join(f.cwd, "other.txt");
      await writeFile(busy, "current\n");
      await writeFile(other, "current\n");
      const guards = createRevertGuardSession(f.cwd);
      const writer = await open(busy, "r+");
      try {
        await expect(guards.acquire(busy)).rejects.toThrow(/open for writing/);
        const guard = await guards.acquire(other);
        await expect(open(other, "r+")).rejects.toThrow();
        await guard.release();
        await (await open(other, "r+")).close();
        await writer.close();
        const again = await guards.acquire(busy);
        again.check();
        await again.release();
        await (await open(busy, "r+")).close();
      } finally {
        await writer.close().catch(() => {});
        await guards.close();
      }
    },
  );
  it("never deletes an existing ignored file with missing pre-edit evidence", async () => {
    const f = await fixture();
    await f.write(".gitignore", "ignored.txt\n");
    await f.write("ignored.txt", "existing\n");
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.write("ignored.txt", "mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["ignored.txt"]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).skipped).toHaveLength(1);
    expect(await f.read("ignored.txt")).toBe("mine\n");
  });
  it("restores an ignored file when its structured edit supplied immediate before contents", async () => {
    const f = await fixture();
    await f.write(".gitignore", "ignored.txt\n");
    await f.write("ignored.txt", "existing\n");
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.checkpoints.prepareFilesTurn("s", f.cwd, "one", ["ignored.txt"]);
    await f.write("ignored.txt", "mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["ignored.txt"]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).reverted).toEqual(["ignored.txt"]);
    expect(await f.read("ignored.txt")).toBe("existing\n");
  });
  it("restores turn-one state and removes turn-two creations after multiple turns and restart", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "one\n"));
    await f.turn("two", async () => {
      await f.write("a.txt", "two\n");
      await f.write("created.txt", "created\n");
    });
    await f.turn("three", () => f.write("a.txt", "three\n"));
    const restarted = new HostCheckpoints(join(f.root, "checkpoints"), undefined, async () => {});
    expect(await restarted.filesRevertPlan("s", f.cwd, "two")).toEqual({
      files: [
        { path: "a.txt", action: "restore", conflict: undefined },
        { path: "created.txt", action: "delete", conflict: undefined },
      ],
    });
    expect(await restarted.filesRevert("s", f.cwd, "two")).toEqual({
      reverted: ["a.txt", "created.txt"],
      skipped: [],
    });
    expect(await f.read("a.txt")).toBe("one\n");
    const review = await restarted.status("s", f.cwd);
    expect(review.files).toHaveLength(1);
    expect(review.files[0].undoable).toBe(true);
    await expect(f.read("created.txt")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await f.git("for-each-ref", "refs/bycoda/checkpoints")).toBe("");
    expect(await readdir(f.cwd)).not.toContainEqual(expect.stringContaining(".bycoda-"));
  });
  it("rechecks current contents after planning and preserves another session's edit", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "mine\n"));
    expect(
      (await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).files[0].conflict,
    ).toBeUndefined();
    await f.write("a.txt", "other session\n");
    const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
    expect(result.reverted).toEqual([]);
    expect(result.skipped).toEqual([
      { path: "a.txt", reason: "File changed outside this session" },
    ]);
    expect(await f.read("a.txt")).toBe("other session\n");
  });
  it("detects external edits between two of this session's turns", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "one\n"));
    await f.write("a.txt", "external\n");
    await f.turn("two", () => f.write("a.txt", "two\n"));
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).files[0].conflict).toMatch(
      /between turns/,
    );
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).reverted).toEqual([]);
    expect(await f.read("a.txt")).toBe("two\n");
  });
  it("prunes oldest history while preserving recent turns", async () => {
    const f = await fixture();
    const history = new SessionFileRevert(join(f.root, "history"), 1800, async () => {});
    for (const id of ["one", "two", "three"]) {
      await history.begin("s", f.cwd, id);
      await f.write("a.txt", id.repeat(110));
      await history.finish("s", f.cwd, id);
    }
    expect((await history.plan("s", f.cwd, "one")).unavailable).toMatch(/pruned/);
    expect((await history.plan("s", f.cwd, "three")).unavailable).toBeUndefined();
    expect((await history.revert("s", f.cwd, "three")).reverted).toEqual(["a.txt"]);
    expect(await f.read("a.txt")).toBe("two".repeat(110));
  });
  it("restores a file on a volume without hard links instead of leaving it under a rescue name", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "edited\n"));
    fsSpy.hardLinksSupported = false;
    const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
    expect(result.reverted).toEqual(["a.txt"]);
    expect(result.skipped).toEqual([]);
    expect(await f.read("a.txt")).toBe("base\n");
    expect((await readdir(f.cwd)).filter((name) => name.startsWith(".bycoda-"))).toEqual([]);
  });
  it("does not leave an unreferenced file history blob for a turn larger than the budget", async () => {
    const f = await fixture();
    const root = join(f.root, "history");
    const history = new SessionFileRevert(root, 1800, async () => {});
    await history.begin("s", f.cwd, "one");
    await f.write("a.txt", "x".repeat(1024));
    await f.write("b.txt", "y".repeat(1024));
    await history.finish("s", f.cwd, "one");
    const index = JSON.parse(await readFile(join(root, "s", "file-history.v2.json"), "utf8"));
    expect(index.turns).toEqual([]);
    expect(await readdir(join(root, "s", "file-history-v2"))).toEqual([]);
  });
  it("lets an interrupted turn age out instead of blocking the history at capacity", async () => {
    const f = await fixture();
    const root = join(f.root, "history");
    // A capture a restart orphaned: its stub stays in the index with no owner to finish it.
    await new SessionFileRevert(root, 1800, async () => {}).begin("s", f.cwd, "one");
    const history = new SessionFileRevert(root, 1800, async () => {});
    for (const id of ["two", "three", "four"]) {
      await history.begin("s", f.cwd, id);
      await f.write("a.txt", id.repeat(110));
      await history.finish("s", f.cwd, id);
    }
    expect((await history.plan("s", f.cwd, "four")).unavailable).toBeUndefined();
  });
  it("starts a new history when a session's turn begins in another folder", async () => {
    const f = await fixture();
    const history = new SessionFileRevert(join(f.root, "history"), 1024 * 1024, async () => {});
    await history.begin("s", f.cwd, "one");
    await f.write("a.txt", "one\n");
    await history.finish("s", f.cwd, "one");
    const moved = await realpath(await mkdtemp(join(f.root, "moved-")));
    await writeFile(join(moved, "b.txt"), "base\n");
    await history.begin("s", moved, "two");
    await writeFile(join(moved, "b.txt"), "two\n");
    await history.finish("s", moved, "two");
    expect((await history.revert("s", moved, "two")).reverted).toEqual(["b.txt"]);
    expect(await readFile(join(moved, "b.txt"), "utf8")).toBe("base\n");
    expect((await history.plan("s", f.cwd, "one")).unavailable).toMatch(/another checkout/);
  });
  it("restores a linked worktree as uncommitted changes without changing commits or index", async () => {
    const f = await fixture();
    const worktree = join(f.root, "worktree");
    await f.git("worktree", "add", "-qb", "session", worktree);
    const git = async (...args: string[]) =>
      (
        await execFileAsync("git", args, { cwd: worktree, windowsHide: true, encoding: "utf8" })
      ).stdout.trim();
    await f.checkpoints.beginFilesTurn("s", worktree, "run", "message");
    await writeFile(join(worktree, "a.txt"), "committed session\n");
    await f.checkpoints.finishFilesTurn("s", worktree, "run");
    await git("add", ".");
    await git("commit", "-qm", "session change");
    const head = await git("rev-parse", "HEAD");
    expect((await f.checkpoints.filesRevert("s", worktree, "message")).reverted).toEqual(["a.txt"]);
    expect(await git("rev-parse", "HEAD")).toBe(head);
    expect(await git("diff", "--cached")).toBe("");
    expect(await git("status", "--porcelain")).toMatch(/M a.txt/);
    expect(await readFile(join(worktree, "a.txt"), "utf8")).toBe("base\n");
    expect(await f.read("a.txt")).toBe("base\n");
  });
  it("captures only attributed files when sessions overlap", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.checkpoints.beginFilesTurn("other", f.cwd, "two");
    await f.checkpoints.prepareFilesTurn("s", f.cwd, "one", ["a.txt"]);
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["a.txt"]);
    await f.write("peer.txt", "peer\n");
    await f.checkpoints.finishFilesTurn("other", f.cwd, "two");
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect(
      (await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).files.map((f) => f.path),
    ).toEqual(["a.txt"]);
    await f.checkpoints.filesRevert("s", f.cwd, "one");
    expect(await f.read("peer.txt")).toBe("peer\n");
  });
  it("keeps a peer edit made after an attributed tool completes", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.checkpoints.beginFilesTurn("other", f.cwd, "two");
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["a.txt"]);
    await f.write("a.txt", "peer\n");
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    await f.checkpoints.finishFilesTurn("other", f.cwd, "two");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).skipped[0].reason).toMatch(
      /overlapping|outside/,
    );
    expect(await f.read("a.txt")).toBe("peer\n");
  });
  it("supports plain folders and restores deleted files", async () => {
    const f = await fixture(false);
    await f.turn("one", () => rm(join(f.cwd, "a.txt")));
    await f.checkpoints.filesRevert("s", f.cwd, "one");
    expect(await f.read("a.txt")).toBe("base\n");
  });
  it("never restores a turn-start baseline over a peer's earlier contribution", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.checkpoints.beginFilesTurn("other", f.cwd, "two");
    await f.write("a.txt", "peer contribution\n");
    await f.write("a.txt", "peer contribution plus mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["a.txt"]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    await f.checkpoints.finishFilesTurn("other", f.cwd, "two");
    const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
    expect(result.reverted).toEqual([]);
    expect(result.skipped[0].reason).toMatch(/Pre-edit/);
    expect(await f.read("a.txt")).toBe("peer contribution plus mine\n");
  });
  it("uses immediate structured-edit before contents when a shared path can be attributed", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.checkpoints.beginFilesTurn("other", f.cwd, "two");
    await f.write("a.txt", "peer contribution\n");
    await f.checkpoints.prepareFilesTurn("s", f.cwd, "one", ["a.txt"]);
    await f.write("a.txt", "peer contribution plus mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["a.txt"]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    await f.checkpoints.finishFilesTurn("other", f.cwd, "two");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).reverted).toEqual(["a.txt"]);
    expect(await f.read("a.txt")).toBe("peer contribution\n");
  });
  it("does not let unrelated oversized files disable captured history", async () => {
    const f = await fixture();
    await f.write("large.bin", "x".repeat(8 * 1024 * 1024 + 1));
    await f.turn("one", () => f.write("a.txt", "mine\n"));
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).unavailable).toBeUndefined();
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).reverted).toEqual(["a.txt"]);
  });
  it.runIf(process.platform === "win32")(
    "skips a file with an existing writable handle",
    async () => {
      const f = await fixture();
      await f.turn("one", () => f.write("a.txt", "mine\n"));
      const writer = await open(join(f.cwd, "a.txt"), "r+");
      try {
        const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
        expect(result.reverted).toEqual([]);
        expect(result.skipped[0].reason).toMatch(/open for writing/);
        expect(await f.read("a.txt")).toBe("mine\n");
      } finally {
        await writer.close();
      }
      expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).reverted).toEqual(["a.txt"]);
    },
  );
  it("preserves an external write made after a completed edit without a second turn", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["a.txt"]);
    await f.write("a.txt", "external\n");
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).skipped).toHaveLength(1);
    expect(await f.read("a.txt")).toBe("external\n");
  });
  it("detects a peer's edits between attributed writes in the same turn", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.checkpoints.prepareFilesTurn("s", f.cwd, "one", ["a.txt"]);
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["a.txt"]);
    await f.write("a.txt", "external\n");
    await f.checkpoints.prepareFilesTurn("s", f.cwd, "one", ["a.txt"]);
    await f.write("a.txt", "mine plus external\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["a.txt"]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevert("s", f.cwd, "one")).skipped[0].reason).toMatch(
      /between edits/,
    );
    expect(await f.read("a.txt")).toBe("mine plus external\n");
  });
  it("skips attribution to Git metadata and paths outside the checkout without failing", async () => {
    const f = await fixture();
    const head = await f.git("rev-parse", "HEAD");
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    for (const path of [".git/HEAD", "../outside.txt", ".git./HEAD"]) {
      await f.checkpoints.prepareFilesTurn("s", f.cwd, "one", [path]);
      await f.checkpoints.claim("s", f.cwd, "one", [path]);
    }
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).files).toEqual([]);
    expect(await f.git("rev-parse", "HEAD")).toBe(head);
  });
  it("skips nested repository and outside paths in a batch while attributing normal workspace files", async () => {
    const f = await fixture();
    const nestedDir = join(f.cwd, "nested");
    await mkdir(nestedDir);
    await execFileAsync("git", ["init", "-q"], { cwd: nestedDir, windowsHide: true });
    await writeFile(join(nestedDir, "sub.txt"), "nested before\n");
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.checkpoints.prepareFilesTurn("s", f.cwd, "one", [
      "nested/sub.txt",
      "../outside.txt",
      "a.txt",
    ]);
    await writeFile(join(nestedDir, "sub.txt"), "nested after\n");
    await f.write("a.txt", "mine\n");
    await f.checkpoints.claim("s", f.cwd, "one", ["nested/sub.txt", "../outside.txt", "a.txt"]);
    await f.checkpoints.finishFilesTurn("s", f.cwd, "one");
    const plan = await f.checkpoints.filesRevertPlan("s", f.cwd, "one");
    expect(plan.files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(await f.checkpoints.filesRevert("s", f.cwd, "one")).toEqual({
      reverted: ["a.txt"],
      skipped: [],
    });
    expect(await f.read("a.txt")).toBe("base\n");
    expect(await readFile(join(nestedDir, "sub.txt"), "utf8")).toBe("nested after\n");
  });
  it("attributes relative workspace paths when cwd is a symlink to the checkout", async () => {
    const f = await fixture();
    const linkCwd = join(f.root, "repo-link");
    await symlink(f.cwd, linkCwd, "junction");
    await f.checkpoints.beginFilesTurn("s", linkCwd, "one");
    await f.checkpoints.prepareFilesTurn("s", linkCwd, "one", ["a.txt"]);
    await f.write("a.txt", "edited via link\n");
    await f.checkpoints.claim("s", linkCwd, "one", ["a.txt"]);
    await f.checkpoints.finishFilesTurn("s", linkCwd, "one");
    const plan = await f.checkpoints.filesRevertPlan("s", linkCwd, "one");
    expect(plan.files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(await f.checkpoints.filesRevert("s", linkCwd, "one")).toEqual({
      reverted: ["a.txt"],
      skipped: [],
    });
    expect(await f.read("a.txt")).toBe("base\n");
  });
  it("retires removed conversation turns without touching files", async () => {
    const f = await fixture();
    await f.turn("one", () => f.write("a.txt", "one\n"));
    await f.turn("two", () => f.write("a.txt", "two\n"));
    await f.checkpoints.forgetFilesFromMessage("s", f.cwd, "two");
    expect(await f.read("a.txt")).toBe("two\n");
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "two")).unavailable).toMatch(
      /unavailable/,
    );
    expect((await f.checkpoints.filesRevertPlan("s", f.cwd, "one")).files[0].conflict).toMatch(
      /outside/,
    );
    await f.turn("three", () => f.write("a.txt", "three\n"));
    await f.checkpoints.filesRevert("s", f.cwd, "three");
    expect(await f.read("a.txt")).toBe("two\n");
  });
  it("reports interrupted history unavailable after process restart", async () => {
    const f = await fixture();
    await f.checkpoints.beginFilesTurn("s", f.cwd, "one");
    await f.write("a.txt", "partial\n");
    const restarted = new HostCheckpoints(join(f.root, "checkpoints"), undefined, async () => {});
    expect((await restarted.filesRevertPlan("s", f.cwd, "one")).unavailable).toMatch(/interrupted/);
    await expect(restarted.filesRevert("s", f.cwd, "one")).rejects.toThrow(/interrupted/);
    expect(await f.read("a.txt")).toBe("partial\n");
    await expect(restarted.beginFilesTurn("s", f.cwd, "one")).rejects.toThrow(/already recorded/);
    expect((await restarted.filesRevertPlan("s", f.cwd, "one")).unavailable).toMatch(/interrupted/);
  });
  it("rejects linked parents introduced after capture without changing their target", async () => {
    const f = await fixture();
    await mkdir(join(f.cwd, "dir"));
    await f.write("dir/a.txt", "before\n");
    await f.turn("one", () => f.write("dir/a.txt", "mine\n"));
    const outside = join(f.root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "a.txt"), "mine\n");
    await rm(join(f.cwd, "dir"), { recursive: true });
    await symlink(outside, join(f.cwd, "dir"), "junction");
    const result = await f.checkpoints.filesRevert("s", f.cwd, "one");
    expect(result.reverted).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(await readFile(join(outside, "a.txt"), "utf8")).toBe("mine\n");
  });

  it("avoids repeated non-git scans after hitting the 20k limit while keeping incomplete turns honest", async () => {
    expect(MAX_NON_GIT_SCAN_FILES).toBe(20_000);
    const f = await fixture(false);
    for (let index = 0; index < 6; index++) await f.write(`f${index}.txt`, `v${index}\n`);
    let clock = 1_000;
    const checkpoints = new HostCheckpoints(
      join(f.root, "cp-limit"),
      undefined,
      async () => {},
      [],
      {
        maxNonGitFiles: 5,
        overLimitCooldownMs: 60_000,
        now: () => clock,
      },
    );
    const workspaceScans = () =>
      fsSpy.readdirPaths.filter(
        (entry) =>
          entry === f.cwd || entry.startsWith(`${f.cwd}\\`) || entry.startsWith(`${f.cwd}/`),
      );

    // Turn 1: begin scans once and hits the limit; finish reuses that failure without rescanning.
    fsSpy.readdirPaths.length = 0;
    await checkpoints.beginFilesTurn("s1", f.cwd, "run-one", "one");
    const afterBegin = workspaceScans().length;
    expect(afterBegin).toBeGreaterThan(0);
    await f.write("a.txt", "edited-turn-one\n");
    await expect(checkpoints.finishFilesTurn("s1", f.cwd, "run-one")).rejects.toThrow(
      TOO_MANY_FILES_FOR_TURN_HISTORY,
    );
    expect(workspaceScans().length).toBe(afterBegin);
    await expect(checkpoints.status("s1", f.cwd)).rejects.toThrow(
      `Workspace checkpoint failed: ${TOO_MANY_FILES_FOR_TURN_HISTORY} [CHECKPOINT_FAILED]`,
    );
    expect(await checkpoints.cleanupSafe("s1", f.cwd)).toBe(false);
    expect((await checkpoints.filesRevertPlan("s1", f.cwd, "one")).unavailable).toContain(
      TOO_MANY_FILES_FOR_TURN_HISTORY,
    );

    // Turn 2 and another session in the same folder during cooldown: zero workspace walks or git ls-files spawns.
    fsSpy.readdirPaths.length = 0;
    const gitSpy = vi.spyOn(hostGitExec, "exec");
    try {
      await checkpoints.beginFilesTurn("s1", f.cwd, "run-two", "two");
      await f.write("a.txt", "edited-turn-two\n");
      await expect(checkpoints.finishFilesTurn("s1", f.cwd, "run-two")).rejects.toThrow(
        TOO_MANY_FILES_FOR_TURN_HISTORY,
      );
      await checkpoints.beginFilesTurn("s2", f.cwd, "run-s2", "s2-one");
      await expect(checkpoints.finishFilesTurn("s2", f.cwd, "run-s2")).rejects.toThrow(
        TOO_MANY_FILES_FOR_TURN_HISTORY,
      );
      expect(workspaceScans()).toEqual([]);
      expect(gitSpy).not.toHaveBeenCalled();
    } finally {
      gitSpy.mockRestore();
    }
    await expect(checkpoints.status("s1", f.cwd)).rejects.toThrow("[CHECKPOINT_FAILED]");
    await expect(checkpoints.status("s2", f.cwd)).rejects.toThrow("[CHECKPOINT_FAILED]");
    expect(await checkpoints.cleanupSafe("s1", f.cwd)).toBe(false);

    // Explicit retry while still over limit rescans, still enforces the safety limit, and stays failed.
    fsSpy.readdirPaths.length = 0;
    await checkpoints.beginFilesTurn("s1", f.cwd, "run-retry-over", "retry-over", undefined, {
      retryScan: true,
    });
    expect(workspaceScans().length).toBeGreaterThan(0);
    await expect(checkpoints.finishFilesTurn("s1", f.cwd, "run-retry-over")).rejects.toThrow(
      TOO_MANY_FILES_FOR_TURN_HISTORY,
    );
    await expect(checkpoints.status("s1", f.cwd)).rejects.toThrow("[CHECKPOINT_FAILED]");

    // Explicit retry after reducing file count recovers immediately without waiting for cooldown.
    for (let index = 0; index < 4; index++) await rm(join(f.cwd, `f${index}.txt`));
    await checkpoints.clearNonGitScanLimit(f.cwd);
    await checkpoints.beginFilesTurn("s1", f.cwd, "run-recovered", "recovered");
    await f.write("a.txt", "recovered-edit\n");
    await checkpoints.finishFilesTurn("s1", f.cwd, "run-recovered");
    const status = await checkpoints.status("s1", f.cwd);
    expect(status.files.map((file) => file.relative)).toEqual(["a.txt"]);
    const plan = await checkpoints.filesRevertPlan("s1", f.cwd, "recovered");
    expect(plan.unavailable).toBeUndefined();
    expect(plan.files.map((file) => file.path)).toEqual(["a.txt"]);
  }, 60_000);

  it("recovers automatically from a cached non-git scan limit after cooldown expiry or git init", async () => {
    const f = await fixture(false);
    for (let index = 0; index < 6; index++) await f.write(`f${index}.txt`, `v${index}\n`);
    let clock = 5_000;
    const checkpoints = new HostCheckpoints(
      join(f.root, "cp-recover"),
      undefined,
      async () => {},
      [],
      {
        maxNonGitFiles: 5,
        overLimitCooldownMs: 30_000,
        now: () => clock,
      },
    );

    await checkpoints.beginFilesTurn("s", f.cwd, "run-one", "one");
    await expect(checkpoints.finishFilesTurn("s", f.cwd, "run-one")).rejects.toThrow(
      TOO_MANY_FILES_FOR_TURN_HISTORY,
    );

    // Cooldown expiry recovers automatically once files are back within the limit.
    for (let index = 0; index < 4; index++) await rm(join(f.cwd, `f${index}.txt`));
    clock += 30_000;
    await checkpoints.beginFilesTurn("s", f.cwd, "run-two", "two");
    await f.write("a.txt", "after-cooldown\n");
    await checkpoints.finishFilesTurn("s", f.cwd, "run-two");
    expect((await checkpoints.status("s", f.cwd)).files.map((file) => file.relative)).toEqual([
      "a.txt",
    ]);

    // Cross the limit again, then initialize Git: recovery is immediate without advancing clock.
    for (let index = 0; index < 6; index++) await f.write(`g${index}.txt`, `g${index}\n`);
    await checkpoints.beginFilesTurn("s", f.cwd, "run-three", "three");
    await expect(checkpoints.finishFilesTurn("s", f.cwd, "run-three")).rejects.toThrow(
      TOO_MANY_FILES_FOR_TURN_HISTORY,
    );
    await f.git("init", "-q");
    await f.git("config", "user.name", "Test");
    await f.git("config", "user.email", "test@example.invalid");
    await f.git("add", ".");
    await f.git("commit", "-qm", "init");

    await checkpoints.beginFilesTurn("s", f.cwd, "run-four", "four");
    await f.write("a.txt", "after-git-init\n");
    await checkpoints.finishFilesTurn("s", f.cwd, "run-four");
    expect((await checkpoints.status("s", f.cwd)).files.map((file) => file.relative)).toEqual([
      "a.txt",
    ]);
  }, 60_000);

  it("settles exact-mode finish and recover cleanly when a non-git folder exceeds the scan limit", async () => {
    const f = await fixture(false);
    for (let index = 0; index < 6; index++) await f.write(`f${index}.txt`, `v${index}\n`);
    const checkpoints = new HostCheckpoints(
      join(f.root, "cp-exact"),
      undefined,
      async () => {},
      [],
      {
        maxNonGitFiles: 5,
        overLimitCooldownMs: 60_000,
      },
    );
    const workspaceScans = () =>
      fsSpy.readdirPaths.filter(
        (entry) =>
          entry === f.cwd || entry.startsWith(`${f.cwd}\\`) || entry.startsWith(`${f.cwd}/`),
      );

    fsSpy.readdirPaths.length = 0;
    await checkpoints.begin("s1", f.cwd, "exact-one", "exact-one");
    const scansAfterBegin = workspaceScans().length;
    expect(scansAfterBegin).toBeGreaterThan(0);
    await expect(checkpoints.finish("s1", f.cwd, "exact-one")).rejects.toThrow(
      TOO_MANY_FILES_FOR_TURN_HISTORY,
    );
    expect(workspaceScans().length).toBe(scansAfterBegin);
    // Settled with CHECKPOINT_FAILED rather than stuck in CHECKPOINT_RECORDING.
    await expect(checkpoints.status("s1", f.cwd)).rejects.toThrow("[CHECKPOINT_FAILED]");
    expect(await checkpoints.cleanupSafe("s1", f.cwd)).toBe(false);

    // Recovery settles an active over-limit turn and releases its lease without rescanning.
    fsSpy.readdirPaths.length = 0;
    await checkpoints.begin("s2", f.cwd, "exact-two", "exact-two");
    await expect(checkpoints.recover("s2", f.cwd, "exact-two")).rejects.toThrow(
      TOO_MANY_FILES_FOR_TURN_HISTORY,
    );
    expect(workspaceScans()).toEqual([]);
    await expect(checkpoints.status("s2", f.cwd)).rejects.toThrow("[CHECKPOINT_FAILED]");
  }, 60_000);

  it("stops an abandoned non-git walk early without caching the folder as over-limit", async () => {
    const f = await fixture(false);
    await mkdir(join(f.cwd, "sub-a"));
    await mkdir(join(f.cwd, "sub-b"));
    for (let index = 0; index < 4; index++) await f.write(`sub-a/f${index}.txt`, `${index}\n`);
    for (let index = 0; index < 4; index++) await f.write(`sub-b/g${index}.txt`, `${index}\n`);
    const checkpoints = new HostCheckpoints(
      join(f.root, "cp-abort"),
      undefined,
      async () => {},
      [],
      {
        maxNonGitFiles: 100,
        overLimitCooldownMs: 60_000,
      },
    );
    let checks = 0;
    await checkpoints.beginFilesTurn("s", f.cwd, "run-aborted", "aborted", () => ++checks > 2);
    expect(checks).toBe(3);

    fsSpy.readdirPaths.length = 0;
    await checkpoints.finishFilesTurn("s", f.cwd, "run-aborted", true);
    expect(
      fsSpy.readdirPaths.filter(
        (entry) =>
          entry === f.cwd || entry.startsWith(`${f.cwd}\\`) || entry.startsWith(`${f.cwd}/`),
      ),
    ).toEqual([]);
    expect((await checkpoints.filesRevertPlan("s", f.cwd, "aborted")).unavailable).toBeTruthy();

    // Next normal turn captures cleanly because the abandoned walk was not cached as over-limit.
    await checkpoints.beginFilesTurn("s", f.cwd, "run-clean", "clean");
    await f.write("a.txt", "clean-edit\n");
    await checkpoints.finishFilesTurn("s", f.cwd, "run-clean");
    expect((await checkpoints.status("s", f.cwd)).files.map((file) => file.relative)).toEqual([
      "a.txt",
    ]);
  }, 60_000);
});
