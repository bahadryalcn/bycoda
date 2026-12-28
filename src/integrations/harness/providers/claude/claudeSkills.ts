import type { HarnessSessionInput } from "../../core/types";
import type { ReportedCommand } from "../../core/reportedCommands";
import { leanContext } from "../../core/nativeToolLimits";
import type { ClaudeSkillDelivery } from "./claudeSpawnInput";

/** The Host builds the skill list of a launch and learns what Claude then really lists. */
export type ClaudeSkillPort = {
  prepare(
    input: Pick<HarnessSessionInput, "cwd" | "providerAccountId" | "skillPolicy"> & {
      installedSkills: NonNullable<HarnessSessionInput["installedSkills"]>;
    },
  ): Promise<ClaudeSkillDelivery>;
  observed?(report: { cwd: string; providerAccountId?: string; missing: string[] }): void;
  /** A folder with this text as its `CLAUDE.md`. One text always has the same folder. */
  memoryDir?(text: string): Promise<string>;
};
let port: ClaudeSkillPort | undefined;

export function configureClaudeSkills(value: ClaudeSkillPort | undefined): void {
  port = value;
}

/** Rejects when a disabled skill could not be taken away: the turn must not start with it. */
export async function claudeSkillDelivery(
  input: HarnessSessionInput,
): Promise<ClaudeSkillDelivery | undefined> {
  if (!port || !input.installedSkills || leanContext(input.modelSettings)) return undefined;
  return port.prepare({
    cwd: input.cwd,
    providerAccountId: input.providerAccountId,
    skillPolicy: input.skillPolicy,
    installedSkills: input.installedSkills,
  });
}

const slashed = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
const inside = (path: string, dir: string) =>
  `${slashed(path)}/`.toLowerCase().startsWith(`${slashed(dir)}/`.toLowerCase());

/**
 * Claude reads the memory files of every added folder or of none. The owner's extra folders keep
 * theirs unread, as without a memory folder; those around the project are read by Claude anyway.
 */
export function claudeMemoryExcludes(cwd: string, additionalDirs: readonly string[]): string[] {
  return additionalDirs
    .filter((dir) => !inside(cwd, dir) && !inside(dir, cwd))
    .flatMap((dir) =>
      ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules/**"].map(
        (file) => `${slashed(dir)}/${file}`,
      ),
    );
}

/** Undefined when there is no text, or no Host that can keep the file. */
export async function claudeMemory(
  text: string,
  cwd: string,
  additionalDirs: readonly string[],
): Promise<{ dir: string; excludes: string[] } | undefined> {
  if (!text || !port?.memoryDir) return undefined;
  try {
    return { dir: await port.memoryDir(text), excludes: claudeMemoryExcludes(cwd, additionalDirs) };
  } catch (error) {
    console.warn("[claude] could not keep the memory file:", error);
    return undefined;
  }
}

/**
 * What Claude's `init` proves about the skills this launch offered. A skill counts as enabled only
 * when Claude itself lists it, under bycoda's name too when a folder gave it another one.
 */
export function observeClaudeSkills(
  commands: ReportedCommand[],
  skills: ClaudeSkillDelivery | undefined,
  source: { cwd: string; providerAccountId?: string },
): ReportedCommand[] {
  if (!skills) return commands;
  const listed = new Set(commands.map((command) => command.name));
  const offered = Object.entries(skills.offered);
  port?.observed?.({
    ...source,
    missing: offered.filter(([, name]) => !listed.has(name)).map(([name]) => name),
  });
  const known = new Map(offered.map(([name, listedAs]) => [listedAs, name]));
  return commands.flatMap((command) => {
    const name = known.get(command.name);
    if (!name) return [command];
    const skill: ReportedCommand = { ...command, kind: "skill", enabled: true };
    return name === command.name ? [skill] : [skill, { ...skill, name }];
  });
}

/**
 * Claude records the system prompt of a conversation's first request and repeats that record on
 * every resume, so instructions that changed since (bykit turned off, new guidance) never arrive.
 * The record is used only while it is known to hold the current text.
 */
const recordedInstructions = new Map<string, string>(); // By bycoda session.
let snapshotSwitchMissing = false;

export function claudeSnapshotArgs(
  sessionId: string,
  resuming: boolean,
  instructions: string,
): string[] {
  if (!resuming) {
    if (recordedInstructions.size >= 512)
      recordedInstructions.delete(recordedInstructions.keys().next().value!);
    recordedInstructions.set(sessionId, instructions);
    return [];
  }
  return snapshotSwitchMissing || recordedInstructions.get(sessionId) === instructions
    ? []
    : ["--system-prompt-snapshot", "off"];
}

/** A compaction makes Claude record the prompt again, with text this module cannot know. */
export function forgetClaudeSnapshot(sessionId: string): void {
  recordedInstructions.delete(sessionId);
}

/** True once: Claude Code before 2.1.257 has no such option, so the launch runs again without it. */
export function claudeSnapshotRefused(failure: unknown): boolean {
  if (snapshotSwitchMissing || !/unknown option.*--system-prompt-snapshot/i.test(String(failure)))
    return false;
  snapshotSwitchMissing = true;
  return true;
}

/** Exported for tests. */
export function resetClaudeSkillsForTest(): void {
  recordedInstructions.clear();
  snapshotSwitchMissing = false;
  port = undefined;
}
