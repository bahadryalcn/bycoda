import { statSync } from "node:fs";
import { win32 } from "node:path";

export type DirectGit = { file: string; env: { PATH: string; MSYSTEM: string } };
type Env = Readonly<Record<string, string | undefined>>;

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/**
 * Git for Windows puts a launcher (`cmd\git.exe`) on PATH that prepares the environment and then
 * starts the real program: two processes per command. This finds the real program behind the
 * launcher and the environment the launcher would give it. `undefined` for any other layout.
 */
export function directGitFrom(
  path: string,
  exists: (path: string) => boolean = isFile,
  home?: string,
): DirectGit | undefined {
  const launcher = path
    .split(";")
    .map((entry) => entry.replace(/^"|"$/g, ""))
    .find((entry) => entry && exists(win32.join(entry, "git.exe")));
  if (!launcher || win32.basename(launcher).toLowerCase() !== "cmd") return undefined;
  const base = win32.dirname(win32.resolve(launcher));
  for (const system of ["ucrt64", "mingw64", "clangarm64", "mingw32"]) {
    const bin = win32.join(base, system, "bin");
    const file = win32.join(bin, "git.exe");
    if (!exists(file)) continue;
    return {
      file,
      env: {
        // The launcher adds the user's own tools too: hooks and filters may live there.
        PATH: [
          bin,
          win32.join(base, "usr", "bin"),
          ...(home ? [win32.join(home, "bin")] : []),
          path,
        ].join(";"),
        MSYSTEM: system.toUpperCase(),
      },
    };
  }
  return undefined;
}

let found: { path: string; git: DirectGit | undefined } | undefined;

/**
 * How to start the real Git program for a caller's environment overrides, or `undefined` to
 * start `git` as usual: another platform or layout, or a caller with a PATH of its own.
 */
export function directGit(overrides: Env = {}): { file: string; env: Env } | undefined {
  if (process.platform !== "win32") return undefined;
  const path = process.env.PATH ?? "";
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(overrides)) {
    // Many callers pass on the whole Host environment, where the key is spelled `Path`.
    if (key.toUpperCase() !== "PATH") env[key] = value;
    else if (value !== path) return undefined;
  }
  // A Git update can move the program while the Host runs.
  if (found?.path !== path || (found.git && !isFile(found.git.file))) {
    let git: DirectGit | undefined;
    try {
      git = directGitFrom(path, isFile, process.env.HOME || process.env.USERPROFILE);
    } catch {
      // An unreadable PATH entry: the launcher still works.
    }
    found = { path, git };
  }
  return found.git && { file: found.git.file, env: { ...env, ...found.git.env } };
}
