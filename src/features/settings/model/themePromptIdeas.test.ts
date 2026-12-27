import { describe, expect, it } from "vitest";
import { randomThemePrompt, themePromptParts } from "./themePromptIdeas";

/** The Host's limit for a theme description (PROMPT_MAX.themes in GenerationComposer). */
const THEMES_PROMPT_MAX = 500;

const sequence = (values: number[]) => {
  let index = 0;
  return () => values[index++ % values.length]!;
};

describe("randomThemePrompt", () => {
  it("combines a scene with an optional light, finish, mood and scheme hint", () => {
    // 0.5 skips the curated sentence; then each part is the first of its list.
    expect(randomThemePrompt("", sequence([0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      "midnight ocean, moonlight, full black, Swiss grid, light theme",
    );
    expect(randomThemePrompt("", () => 0.99).split(", ")).toHaveLength(1);
  });

  it("offers a whole curated sentence about a quarter of the time", () => {
    expect(randomThemePrompt("", () => 0)).toMatch(/^Obsidian Tide: dark theme/);
  });

  it("never repeats the current prompt", () => {
    const random = sequence([0, 0, 0, 0, 0, 0.5, 0.9, 0.9]);
    const current = randomThemePrompt("", () => 0);
    expect(randomThemePrompt(current, random)).not.toBe(current);
  });

  it("offers many distinct prompts", () => {
    // A fixed series: real chance gives fewer than 150 once in a while.
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const seen = new Set(Array.from({ length: 200 }, () => randomThemePrompt("", random)));
    expect(seen.size).toBeGreaterThan(150);
  });

  it("has large pools, the six signature looks and stays within the Host limit", () => {
    const parts = themePromptParts();
    expect(parts.scenes.length).toBeGreaterThanOrEqual(72);
    expect(parts.lights.length).toBeGreaterThanOrEqual(24);
    expect(parts.finishes.length).toBeGreaterThanOrEqual(24);
    expect(parts.moods.length).toBeGreaterThanOrEqual(16);
    expect(parts.curated.length).toBeGreaterThanOrEqual(24);
    for (const list of Object.values(parts)) expect(new Set(list).size).toBe(list.length);
    const signature = parts.curated.slice(0, 6).map((prompt) => prompt.split(":")[0]);
    expect(signature).toEqual([
      "Obsidian Tide",
      "Ember Study",
      "Violet Hour",
      "Porcelain Ink",
      "Linen Press",
      "Sage Atelier",
    ]);
    expect(parts.curated.slice(0, 3).every((prompt) => prompt.includes("dark theme"))).toBe(true);
    expect(parts.curated.slice(3, 6).every((prompt) => prompt.includes("light theme"))).toBe(true);
    const longest = (list: string[]) => Math.max(...list.map((entry) => entry.length));
    const combined =
      longest(parts.scenes) +
      longest(parts.lights) +
      longest(parts.finishes) +
      longest(parts.moods) +
      longest(parts.schemes) +
      4 * ", ".length;
    expect(combined).toBeLessThanOrEqual(THEMES_PROMPT_MAX);
    expect(longest(parts.curated)).toBeLessThanOrEqual(THEMES_PROMPT_MAX);
  });
});
