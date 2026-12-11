import { mkdir, mkdtemp, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readBrowserUploadFiles, sameFile } from "./browser-upload";

let base: string;
let root: string;
let outside: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "bycoda-upload-"));
  root = join(base, "project");
  outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
});
afterEach(() => rm(base, { recursive: true, force: true }));

it("reads regular files inside the root as buffers with name and type", async () => {
  await mkdir(join(root, "nested"));
  await writeFile(join(root, "nested", "photo.PNG"), "png-bytes");
  await writeFile(join(root, "notes.unknown"), "n");
  const files = await readBrowserUploadFiles(root, [
    join(root, "nested", "photo.PNG"),
    join(root, "notes.unknown"),
  ]);
  expect(files.map(({ name, mimeType }) => ({ name, mimeType }))).toEqual([
    { name: "photo.PNG", mimeType: "image/png" },
    { name: "notes.unknown", mimeType: "application/octet-stream" },
  ]);
  expect(files[0].buffer.toString()).toBe("png-bytes");
});

it("refuses paths outside the root, relative paths, directories and missing files", async () => {
  await writeFile(join(outside, "secret.txt"), "secret");
  await writeFile(join(root, "ok.txt"), "ok");
  await mkdir(join(root, "folder"));
  const refused = (paths: unknown) =>
    expect(readBrowserUploadFiles(root, paths)).rejects.toThrow("BROWSER_UPLOAD_PATH:");
  await refused([join(outside, "secret.txt")]);
  // A sibling folder that merely shares the root's name as a prefix is outside too.
  await mkdir(`${root}-copy`);
  await writeFile(join(`${root}-copy`, "x.txt"), "x");
  await refused([join(`${root}-copy`, "x.txt")]);
  await refused([`${root}${sep}..${sep}outside${sep}secret.txt`]);
  await refused(["ok.txt"]);
  await refused([join(root, "folder")]);
  await refused([join(root, "missing.txt")]);
  await refused([root]);
  await refused([]);
  await refused("ok.txt");
  await refused([join(root, "ok.txt"), 5]);
  await refused([`${join(root, "ok.txt")}\0`]);
  await refused(Array.from({ length: 11 }, () => join(root, "ok.txt")));
  await refused([join(root, "ok.txt"), join(outside, "secret.txt")]);
});

it("refuses an unavailable or relative root", async () => {
  await writeFile(join(root, "ok.txt"), "ok");
  for (const bad of [undefined, "", "relative/root", join(base, "gone")])
    await expect(readBrowserUploadFiles(bad, [join(root, "ok.txt")])).rejects.toThrow(
      "BROWSER_UPLOAD_PATH:",
    );
});

it("refuses a symbolic link that leaves the root", async () => {
  await writeFile(join(outside, "secret.txt"), "secret");
  try {
    await symlink(join(outside, "secret.txt"), join(root, "link.txt"));
    await symlink(outside, join(root, "dir-link"), "junction");
  } catch {
    // shortcut: creating links needs a privilege some Windows accounts lack; CI runs them elsewhere.
    return;
  }
  await expect(readBrowserUploadFiles(root, [join(root, "link.txt")])).rejects.toThrow(
    "inside the project folder",
  );
  await expect(
    readBrowserUploadFiles(root, [join(root, "dir-link", "secret.txt")]),
  ).rejects.toThrow("inside the project folder");
});

it("allows a link whose real file stays inside the root", async () => {
  await writeFile(join(root, "real.txt"), "real");
  try {
    await symlink(join(root, "real.txt"), join(root, "alias.txt"));
  } catch {
    return;
  }
  const [file] = await readBrowserUploadFiles(root, [join(root, "alias.txt")]);
  expect(file.name).toBe("real.txt");
  expect(file.buffer.toString()).toBe("real");
});

it("refuses more than 50 MiB in total before reading the excess", async () => {
  const big = join(root, "big.bin");
  await writeFile(big, "");
  await truncate(big, 30 * 1024 * 1024);
  await expect(readBrowserUploadFiles(root, [big])).resolves.toHaveLength(1);
  await expect(readBrowserUploadFiles(root, [big, big])).rejects.toThrow("50 MiB");
});

it("accepts a file whose name merely starts with two dots but refuses a parent segment", async () => {
  await writeFile(join(root, "..notes.txt"), "dots");
  const [file] = await readBrowserUploadFiles(root, [join(root, "..notes.txt")]);
  expect(file.buffer.toString()).toBe("dots");
  await writeFile(join(outside, "x.txt"), "x");
  await expect(
    readBrowserUploadFiles(root, [`${root}${sep}..${sep}outside${sep}x.txt`]),
  ).rejects.toThrow("inside the project folder");
});

it("tells whether an opened handle is still the file the checked path names", async () => {
  await writeFile(join(root, "a.txt"), "a");
  await writeFile(join(root, "b.txt"), "b");
  const [a, a2, b] = await Promise.all(
    ["a.txt", "a.txt", "b.txt"].map((name) => stat(join(root, name), { bigint: true })),
  );
  expect(sameFile(a, a2)).toBe(true);
  expect(sameFile(a, b)).toBe(false);
  expect(sameFile(a, { ...a, dev: a.dev + 1n })).toBe(false);
  // 64-bit Windows NTFS file indices exceed Number.MAX_SAFE_INTEGER and collapse as floats.
  expect(sameFile({ dev: 1n, ino: 14073748835532801n }, { dev: 1n, ino: 14073748835532802n })).toBe(
    false,
  );
});
