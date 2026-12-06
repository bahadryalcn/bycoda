import { readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import bycoda from "./bycoda/SKILL.md?raw";
import bycodaWork from "./bycoda/references/work.md?raw";
import bycodaWorkspace from "./bycoda/references/workspace.md?raw";
import bycodaRuntime from "./bycoda/references/runtime.md?raw";
import bycodaInboxSocial from "./bycoda/references/inbox-social.md?raw";
import bycodaLiveStream from "./bycoda/references/live-stream.md?raw";
import bycodaSkillRouter from "./bycoda-skill-router/SKILL.md?raw";
import bycodaMissingSkills from "./bycoda-skill-router/references/missing-skills.md?raw";
import bykit from "./bykit/SKILL.md?raw";
import { appSkillsRoot } from "../skills/skills";
import { writeFileAtomicSync } from "../storage/atomic-write";

/** App-owned skills bundled into the host, keyed by skill folder then relative path. */
export const APP_SKILLS: Record<string, Record<string, string>> = {
  bycoda: {
    "SKILL.md": bycoda,
    "references/work.md": bycodaWork,
    "references/workspace.md": bycodaWorkspace,
    "references/runtime.md": bycodaRuntime,
    "references/inbox-social.md": bycodaInboxSocial,
    "references/live-stream.md": bycodaLiveStream,
  },
  "bycoda-skill-router": {
    "SKILL.md": bycodaSkillRouter,
    "references/missing-skills.md": bycodaMissingSkills,
  },
  bykit: {
    "SKILL.md": bykit,
  },
};

/** Mirror the bundled skills on disk so every provider and skills.read sees this version. */
export function installAppSkills(home = homedir()): void {
  const root = appSkillsRoot(home);
  for (const [name, files] of Object.entries(APP_SKILLS)) {
    const dir = join(root, name);
    for (const [path, text] of Object.entries(files)) {
      const file = join(dir, path);
      let current: string | undefined;
      try {
        current = readFileSync(file, "utf8");
      } catch {
        /* first install */
      }
      if (current === text) continue;
      writeFileAtomicSync(file, text, { mode: 0o644 });
    }
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      if (!(relative(dir, file).replace(/\\/g, "/") in files)) rmSync(file, { force: true });
    }
  }
}
