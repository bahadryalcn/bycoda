import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import { hostGitExec } from "../git/git-exec-pool";
import { HostCheckpoints } from "./checkpoints";

vi.setConfig({ testTimeout: 90_000 });
const roots: string[] = [];
const open: HostCheckpoints[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const checkpoints of open.splice(0)) checkpoints.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function fixture(files: Record<string, string>) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-checkpoint-tree-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = async (args: string[], index?: string) =>
    String(
      (
        await exec("git", args, {
          cwd,
          encoding: "utf8",
          windowsHide: true,
          env: { ...process.env, ...(index ? { GIT_INDEX_FILE: index } : {}) },
        })
      ).stdout,
    ).trim();
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), text);
  };
  await git(["init", "-q"]);
  await git(["config", "user.email", "test@example.invalid"]);
  await git(["config", "user.name", "Test"]);
  await git(["config", "core.autocrlf", "false"]);
  for (const [path, text] of Object.entries(files)) await write(path, text);
  await git(["add", "-A"]);
  await git(["commit", "-qm", "base"]);
  const checkpoints = new HostCheckpoints(join(dir, "store"));
  open.push(checkpoints);

  /** Starts a turn, and compares its tree with the one Git writes from an empty index. */
  const begin = async (session: string) => {
    const spy = vi.spyOn(hostGitExec, "exec");
    await checkpoints.begin(session, cwd, "t1");
    const commands = spy.mock.calls.map(([, args]) => args.find((arg) => !arg.startsWith("-")));
    spy.mockRestore();
    const index = join(dir, `reference-${session}`);
    await git(["read-tree", "HEAD"], index);
    await git(["add", "-A"], index);
    const tree = await git(["rev-parse", `refs/bycoda/checkpoints/${session}/t1/before`]);
    expect(tree).toBe(await git(["write-tree"], index));
    return commands;
  };
  return { cwd, git, write, begin, checkpoints };
}

describe("the tree of a checkout with changes", () => {
  it("equals Git's own after edits, additions and removals, with one Git process", async () => {
    const f = await fixture({
      "keep.txt": "keep\n",
      "edit.txt": "old\n",
      "gone/only.txt": "only\n",
      "gone/deep/too.txt": "too\n",
      "a/x.txt": "x\n",
      "a.b": "dot\n",
      a0: "zero\n",
      "becomes-folder": "file\n",
      "becomes-file/inner.txt": "inner\n",
      ".gitignore": "ignored/\n",
    });
    await f.begin("first");

    await f.write("edit.txt", "new\n");
    await rm(join(f.cwd, "gone"), { recursive: true });
    await rm(join(f.cwd, "becomes-folder"));
    await f.write("becomes-folder/now.txt", "now\n");
    await rm(join(f.cwd, "becomes-file"), { recursive: true });
    await f.write("becomes-file", "flat\n");
    await f.write("a/new/çğ ü.txt", "unicode\n");
    await f.write("a.c/z.txt", "z\n");
    await f.write("image.bin", "\0\r\u0001\n");
    await f.write("empty", "");
    await f.write("ignored/no.txt", "no\n");
    expect(await f.begin("second")).toEqual(["status"]);
    // Every object is there and well formed, and no half-written one stays.
    await f.git(["fsck", "--strict"]);
    for (const folder of await readdir(join(f.cwd, ".git", "objects")))
      expect((await readdir(join(f.cwd, ".git", "objects", folder))).join()).not.toContain("tmp_");

    // A new commit costs no process either.
    await f.git(["add", "-A"]);
    await f.git(["commit", "-qm", "next"]);
    await f.write("edit.txt", "newer\n");
    expect(await f.begin("third")).toEqual(["status"]);
  });

  it("finishes a turn that put a file in a folder's place", async () => {
    const f = await fixture({ "folder/inner.txt": "inner\n" });
    await f.begin("swap");
    await rm(join(f.cwd, "folder"), { recursive: true });
    await f.write("folder", "flat\n");
    await f.checkpoints.finish("swap", f.cwd, "t1");
    const { files } = await f.checkpoints.status("swap", f.cwd);
    expect(files.map((file) => relative(f.cwd, file.path)).sort()).toEqual([
      "folder",
      join("folder", "inner.txt"),
    ]);
  });

  it("includes a folder that takes a changed file's place right after the status", async () => {
    const f = await fixture({ "edit.txt": "old\n" });
    await f.write("edit.txt", "new\n");
    const original = hostGitExec.exec.bind(hostGitExec) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(hostGitExec, "exec").mockImplementation((async (...call: unknown[]) => {
      const result = await original(...call);
      if ((call[1] as string[]).includes("status")) {
        spy.mockImplementation(original as never);
        await rm(join(f.cwd, "edit.txt"));
        await f.write("edit.txt/inner.txt", "inner\n");
      }
      return result;
    }) as never);
    await f.begin("race");
  });

  it("keeps the executable bit", async () => {
    const f = await fixture({ "run.sh": "one\n", "plain.txt": "one\n" });
    await f.git(["update-index", "--chmod=+x", "run.sh"]);
    if (process.platform !== "win32") await chmod(join(f.cwd, "run.sh"), 0o755);
    await f.git(["commit", "-qm", "executable"]);
    await f.write("run.sh", "two\n");
    await f.write("plain.txt", "two\n");
    if (process.platform !== "win32") await chmod(join(f.cwd, "plain.txt"), 0o755);
    expect(await f.begin("modes")).not.toContain("add");
  });

  it.each([
    [
      "line endings Git converts",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        await f.git(["config", "core.autocrlf", "true"]);
        await f.write("edit.txt", "one\r\ntwo\r\n");
      },
    ],
    [
      "an attribute that changes stored bytes",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        await f.write("sub/.gitattributes", "*.txt ident\n");
        await f.write("sub/id.txt", "$Id: 0123 $\n");
      },
    ],
    [
      "an indexed attributes file that is missing on disk",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        await f.write(".gitattributes", "*.txt ident\n");
        await f.git(["add", ".gitattributes"]);
        await f.git(["commit", "-qm", "attributes"]);
        await rm(join(f.cwd, ".gitattributes"));
        await f.write("edit.txt", "$Id: 0123 $\n");
      },
    ],
    [
      "attributes named in the configuration",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        await writeFile(join(f.cwd, "..", "attributes"), "*.txt ident\n");
        await f.git(["config", "core.attributesFile", join(f.cwd, "..", "attributes")]);
        await f.write("edit.txt", "$Id: 0123 $\n");
      },
    ],
    [
      "staged changes",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        await f.write("staged.txt", "staged\n");
        await f.git(["add", "staged.txt"]);
        await f.write("staged.txt", "edited again\n");
      },
    ],
    [
      "attributes that an included file adds on another branch",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        const beside = (name: string) => join(f.cwd, "..", name).replaceAll("\\", "/");
        await writeFile(beside("attributes"), "*.txt ident\n");
        await writeFile(beside("included"), `[core]\n\tattributesFile = ${beside("attributes")}\n`);
        await writeFile(
          beside(".gitconfig"),
          `[includeIf "onbranch:attrs"]\n\tpath = ${beside("included")}\n`,
        );
        vi.stubEnv("HOME", beside("."));
        await f.write("edit.txt", "$Id: 0123 $\n");
        await f.begin("before");
        await f.git(["checkout", "-qb", "attrs"]);
      },
    ],
    [
      "settings that only `git config` reads from another file",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        await writeFile(join(f.cwd, "..", "attributes"), "*.txt ident\n");
        await f.git(["config", "core.attributesFile", join(f.cwd, "..", "attributes")]);
        await writeFile(join(f.cwd, "..", "empty"), "");
        vi.stubEnv("GIT_CONFIG", join(f.cwd, "..", "empty"));
        await f.write("edit.txt", "$Id: 0123 $\n");
      },
    ],
    [
      "a folder whose name changed only by case",
      async (f: Awaited<ReturnType<typeof fixture>>) => {
        await rename(join(f.cwd, "sub"), join(f.cwd, "Sub"));
        await f.write("Sub/new.txt", "new\n");
        // Without it, Linux has a removed and an added folder, which is no special case there.
        await f.write("SUB2", "x\n");
      },
    ],
  ] as const)("leaves %s to Git", async (name, change) => {
    const f = await fixture({ "edit.txt": "old\n", "sub/id.txt": "id\n" });
    await change(f);
    const commands = await f.begin("fallback");
    if (process.platform !== "linux" || !name.includes("only by case"))
      expect(commands).toContain("add");
  });

  it.skipIf(process.platform === "win32")("leaves links to Git", async () => {
    const f = await fixture({ "edit.txt": "old\n", "sub/id.txt": "id\n" });
    await symlink("edit.txt", join(f.cwd, "link"));
    await rm(join(f.cwd, "sub"), { recursive: true });
    // A link that leaves the checkout refuses the whole checkpoint.
    await f.write("elsewhere/id.txt", "other\n");
    await symlink("elsewhere", join(f.cwd, "sub"));
    expect(await f.begin("links")).toContain("add");
  });
});
