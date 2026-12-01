import { describe, expect, it } from "vitest";
import { formatSessionTitle, sessionDisplayTitle, titleFromPrompt } from "./session";
import { withChatCitations } from "./chatCitation";
import { terminalResultFixture } from "./terminalResult.fixture";

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("titleFromPrompt", () => {
  it("cuts a long first line at a grapheme boundary instead of inside an emoji", () => {
    // Code units 0-70 end on the first emoji's high surrogate, so a UTF-16 cut would split it.
    const title = titleFromPrompt(`${"a".repeat(70)}🚀🚀b`, "codex");
    expect(title).toBe(`codex · ${"a".repeat(70)}🚀…`);
    expect(title).not.toMatch(LONE_SURROGATE);
  });

  it("keeps short titles intact", () => {
    expect(titleFromPrompt("Fix the 🚀 launch", "codex")).toBe("codex · Fix the 🚀 launch");
  });

  it("names a terminal result by its command instead of its raw marker", () => {
    const title = (text: string) =>
      titleFromPrompt(withChatCitations(text, [terminalResultFixture]), "codex");
    expect(title("Why does [quote1] fail?")).toBe("codex · Why does pnpm test fail?");
    expect(title("")).toBe("codex · pnpm test");
  });
});

describe("sessionDisplayTitle", () => {
  it("shows the same name after the Host switches providers and keeps the stored title", () => {
    const name = "Hukukai platform modernization plan";
    const title = formatSessionTitle("claude", name);
    expect(sessionDisplayTitle(title, "claude")).toBe(name);
    expect(sessionDisplayTitle(title, "codex")).toBe(name);
  });

  it("preserves provider-like text in a formatted custom name", () => {
    const name = "codex · release notes";
    expect(sessionDisplayTitle(formatSessionTitle("claude", name), "codex")).toBe(name);
  });

  it("keeps unformatted text and the existing new-session labels", () => {
    expect(sessionDisplayTitle("Claude Code migration", "codex")).toBe("Claude Code migration");
    expect(sessionDisplayTitle("notes · rollout", "codex")).toBe("notes · rollout");
    expect(sessionDisplayTitle("Codex", "codex")).toBe("New session");
  });
});
