import { afterEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeMemory,
  resetClaudeSkillsForTest,
} from "../../src/integrations/harness/providers/claude/claudeSkills";
import { connectClaudeSkills } from "./claude-skill-launch";

let root = "";
afterEach(() => {
  resetClaudeSkillsForTest();
  rmSync(root, { recursive: true, force: true });
});

it("keeps one memory file per text, so a changed text never alters an open conversation", async () => {
  root = mkdtempSync(join(tmpdir(), "bycoda-claude-memory-"));
  connectClaudeSkills(root);
  const file = async (text: string) => (await claudeMemory(text, "/repo", []))!.dir;
  const first = await file("Use bykit.");
  expect(readFileSync(join(first, "CLAUDE.md"), "utf8")).toBe("Use bykit.\n");
  expect(await file("Use bykit.")).toBe(first);
  const second = await file("Use bykit find.");
  expect(second).not.toBe(first);
  expect(readFileSync(join(first, "CLAUDE.md"), "utf8")).toBe("Use bykit.\n");
  expect(await claudeMemory("", "/repo", [])).toBeUndefined();
});
