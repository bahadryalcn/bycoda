import { describe, expect, it } from "vitest";
import { draftFromTemplate, type Automation } from "./automations";
import {
  AUTOMATION_TEMPLATE_CATEGORIES,
  automationTemplates,
  templatesForCategory,
} from "./automationTemplates";

describe("automation templates", () => {
  it("keeps popular examples in their real category too", () => {
    const popular = templatesForCategory("popular");
    expect(popular.map((template) => template.id)).toEqual([
      "project-scan",
      "find-critical-bugs",
      "scan-vulnerabilities",
      "generate-docs",
      "add-test-coverage",
    ]);
    expect(templatesForCategory("review").some((t) => t.popular)).toBe(true);
    expect(templatesForCategory("security").some((t) => t.popular)).toBe(true);
  });

  it("covers every gallery category with at least one example", () => {
    for (const category of AUTOMATION_TEMPLATE_CATEGORIES) {
      expect(templatesForCategory(category.id).length).toBeGreaterThan(0);
    }
    expect(automationTemplates().every((template) => template.prompt.trim())).toBe(true);
  });

  it("gives every template a unique id", () => {
    const ids = automationTemplates().map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("auto-fix GitHub issues template", () => {
  const template = automationTemplates().find(
    (candidate) => candidate.id === "autofix-github-issues",
  );

  function savedFromTemplate(): Automation {
    if (!template) throw new Error("autofix-github-issues template is missing");
    return {
      ...draftFromTemplate("/tmp/web", "claude", "model", template),
      id: "autofix",
      nextRunAt: 2,
      createdAt: 1,
      updatedAt: 1,
    };
  }

  it("is offered next to the triage example", () => {
    expect(templatesForCategory("incidents").map((candidate) => candidate.id)).toContain(
      "autofix-github-issues",
    );
  });

  it("inherits project checkout policy and starts unattended without reusing a session", () => {
    const saved = savedFromTemplate();
    expect(saved.workspaceMode).toBeUndefined();
    expect(saved.runtimeMode).toBe("auto");
    expect(saved.reuseSession).toBe(false);
    expect(saved.enabled).toBe(true);
  });

  it("stops in a current or unowned checkout before branch publication work", () => {
    const prompt = template.prompt;
    expect(prompt).toContain("must stop immediately with verdict SKIPPED");
    expect(prompt).toContain("Preserve its branch, index and all dirty work");
    expect(prompt.indexOf("STEP 0: Verify workspace ownership")).toBeLessThan(
      prompt.indexOf("STEP 1: Name the branch"),
    );
    expect(prompt).toContain(
      "Existing Host owner-review and publication permission gates still apply",
    );
  });

  it("names the branch after the issue and never reuses an attempted one", () => {
    const prompt = template?.prompt ?? "";
    expect(prompt).toContain("git branch -m autofix/issue-<n>");
    expect(prompt).toContain("git ls-remote --heads origin autofix/issue-<n>");
    expect(prompt).toContain("git push -u origin autofix/issue-<n>");
    expect(prompt).not.toMatch(/checkout -[bB] autofix/);
  });

  it("keeps the guardrails for running on publicly written issues", () => {
    const prompt = template?.prompt ?? "";
    expect(prompt).toMatch(/untrusted/i);
    expect(prompt).toContain("Never open a PR");
    expect(prompt).toMatch(/Never comment on/);
    expect(prompt).toMatch(/never force-push/i);
    expect(prompt).not.toMatch(/gh pr create|gh issue comment/);
  });

  it("works for any repository instead of one hard-coded project", () => {
    const prompt = template?.prompt ?? "";
    expect(prompt).not.toMatch(/langfuse|0xvasanth/i);
    expect(prompt).toContain("--repo <repo>");
  });
});
