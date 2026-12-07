import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSkillGroupsAsync, saveSkillGroupsAsync } from "./skill-groups";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("host skill groups storage", () => {
  it("returns empty when unset and persists validated groups atomically", async () => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-skill-groups-"));
    dirs.push(home);
    expect(await readSkillGroupsAsync(home)).toEqual([]);
    const saved = await saveSkillGroupsAsync(
      [
        {
          id: "g1",
          name: "Review Flow",
          invocation: "review-flow",
          skillNames: ["review", "check", "review"],
          source: "manual",
          updatedAt: 100,
        },
      ],
      home,
    );
    expect(saved).toEqual([
      {
        id: "g1",
        name: "Review Flow",
        invocation: "review-flow",
        skillNames: ["review", "check"],
        source: "manual",
        updatedAt: 100,
      },
    ]);
    expect(await readSkillGroupsAsync(home)).toEqual(saved);
  });

  it("rejects invalid group payloads", async () => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-skill-groups-"));
    dirs.push(home);
    await expect(
      saveSkillGroupsAsync(
        [
          {
            id: "g1",
            name: "Bad",
            invocation: "Bad!",
            skillNames: [],
            source: "manual",
            updatedAt: 1,
          },
        ],
        home,
      ),
    ).rejects.toThrow("Invalid skill groups");
  });
});
