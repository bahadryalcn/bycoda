import { createHash } from "node:crypto";
import { mkdir, stat, utimes } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  configureClaudeSkills,
  type ClaudeSkillPort,
} from "../../src/integrations/harness/providers/claude/claudeSkills";
import { EMPTY_SKILL_POLICY } from "../../src/integrations/harness/core/skillPolicy";
import { writeFileAtomic } from "../storage/atomic-write";
import { providerAccountDir } from "../providers/provider-accounts";
import { prepareClaudeSkills, pruneClaudeSkillViews } from "./claude-skill-view";
import { recordSkillReach } from "./skill-reach";

/** The profile folder one Claude launch uses; undefined when the account is not on this Host. */
export async function claudeConfigDir(accountId?: string): Promise<string | undefined> {
  if (!accountId || accountId === "default")
    return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  return /^[A-Za-z0-9_-]{1,80}$/.test(accountId)
    ? ((await providerAccountDir("claude", accountId)) ?? undefined)
    : undefined;
}

/** Every regular Claude launch of this Host gets the skills that are on, whatever its account. */
export function connectClaudeSkills(dataDir: string): ClaudeSkillPort {
  const root = join(dataDir, "skill-views");
  const port: ClaudeSkillPort = {
    async prepare({ cwd, providerAccountId, skillPolicy, installedSkills }) {
      const configDir = await claudeConfigDir(providerAccountId);
      if (!configDir) throw new Error("This Claude account is not available on this computer.");
      return prepareClaudeSkills({
        root,
        configDir,
        cwd,
        policy: skillPolicy ?? EMPTY_SKILL_POLICY,
        skills: installedSkills,
      });
    },
    observed: ({ cwd, providerAccountId, missing }) =>
      recordSkillReach({ provider: "claude", accountId: providerAccountId, cwd, missing }),
    async memoryDir(text) {
      // Named by its text, so another conversation's change never rewrites a file in use, and
      // pruned with the views once no launch has used it for a month.
      const dir = join(
        root,
        createHash("sha256").update(`memory\0${text}`).digest("hex").slice(0, 16),
      );
      await mkdir(dir, { recursive: true });
      const file = join(dir, "CLAUDE.md");
      if (!(await stat(file).catch(() => null))) await writeFileAtomic(file, `${text}\n`);
      const now = new Date();
      await utimes(dir, now, now);
      return dir;
    },
  };
  configureClaudeSkills(port);
  // Best effort: a view that stays is only a folder of links.
  void pruneClaudeSkillViews(root).catch((error) =>
    console.warn("[host] could not remove old skill views:", error),
  );
  return port;
}
