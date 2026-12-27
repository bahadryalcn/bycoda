import { win32 } from "node:path";
import { expect, it } from "vitest";
import { directGit, directGitFrom } from "./direct-git";

const has = (...files: string[]) => {
  const known = new Set(files.map((file) => win32.normalize(file).toLowerCase()));
  return (path: string) => known.has(win32.normalize(path).toLowerCase());
};

it("starts the program behind the Git for Windows launcher with the launcher's environment", () => {
  const path = "C:\\Windows;C:\\Program Files\\Git\\cmd";
  expect(
    directGitFrom(
      path,
      has("C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\ucrt64\\bin\\git.exe"),
    ),
  ).toEqual({
    file: "C:\\Program Files\\Git\\ucrt64\\bin\\git.exe",
    env: {
      PATH: `C:\\Program Files\\Git\\ucrt64\\bin;C:\\Program Files\\Git\\usr\\bin;${path}`,
      MSYSTEM: "UCRT64",
    },
  });
});

it("adds the user's own tools after Git's, as the launcher does", () => {
  const git = directGitFrom(
    "C:\\Git\\cmd",
    has("C:\\Git\\cmd\\git.exe", "C:\\Git\\mingw64\\bin\\git.exe"),
    "C:\\Users\\me",
  );
  expect(git?.env.PATH).toBe(
    "C:\\Git\\mingw64\\bin;C:\\Git\\usr\\bin;C:\\Users\\me\\bin;C:\\Git\\cmd",
  );
});

it("keeps the program on PATH when it is not that launcher", () => {
  expect(directGitFrom("C:\\Windows", has())).toBeUndefined();
  // A shim directory of a package manager.
  expect(directGitFrom("C:\\scoop\\shims", has("C:\\scoop\\shims\\git.exe"))).toBeUndefined();
  // The first match on PATH wins, even when a launcher follows it.
  expect(
    directGitFrom(
      "C:\\scoop\\shims;C:\\Git\\cmd",
      has("C:\\scoop\\shims\\git.exe", "C:\\Git\\cmd\\git.exe", "C:\\Git\\mingw64\\bin\\git.exe"),
    ),
  ).toBeUndefined();
});

it("leaves a caller with a PATH of its own alone", () => {
  expect(directGit({ Path: "C:\\elsewhere" })).toBeUndefined();
});
