import { expect, it } from "vitest";
import { SOCIAL_BROWSER_RECIPES } from "./social-browser-recipes";
import { BROWSER_PLATFORM_OPERATIONS } from "../../src/integrations/social/browserCapabilities";
import {
  SOCIAL_BROWSER_ACCOUNT_TYPES,
  SOCIAL_PLATFORMS,
} from "../../src/features/social/model/social";

it("keeps renderer capability declarations aligned with the installed host recipes for every browser platform", () => {
  // X runs in its own session class (social-browser.ts), so every other platform has exactly one recipe.
  const browserPlatforms = SOCIAL_PLATFORMS.filter(
    (platform) => platform !== "x" && SOCIAL_BROWSER_ACCOUNT_TYPES[platform].length,
  ).sort();
  expect(SOCIAL_BROWSER_RECIPES.map((recipe) => recipe.platform).sort()).toEqual(browserPlatforms);
  expect(new Set(SOCIAL_BROWSER_RECIPES.map((recipe) => recipe.platform)).size).toBe(
    browserPlatforms.length,
  );
  for (const recipe of SOCIAL_BROWSER_RECIPES) {
    expect([...new Set(recipe.operations)].sort(), recipe.platform).toEqual(
      [...BROWSER_PLATFORM_OPERATIONS[recipe.platform]].sort(),
    );
    expect(new URL(recipe.loginUrl).protocol).toBe("https:");
  }
});

it("offers no Reddit message or chat operation in the browser", () => {
  const reddit = SOCIAL_BROWSER_RECIPES.find((recipe) => recipe.platform === "reddit");
  expect(reddit?.operations).not.toContain("message.reply");
  expect(reddit?.operations).not.toContain("message.start");
  expect(reddit?.operations).not.toContain("inbox.read");
});
