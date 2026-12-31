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
  "unassigned",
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
    const connected = page.locator('input[aria-label="Connected decision models"]');
    const discovered = page.locator('input[aria-label="Found on this computer"]');
    await connected.fill("local-model-15");
    await discovered.fill("/models/model-15");
    await expect(
      page.getByRole("list", { name: "Connected decision models" }).getByRole("listitem"),
    ).toHaveCount(1);
    await expect(page.getByText("Used first")).toHaveCount(0);
    await expect(page.getByText("model-15.gguf", { exact: true })).toBeVisible();
    await connected.fill("");
    await discovered.fill("");
    await expect(page.getByText("Used first")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Found on this computer" }).getByRole("listitem").first(),
    ).toContainText("shop-medium.gguf");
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

test("saving and reloading another task preserves an unassigned route and exact confidence", async ({
  page,
}) => {
  await page.goto(url("unassigned", "light"));
  const routing = page.getByRole("tab", { name: "Task routing" });
  await routing.click();
  await expect(page.getByText("No source assigned")).toBeVisible();
  await page.getByRole("button", { name: "Customize" }).click();
  const field = page.getByLabel("Minimum confidence").first();
  await expect(field).toHaveValue("0.85");
  await field.fill("0");
  const save = page.getByRole("button", { name: "Save routing" });
  await expect(save).toBeDisabled();
  await field.fill("0,876");
  await field.blur();
  await expect(field).toHaveValue("0.876");
  await save.click();
  await expect(save).toHaveCount(0);
  await page.reload();
  await routing.click();
  await expect(page.getByText("No source assigned")).toBeVisible();
  await expect(page.getByText("Minimum confidence 0.876")).toBeVisible();
  await page.getByRole("button", { name: "Customize" }).click();
  await page.getByRole("button", { name: "Reset to automatic" }).first().click();
  await expect(page.getByRole("button", { name: "Screen type", exact: true })).toContainText(
    "Automatic",
  );
  await save.click();
  await expect(save).toHaveCount(0);
  await page.reload();
  await routing.click();
  await expect(page.getByText("Minimum confidence 0.876")).toBeVisible();
  await expect(page.getByText("No source assigned")).toHaveCount(0);
});

test("the seventeenth source needs a free slot even when filtered", async ({ page }) => {
  await page.goto(url("many", "dark"));
  await page.getByRole("tab", { name: "Task routing" }).click();
  await page.getByRole("button", { name: "Customize" }).click();
  const picker = page.getByRole("button", { name: "Screen type", exact: true });
  await picker.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Screen type" });
  const search = dialog.getByPlaceholder("Search sources");
  await search.fill("local-model-15");
  await expect(dialog.getByRole("checkbox")).toBeDisabled();
  await expect(dialog.getByText("Remove a source before adding another.")).toBeVisible();
  await search.fill("local-model-14");
  await dialog.getByRole("checkbox").press("Space");
  await search.fill("local-model-15");
  await dialog.getByRole("checkbox").press("Space");
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save routing" }).click();
  await expect(picker).toContainText("16 local-model-15");
});
