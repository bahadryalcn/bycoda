import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const unreadable = vi.hoisted(() => new Set<string>());
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: (path: string, ...options: unknown[]) =>
      unreadable.has(path)
        ? Promise.reject(new Error("EACCES"))
        : (actual.readdir as (...input: unknown[]) => Promise<unknown>)(path, ...options),
  };
});

import {
  indexHostFiles,
  invalidateHostFilePaths,
  listAllHostFiles,
  listHostFiles,
  searchHostFiles,
} from "./workspace";

const roots: string[] = [];
function folder() {
  const root = mkdtempSync(join(tmpdir(), "bycoda-file-index-"));
  roots.push(root);
  return root;
}
function repository() {
  const root = mkdtempSync(join(tmpdir(), "bycoda-file-index-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, windowsHide: true });
  git("init", "-q");
  writeFileSync(join(root, "kept.txt"), "kept\n");
  writeFileSync(join(root, "deleted.txt"), "tracked\n");
  git("add", "--", "kept.txt", "deleted.txt");
  unlinkSync(join(root, "deleted.txt"));
  return root;
}

afterEach(() => {
  unreadable.clear();
  for (const root of roots.splice(0)) {
    invalidateHostFilePaths(root);
    if (!resolve(root).startsWith(resolve(join(tmpdir(), "bycoda-file-index-"))))
      throw new Error("Unsafe fixture cleanup");
    rmSync(root, { recursive: true, force: true });
  }
});

it("sorts directories before files and compares the digits in each name numerically", async () => {
  const root = folder();
  for (const name of ["folder10", "Folder2"]) mkdirSync(join(root, name));
  for (const name of ["file10", "File2"]) writeFileSync(join(root, name), "");
  expect((await listHostFiles(root, "")).map((entry) => entry.name)).toEqual([
    "Folder2",
    "folder10",
    "File2",
    "file10",
  ]);
});

it("lets an abandoned file query leave without cancelling the shared scan", async () => {
  const root = folder();
  writeFileSync(join(root, "result.txt"), "");
  const controller = new AbortController();
  const first = searchHostFiles(root, "res", controller.signal);
  const next = searchHostFiles(root, "result");
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect((await next).map((entry) => entry.path)).toEqual(["result.txt"]);
});

it("lets an abandoned indexHostFiles caller leave without cancelling the shared scan", async () => {
  const root = folder();
  writeFileSync(join(root, "result.txt"), "");
  const controller = new AbortController();
  const first = indexHostFiles(root, controller.signal);
  const next = indexHostFiles(root);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(await next).toEqual(["result.txt"]);
});

it("stops scanning after the first 200 matching paths in index order", async () => {
  const root = folder();
  writeFileSync(join(root, "a.txt"), "");
  for (let i = 0; i < 205; i++) writeFileSync(join(root, `match-${i}.txt`), "");
  const paths = (await indexHostFiles(root)).filter((path) => path.startsWith("match-"));
  const fold = vi.spyOn(String.prototype, "toLocaleLowerCase");
  try {
    const matches = await searchHostFiles(root, " MATCH- ");
    expect(matches.map((entry) => entry.path)).toEqual(paths.slice(0, 200));
    expect(fold.mock.contexts).not.toContain(paths[200]);
  } finally {
    fold.mockRestore();
  }
});

it("excludes deleted tracked paths while retaining existing and untracked files", async () => {
  const root = repository();
  writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(root, "ignored.txt"), "ignored\n");
  writeFileSync(join(root, "new.txt"), "new\n");
  expect((await indexHostFiles(root)).sort()).toEqual([".gitignore", "kept.txt", "new.txt"]);
  expect(await searchHostFiles(root, "deleted")).toEqual([]);
});

it("indexes a recreated tracked file after the cached list is invalidated", async () => {
  const root = repository();
  expect(await indexHostFiles(root)).not.toContain("deleted.txt");
  writeFileSync(join(root, "deleted.txt"), "restored\n");
  invalidateHostFilePaths(root);
  expect(await indexHostFiles(root)).toContain("deleted.txt");
  expect(await searchHostFiles(root, "deleted")).toMatchObject([{ path: "deleted.txt" }]);
});

it("indexes nested repositories and linked workspace checkouts with their own ignores", async () => {
  const root = repository();
  const source = repository();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, windowsHide: true });
  git(source, "add", "-A");
  git(
    source,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "fixture",
  );
  mkdirSync(join(root, "packages"));
  mkdirSync(join(root, "packages/plain"));
  writeFileSync(join(root, "packages/plain/package.ts"), "workspace package");
  const nested = join(root, "packages/nested");
  mkdirSync(nested);
  git(nested, "init", "-q");
  writeFileSync(join(nested, "nested.ts"), "nested");
  writeFileSync(join(nested, ".gitignore"), "secret.txt\nnode_modules/\n");
  writeFileSync(join(nested, "secret.txt"), "private");
  mkdirSync(join(nested, "node_modules"));
  writeFileSync(join(nested, "node_modules/dependency.js"), "dependency");
  git(source, "worktree", "add", "-qb", "linked", join(root, "packages/linked"));
  const files = await indexHostFiles(root);
  expect(files).toContain("packages/plain/package.ts");
  expect(files).toContain("packages/nested/nested.ts");
  expect(files).toContain("packages/linked/kept.txt");
  expect(files).not.toContain("packages/nested/");
  expect(
    files.some(
      (path) =>
        path.includes("secret.txt") || path.includes("node_modules/") || path.endsWith("/.git"),
    ),
  ).toBe(false);
});

it("indexes initialized Git submodules instead of their directory entries", async () => {
  const root = repository();
  const source = repository();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, windowsHide: true });
  git(source, "add", "-A");
  git(
    source,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "fixture",
  );
  git(
    root,
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    "-q",
    source,
    "modules/library",
  );
  writeFileSync(join(root, "modules/library/untracked.ts"), "new");
  const files = await indexHostFiles(root);
  expect(files).toContain("modules/library/kept.txt");
  expect(files).toContain("modules/library/untracked.ts");
  expect(files).not.toContain("modules/library");
});

it("honors nested repository ignores when the selected workspace is not a repository", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-file-index-"));
  roots.push(root);
  const nested = join(root, "package");
  mkdirSync(nested);
  execFileSync("git", ["init", "-q"], { cwd: nested, windowsHide: true });
  writeFileSync(join(nested, ".gitignore"), "secret.txt\n");
  writeFileSync(join(nested, "secret.txt"), "private");
  writeFileSync(join(nested, "visible.ts"), "visible");
  expect((await indexHostFiles(root)).sort()).toEqual(["package/.gitignore", "package/visible.ts"]);
});

describe("whether the list is complete", () => {
  it("says so for a folder and a repository whose files are all listed", async () => {
    const plain = folder();
    mkdirSync(join(plain, "docs"));
    writeFileSync(join(plain, "docs/intro.md"), "");
    expect(await listAllHostFiles(plain)).toEqual({ paths: ["docs/intro.md"], complete: true });
    const root = repository();
    expect(await listAllHostFiles(root)).toEqual({ paths: ["kept.txt"], complete: true });
  });

  it.each(["", "docs"])("is false when the folder %j cannot be read", async (name) => {
    const root = folder();
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs/intro.md"), "");
    unreadable.add(resolve(root, name));
    expect(await listAllHostFiles(root)).toEqual({ paths: [], complete: false });
    // Also from the cache, and the list for display still works.
    expect(await listAllHostFiles(root)).toMatchObject({ complete: false });
    expect(await indexHostFiles(root)).toEqual([]);
  });

  it("is false when the scan stops at its limit before every folder is read", async () => {
    const root = folder();
    for (const name of ["a", "b"]) {
      mkdirSync(join(root, name));
      for (let index = 0; index < 5_000; index++) writeFileSync(join(root, name, `${index}`), "");
    }
    const { paths, complete } = await listAllHostFiles(root);
    expect(paths).toHaveLength(5_000);
    expect(complete).toBe(false);
  }, 60_000);

  it("is false when a nested folder is listed only in part", async () => {
    // Git lists the nested repository only as a folder, and it has no files.
    const root = repository();
    mkdirSync(join(root, "docs"));
    execFileSync("git", ["init", "-q"], { cwd: join(root, "docs"), windowsHide: true });
    expect(await listAllHostFiles(root)).toEqual({ paths: ["kept.txt"], complete: false });

    const plain = folder();
    mkdirSync(join(plain, "docs"));
    execFileSync("git", ["init", "-q"], { cwd: join(plain, "docs"), windowsHide: true });
    expect(await listAllHostFiles(plain)).toEqual({ paths: [], complete: false });
  });

  it("is false when a folder is a link", async () => {
    const root = folder();
    symlinkSync(folder(), join(root, "docs"), "junction");
    expect(await listAllHostFiles(root)).toEqual({ paths: [], complete: false });
  });
});

it.each([false, true])(
  "is not complete in a folder that its outer repository ignores (tracked file: %s)",
  async (tracked) => {
    const outer = repository();
    const root = join(outer, "project");
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(outer, ".gitignore"), "project/\n");
    writeFileSync(join(root, "kept.md"), "");
    writeFileSync(join(root, "docs/intro.md"), "");
    if (tracked)
      execFileSync("git", ["add", "-f", "--", "project/kept.md"], {
        cwd: outer,
        windowsHide: true,
      });
    try {
      expect(await listAllHostFiles(root)).toEqual({
        paths: tracked ? ["kept.md"] : [],
        complete: false,
      });
    } finally {
      invalidateHostFilePaths(root);
    }
  },
);

it("stays complete in a normal subfolder and where .gitignore allows only some folders", async () => {
  const root = repository();
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), "");
  try {
    expect(await listAllHostFiles(join(root, "src"))).toEqual({ paths: ["a.ts"], complete: true });
    writeFileSync(join(root, ".gitignore"), "*\n!.gitignore\n!src/\n!src/**\n");
    for (const path of [root, join(root, "src")]) {
      invalidateHostFilePaths(path);
      expect(await listAllHostFiles(path)).toMatchObject({ complete: true });
    }
  } finally {
    invalidateHostFilePaths(root);
    invalidateHostFilePaths(join(root, "src"));
  }
});
