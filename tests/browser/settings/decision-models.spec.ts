import { test, expect } from "@playwright/test";

const url = (state: string, theme: string) =>
  `/tests/browser/settings/decision-models.html?state=${state}&theme=${theme}`;

const states = [
  "ready",
  "loading",
  "empty",
  "error",
  "routing-error",
  "long",
  "custom",
  "remote",
  "incomplete",
] as const;

for (const [theme, width] of [
  ["light", 480],
  ["dark", 1280],
  ["light", 1280],
  ["dark", 800],
  ["light", 800],
] as const) {
  test(`Decision models states stay within viewport (${theme} ${width})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 1000 });
    for (const state of states) {
      await page.goto(url(state, theme));
      await expect(page.getByRole("tabpanel", { name: "Models", exact: true })).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        state,
      ).toBeLessThanOrEqual(0);
      await page.getByRole("tab", { name: "Task routing" }).click();
      // The page never scrolls sideways, whatever the names and paths.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, state).toBeLessThanOrEqual(0);
    }
  });
  test(`Decision lists scroll and routing draft persists (${theme} ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const capture = (kind: string) =>
      page.screenshot({ path: `temp/verification/decision-tabs/${kind}-${theme}-${width}.png` });
    await page.goto(url("many", theme));
    for (const name of ["Connected decision models", "Found on this computer"]) {
      const list = page.getByRole("list", { name });
      await expect(list.getByRole("listitem").last()).toBeVisible();
      expect(await list.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    }
    await capture("many");
    await page.goto(url("incomplete", theme));
    await expect(page.getByText(/The scan is incomplete/)).toBeVisible();
    await capture("models");
    await page.goto(url("custom", theme));
    const routing = page.getByRole("tab", { name: "Task routing" });
    await routing.click();
    await page.getByRole("button", { name: "Customize" }).click();
    const confidence = page.getByLabel("Minimum confidence").first();
    await confidence.fill("0.75");
    await page.getByRole("tab", { name: "Models", exact: true }).click();
    await routing.click();
    await expect(confidence).toHaveValue("0.75");
    await page.mouse.move(1, 1);
    await capture("routing");
  });
}

test("Decision models privacy row shows the consequence and one loading skeleton", async ({
  page,
}) => {
  await page.goto(url("ready", "dark"));
  await page.getByRole("tab", { name: "Task routing" }).click();
  const group = page.getByRole("tabpanel", { name: "Task routing" });
  await expect(
    group.getByText("When on, these decisions are skipped if no local model is connected."),
  ).toBeVisible();
  await expect(group.getByText("Applies to contact interest scores")).toHaveCount(0);
  await expect(group.getByRole("button", { name: "Customize" })).toBeVisible();
  await page.goto(url("loading", "dark"));
  await page.getByRole("tab", { name: "Task routing" }).click();
  await expect(
    page.getByRole("tabpanel", { name: "Task routing" }).getByRole("status", { name: "Loading…" }),
  ).toHaveCount(1);
});

test("Decision models routing is reachable by keyboard", async ({ page }) => {
  await page.goto(url("custom", "dark"));
  await page.getByRole("tab", { name: "Task routing" }).click();
  const customize = page.getByRole("button", { name: "Customize" });
  await customize.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
  await expect(page.getByLabel("Minimum confidence").first()).toBeVisible();
});
