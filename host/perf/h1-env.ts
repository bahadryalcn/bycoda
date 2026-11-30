// Imported first by the entry so these variables are set before any Host module reads them.
// The harness never touches the owner's profile: every user-profile location points into the
// run's own temp folder, and the desktop import and desktop database are switched off.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type H1Options = {
  scenario: string;
  repeats: number | undefined;
  seconds: number | undefined;
  seed: number;
  profile: boolean;
  smoke: boolean;
  explain: boolean;
  /** Folder this run owns; the launcher created it and removes it. */
  root: string;
  /** Where the fork writes its raw result. */
  rawOut: string;
  /** Where `.cpuprofile` files go when `profile` is set. */
  profileDir: string;
  params: Record<string, string>;
};

export function readOptions(): H1Options {
  const text = process.env.BYCODA_H1_OPTIONS;
  if (!text)
    throw new Error("BYCODA_H1_OPTIONS is not set; start the harness with host/perf/run.mjs.");
  return JSON.parse(text) as H1Options;
}

const options = process.env.BYCODA_H1_OPTIONS ? readOptions() : undefined;
if (options) {
  const home = join(options.root, "home");
  mkdirSync(home, { recursive: true });
  process.env.BYCODA_DESKTOP_IMPORT = "0";
  process.env.BYCODA_DESKTOP_DB = join(options.root, "absent-desktop.db");
  for (const name of [
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
  ])
    process.env[name] = home;
  process.env.BYCODA_H1 = "1";
}
