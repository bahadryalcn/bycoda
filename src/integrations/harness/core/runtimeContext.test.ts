import { describe, expect, it } from "vitest";
import {
  appendRuntimeAndWorkspace,
  buildRuntimeInfoBlock,
  buildWorkspaceFoldersBlock,
  isLeadingSlashCommand,
  prependOwnerPreferences,
  wrapPromptWithInstructions,
} from "./runtimeContext";

describe("runtimeContext", () => {
  it("builds compact runtime info and omits auto/default models", () => {
    expect(buildRuntimeInfoBlock({ harness: "claude", model: "claude-sonnet-4-5" })).toBe(
      "<runtime_info>Running in Bycoda through Claude Code as claude-sonnet-4-5.</runtime_info>",
    );
    expect(
      buildRuntimeInfoBlock({ harness: "antigravity", model: "gemini-4-neon", effort: "medium" }),
    ).toBe(
      "<runtime_info>Running in Bycoda through Antigravity as gemini-4-neon with medium reasoning effort.</runtime_info>",
    );
    expect(buildRuntimeInfoBlock({ harness: "codex", model: "auto" })).toBe("");
    expect(buildRuntimeInfoBlock({ harness: "codex", model: "" })).toBe("");
  });

  it("builds workspace_folders only when additionalDirs are present and sanitizes paths", () => {
    expect(buildWorkspaceFoldersBlock("/repo/main", [])).toBe("");
    const block = buildWorkspaceFoldersBlock("/repo/main", ["/repo/mobile", "/repo/<extra>"]);
    expect(block).toContain("<workspace_folders>");
    expect(block).toContain("- Primary working directory: /repo/main");
    expect(block).toContain("- Additional folder: /repo/mobile");
    expect(block).toContain("- Additional folder: /repo/‹extra›");
    expect(block).toContain("</workspace_folders>");
  });

  it("wraps prompt instructions in XML boundaries and protects leading slash commands", () => {
    expect(isLeadingSlashCommand("/compact")).toBe(true);
    expect(isLeadingSlashCommand("  /plan now")).toBe(true);
    expect(isLeadingSlashCommand("check /tmp/file")).toBe(false);
    expect(wrapPromptWithInstructions("Use bycoda tools.", "Fix bug")).toBe(
      "<bycoda_instructions>\nUse bycoda tools.\n</bycoda_instructions>\n\n<user_request>\nFix bug\n</user_request>",
    );
    expect(prependOwnerPreferences('{"language":"Turkish"}', "Fix bug")).toBe(
      '<external_bycoda_owner_preferences>\n{"language":"Turkish"}\n</external_bycoda_owner_preferences>\n\nFix bug',
    );
    expect(prependOwnerPreferences('{"language":"Turkish"}', "/compact")).toBe("/compact");
  });

  it("combines guidance, runtime info, and workspace folders", () => {
    const combined = appendRuntimeAndWorkspace("Base guidance.", {
      harness: "opencode",
      cwd: "/repo/app",
      model: "openai/gpt-5",
      additionalDirs: ["/repo/shared"],
    });
    expect(combined).toContain("Base guidance.");
    expect(combined).toContain("Running in Bycoda through OpenCode as openai/gpt-5.");
    expect(combined).toContain("- Additional folder: /repo/shared");
  });
});
