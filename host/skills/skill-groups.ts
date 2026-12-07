import { lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";

export type HostSkillGroup = {
  id: string;
  name: string;
  invocation?: string;
  skillNames: string[];
  source: "ai" | "manual";
  updatedAt: number;
};

const INVOCATION_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_GROUPS = 200;
const MAX_GROUP_SKILLS = 200;

function groupsDir(home: string): string {
  return join(home, ".bycoda-host");
}

function groupsFile(home: string): string {
  return join(groupsDir(home), "skill-groups.json");
}

function parseGroups(value: unknown): HostSkillGroup[] {
  if (!Array.isArray(value) || value.length > MAX_GROUPS) throw new Error("Invalid skill groups");
  const ids = new Set<string>();
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error("Invalid skill groups");
    const row = entry as Record<string, unknown>;
    if (
      typeof row.id !== "string" ||
      !row.id ||
      row.id.length > 200 ||
      ids.has(row.id) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      row.name.trim().length > 240 ||
      (row.invocation !== undefined &&
        (typeof row.invocation !== "string" ||
          row.invocation.length > 64 ||
          !INVOCATION_RE.test(row.invocation))) ||
      !Array.isArray(row.skillNames) ||
      row.skillNames.length > MAX_GROUP_SKILLS ||
      !row.skillNames.every(
        (name) => typeof name === "string" && !!name.trim() && name.length <= 300,
      ) ||
      (row.source !== "ai" && row.source !== "manual") ||
      typeof row.updatedAt !== "number" ||
      !Number.isFinite(row.updatedAt)
    )
      throw new Error("Invalid skill groups");
    ids.add(row.id);
    return {
      id: row.id,
      name: row.name.trim(),
      ...(typeof row.invocation === "string" ? { invocation: row.invocation } : {}),
      skillNames: [...new Set(row.skillNames as string[])],
      source: row.source,
      updatedAt: row.updatedAt,
    };
  });
}

async function groupsExistAsync(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Reads saved desktop skill groups synced to this machine's Host. */
export async function readSkillGroupsAsync(home = homedir()): Promise<HostSkillGroup[]> {
  const file = groupsFile(home);
  const result = await readStateFile(file, (text) => parseGroups(JSON.parse(text)), {
    quarantine: true,
  });
  if (result.status === "ok") return result.value;
  if (result.status === "missing" && !(await groupsExistAsync(file))) return [];
  throw new Error("Could not read saved skill groups.");
}

/** Atomically stores validated desktop skill groups on this machine's Host. */
export async function saveSkillGroupsAsync(
  value: unknown,
  home = homedir(),
): Promise<HostSkillGroup[]> {
  const groups = parseGroups(value);
  await mkdir(groupsDir(home), { recursive: true });
  await writeFileAtomic(groupsFile(home), JSON.stringify(groups), { mode: 0o600 });
  return groups;
}
