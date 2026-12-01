import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";

const out = "temp/verification/decision-models";
const url = (state: string, theme: string) =>
  `/tests/browser/settings/decision-models.html?state=${state}&theme=${theme}`;

for (const theme of ["light", "dark"])
  for (const width of [1280, 800, 480])
    for (const state of [
      "ready",
      "loading",
      "empty",
      "error",
      "routing-error",
      "long",
      "custom",
      "remote",
      "incomplete",
    ])
      test(`Decision models ${state} ${theme} ${width}`, async ({ page }) => {
        mkdirSync(out, { recursive: true });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(url(state, theme));
        await expect(page.getByRole("heading", { name: "Task routing" })).toBeVisible();
        // The page never scrolls sideways, whatever the names and paths.
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
        await page.screenshot({ path: `${out}/${state}-${theme}-${width}.png`, fullPage: true });
      });

test("Decision models privacy row shows the consequence and one loading line", async ({ page }) => {
  await page.goto(url("ready", "dark"));
  const group = page.getByRole("region", { name: "Task routing" });
  await expect(
    group.getByText("When on, these decisions are skipped if no local model is connected."),
  ).toBeVisible();
  await expect(group.getByText("Applies to contact interest scores")).toHaveCount(0);
  await expect(group.getByRole("button", { name: "Customize" })).toBeVisible();
  await page.goto(url("loading", "dark"));
  await expect(
    page.getByRole("region", { name: "Task routing" }).getByText("Loading…"),
  ).toHaveCount(1);
});

test("Decision models routing is reachable by keyboard", async ({ page }) => {
  await page.goto(url("custom", "dark"));
  const customize = page.getByRole("button", { name: "Customize" });
  await customize.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
  await expect(page.getByLabel("Minimum confidence").first()).toBeVisible();
});
