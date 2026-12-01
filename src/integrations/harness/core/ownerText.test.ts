import { expect, it } from "vitest";
import { claudeOwnerBlock, outsideCodexNames, withoutOutsideCodexLinks } from "./ownerText";

it("finds names wherever Codex does, also inside code, quotes and words", () => {
  const text = '`$deploy` US$review-pr "$tools:lint" $$build ${skip} $PATH $home';
  expect(outsideCodexNames([text], "")).toEqual(["deploy", "review-pr", "tools:lint", "build"]);
  expect(outsideCodexNames([text], "Run $deploy.")).toEqual(["review-pr", "tools:lint", "build"]);
});

it("does not allow a plain name because the owner linked something with that name", () => {
  const own = "[$mail](app://mail)";
  expect(outsideCodexNames([`${own} and $mail`], own)).toEqual(["mail"]);
});

it("keeps the same link in outside text only when the owner's link is the same", () => {
  const own = "[$x](skill:///a/SKILL.md)";
  expect(withoutOutsideCodexLinks(`${own} [$x](skill:///b/SKILL.md)`, own)).toBe(
    `${own} [ $x](skill:///b/SKILL.md)`,
  );
  expect(withoutOutsideCodexLinks("[$x] \n(mcp://shop) [$a](/b/SKILL.md)", "")).toBe(
    "[ $x] \n(mcp://shop) [ $a](/b/SKILL.md)",
  );
});

it("sees every kind of Claude mention, and no mail address", () => {
  for (const text of [
    "@a.ts",
    'see @"b c.ts"',
    "。@a.ts",
    "@shop:item://1",
    "@agent-plan",
    "x@[a](b)",
  ])
    expect(claudeOwnerBlock(text, "Fix it")).toContain("Fix it");
  expect(claudeOwnerBlock("sam@example.com", "Fix it")).toBeUndefined();
  // The same start is not the same file.
  expect(claudeOwnerBlock('@"my secret.txt"', '@"my notes.txt"')).toBeDefined();
});
