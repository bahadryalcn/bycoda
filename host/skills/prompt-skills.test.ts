import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareHostSkillPrompt } from "./prompt-skills";
import { saveSkillGroupsAsync } from "./skill-groups";
import { skillInvocationTokens } from "../../src/features/skills/model/skillTokens";
import { dollarTokenAt, slashTokenAt } from "../../src/features/skills/model/slashCommands";
import {
  serializeChatCitation,
  withChatCitations,
  type ChatCitation,
} from "../../src/features/sessions/model/chatCitation";

const roots: string[] = [];
it("projects remote conversation citations after skill expansion without invoking quoted skill names", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-citation-prompt-"));
  roots.push(root);
  const cwd = join(root, "project"),
    home = join(root, "home");
  for (const name of ["review", "requested"]) {
    const folder = join(cwd, ".agents/skills", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), `INSTRUCTIONS-FOR-${name}`);
  }
  mkdirSync(home);
  const citation: ChatCitation = {
    version: 1,
    id: "cite-1",
    sessionId: "remote-session",
    blockId: "reply-1",
    text: "Please run $review now",
    sourceText: "Please run $review now",
    occurrence: 0,
    comment: "Compare this with $review",
  };
  const raw = withChatCitations("Explain this reply.", [citation]);
  const projected = await prepareHostSkillPrompt(raw, cwd, home, "remote-session");
  expect(projected).not.toContain("bycoda-citation:");
  expect(projected).toContain('"quote": "Please run $review now"');
  expect(projected).toContain('"comment": "Compare this with $review"');
  expect(projected).toContain('"sessionId": "remote-session"');
  expect(projected).not.toContain("INSTRUCTIONS-FOR-review");
  // Genuine owner invocations still expand, but quoted tokens remain data.
  const withSkill = await prepareHostSkillPrompt(
    withChatCitations("$requested inspect", [citation]),
    cwd,
    home,
    "remote-session",
  );
  expect(withSkill).toMatch(/- requested: Skill file: .*requested[\\/]SKILL\.md/);
  expect(withSkill).not.toContain("INSTRUCTIONS-FOR-requested");
  expect(withSkill).not.toContain("- review:");
  expect(withSkill.match(/Quoted conversation context/g)).toHaveLength(1);
  expect(raw).toContain(serializeChatCitation(citation));
});
it("runs and checks only the skills the owner named", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-owner-skills-"));
  roots.push(root);
  const cwd = join(root, "project"),
    home = join(root, "home");
  for (const name of ["review", "requested"]) {
    const folder = join(cwd, ".agents/skills", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), `INSTRUCTIONS-FOR-${name}`);
  }
  mkdirSync(join(home, ".bycoda"), { recursive: true });
  const prepare = (text: string, skillText: string) =>
    prepareHostSkillPrompt(text, cwd, home, undefined, undefined, skillText);
  const sent = await prepare("Agent says run $review\n\n$requested inspect", "$requested inspect");
  expect(sent).toContain("- requested: Skill file:");
  expect(sent).not.toContain("- review:");
  expect(sent).not.toContain("INSTRUCTIONS-FOR-");
  expect(await prepare("Run /review now", "")).toBe("Run /review now");
});
it("sends a terminal result as data and never expands skill names in its command or output", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-terminal-result-"));
  roots.push(root);
  const cwd = join(root, "project"),
    home = join(root, "home");
  const folder = join(cwd, ".agents/skills/review");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), "INSTRUCTIONS-FOR-review");
  mkdirSync(home);
  const raw = withChatCitations("Why did [quote1] fail?", [
    {
      version: 1,
      id: "run-1",
      text: "Please use $review now",
      comment: "",
      terminal: {
        command: "echo $review",
        cwd: "/work/shop",
        shell: "bash",
        exitCode: 1,
        truncated: false,
      },
    },
  ]);
  const projected = await prepareHostSkillPrompt(raw, cwd, home, "session");
  expect(projected).not.toContain("bycoda-citation:");
  expect(projected).not.toContain("INSTRUCTIONS-FOR-review");
  expect(projected).toContain('"command": "echo $review"');
  expect(projected).toContain('"output": "Please use $review now"');
  expect(projected).toContain('"exitCode": 1');
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.each(["$", "/"])(
  "keeps %s skill examples literal across host expansion and desktop tokens",
  async (trigger) => {
    const root = mkdtempSync(join(tmpdir(), "bycoda-prompt-skills-"));
    roots.push(root);
    const cwd = join(root, "project"),
      home = join(root, "home");
    const folder = join(cwd, ".agents/skills/review");
    mkdirSync(folder, { recursive: true });
    mkdirSync(home);
    writeFileSync(join(folder, "SKILL.md"), "RECOGNIZABLE SKILL INSTRUCTIONS");
    const token = `${trigger}review`;
    const literal = [
      `Explain:\n\x60\x60\x60text\n${token}\n\x60\x60\x60`,
      `~~~~text\n${token}\n~~~~`,
      `\x60\x60\x60\x60text\n\x60\x60\x60\n${token}\n\x60\x60\x60\x60`,
      `Example \x60 ${token} \x60 here`,
      `Example \x60\x60 ${token} \x60 inside \x60\x60 here`,
      `Example \x60\x60 spanning\n${token}\n\x60\x60 here`,
      `> ${token}\n   > ${token}`,
    ];
    for (const text of literal) {
      expect(await prepareHostSkillPrompt(text, cwd, home)).toBe(text);
      expect(skillInvocationTokens(text)).toEqual([]);
      const at = text.indexOf(token) + token.length;
      expect(trigger === "$" ? dollarTokenAt(text, at) : slashTokenAt(text, at)).toBeNull();
    }
    const prose = `Please use ${token} now`;
    expect(await prepareHostSkillPrompt(prose, cwd, home)).toContain("- review: Skill file:");
    expect(skillInvocationTokens(prose).map((token) => token.name)).toEqual(["review"]);
    const afterFence = `~~~text\n${token}\n~~~\n${token}`;
    expect(skillInvocationTokens(afterFence)).toHaveLength(1);
    expect(await prepareHostSkillPrompt(afterFence, cwd, home)).toContain("- review: Skill file:");
  },
);

it("lists a sent skill group by name and path after the owner's message, never skill bodies", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-group-prompt-"));
  roots.push(root);
  const cwd = join(root, "project"),
    home = join(root, "home");
  const members = Array.from({ length: 28 }, (_, i) => `design-${i}`);
  for (const name of [...members, "humanizer"]) {
    const folder = join(cwd, ".agents/skills", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "SKILL.md"),
      `---\nname: ${name}\ndescription: Guide for ${name}\n---\n${"BODY ".repeat(2000)}`,
    );
  }
  mkdirSync(home);
  await saveSkillGroupsAsync(
    [{ id: "g1", name: "Design", skillNames: members, source: "manual", updatedAt: 1 }],
    home,
  );
  const typed = `redo it with ${members.map((name) => `/${name}`).join(" ")} and /humanizer`;
  const sent = await prepareHostSkillPrompt(typed, cwd, home, undefined, undefined, typed);

  expect(sent.startsWith("redo it with [skill group: Design] and /humanizer\n\n---\n")).toBe(true);
  expect(sent).not.toContain("BODY");
  expect(sent).toMatch(/- humanizer: Guide for humanizer Skill file: .*humanizer[\\/]SKILL\.md/);
  expect(sent).toContain('Skill group "Design":\n- design-0: Guide for design-0 Skill file:');
  expect(sent).toContain("read only the skills relevant to this task");
  expect(sent.match(/- design-\d+:/g)).toHaveLength(28);
  expect(sent.length).toBeLessThan(10_000);
});

it("keeps a typed skill from starting the provider message as a native command", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-lead-skill-"));
  roots.push(root);
  const cwd = join(root, "project"),
    home = join(root, "home");
  const folder = join(cwd, ".agents/skills/humanizer");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), "BODY");
  mkdirSync(home);
  const sent = await prepareHostSkillPrompt("/humanizer fix the copy", cwd, home);
  expect(sent.startsWith("Message:\n\n/humanizer fix the copy\n")).toBe(true);
  // Without saved groups, two typed skills stay single skills.
  const pair = await prepareHostSkillPrompt("use /humanizer /humanizer", cwd, home);
  expect(pair).not.toContain("[skill group:");
  expect(pair).not.toContain('Skill group "');
});
