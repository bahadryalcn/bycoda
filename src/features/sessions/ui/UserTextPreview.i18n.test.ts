import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Regression for #1003: the long-text card and message failure copy must be whole translated
// sentences with named slots, never English fragments glued to translated pieces.
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const PREVIEW = read("src/features/sessions/ui/UserTextPreview.tsx");
const ACTIONS = read("src/features/sessions/ui/TranscriptMessageActions.tsx");
describe("user long text card copy (#1003)", () => {
  it("builds the kind label and aria label from whole translated keys", () => {
    expect(PREVIEW).toContain('t("Long text")');
    expect(PREVIEW).toContain('t("Show full JSON")');
    expect(PREVIEW).toContain('t("Show full long text")');
    expect(PREVIEW).not.toContain("toLowerCase()");
    expect(PREVIEW).not.toContain('t(" characters")');
  });

  it("interpolates the character count through a named slot", () => {
    expect(PREVIEW).toContain(
      't("{p0} characters", { p0: part.text.length.toLocaleString(locale) })',
    );
  });
});

describe("turn output failure copy (#1003)", () => {
  it("interpolates the reason through a single parametrized sentence", () => {
    expect(ACTIONS).toContain('t("Copy failed. {p0}", { p0: copy.error ?? "" })');
    expect(ACTIONS).toContain('t("Could not save note. {p0}", { p0: save.error ?? "" })');
    expect(ACTIONS).not.toContain('t("Copy failed. ")');
    expect(ACTIONS).not.toContain('t("Could not save note. ")');
  });
});
