import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  forgetSessionCommands,
  reportSessionCommands,
} from "../../src/integrations/harness/core/reportedCommands";
import { hostProviderCommand, providerCommandFrom, readSavedCommands } from "./provider-command";
import * as skills from "./skills";

vi.mock("./skills", async (original) => {
  const actual = await original<typeof import("./skills")>();
  return {
    ...actual,
    listHostSkillCandidatesAsync: vi.fn(actual.listHostSkillCandidatesAsync),
  };
});

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "bycoda-command-"));
});
afterEach(async () => {
  forgetSessionCommands("chat");
  await rm(cwd, { recursive: true, force: true });
});

const check = (text: string, harness: "claude" | "codex" | "omp" = "claude") =>
  hostProviderCommand(text, { id: "chat", cwd, harness });

it("knows saved and reported commands, and takes a path as text", async () => {
  await mkdir(join(cwd, ".claude/commands"), { recursive: true });
  await writeFile(join(cwd, ".claude/commands/shop-ship.md"), "Ship it");
  reportSessionCommands("chat", [{ name: "shop-check", kind: "command" }]);
  expect(await check("/shop-ship now")).toBe("yes");
  expect(await check("/shop-check")).toBe("yes");
  expect(await check("/src looks wrong, fix it")).toBe("no");
});

it("uses the rule of each provider", async () => {
  it("is not sure when the saved names cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(skills.listHostSkillCandidatesAsync).mockRejectedValueOnce(new Error("unreadable"));
    expect(await check("/src looks wrong")).toBe("maybe");
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  expect(await check("/goal ship it", "codex")).toBe("yes");
  expect(await check("/src looks wrong", "codex")).toBe("no");
  expect(await check("/src looks wrong", "omp")).toBe("maybe");
});

it("checks names that were read before, without reading again", async () => {
  await mkdir(join(cwd, ".claude/commands"), { recursive: true });
  await writeFile(join(cwd, ".claude/commands/shop-ship.md"), "Ship it");
  const chat = { id: "chat", cwd, harness: "claude" as const };
  const saved = await readSavedCommands("/shop-ship", chat);
  vi.mocked(skills.listHostSkillCandidatesAsync).mockClear();
  expect(providerCommandFrom("/shop-ship now", chat, saved)).toBe("yes");
  expect(providerCommandFrom("/src looks wrong", chat, saved)).toBe("no");
  expect(providerCommandFrom("/shop-ship", { ...chat, cwd: `${cwd}-moved` }, saved)).toBe("maybe");
  expect(providerCommandFrom("/shop-ship", chat, undefined)).toBe("maybe");
  expect(providerCommandFrom("Fix it", chat, undefined)).toBe("no");
  expect(await readSavedCommands("Fix it", chat)).toBeUndefined();
  expect(skills.listHostSkillCandidatesAsync).not.toHaveBeenCalled();
});
