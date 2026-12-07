import { test, expect, type Locator, type Page } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

/** Layer rows are located through their on/off switch; the row button opens the editor. */
async function openLiveLayer(page: Page) {
  await page
    .getByRole("listitem")
    .filter({ has: page.getByRole("switch", { name: "Live", exact: true }) })
    .getByRole("button")
    .first()
    .click();
}

const effects = [
  "neural-tree",
  "latent-face",
  "code-visage",
  "serene-face",
  "thought-weaver",
  "ascii-mask",
  "dot-grid",
  "code-rain",
] as const;
/** Code figures leave the pane untouched at rest and only appear while a reply streams. */
const restsEmpty: readonly string[] = ["latent-face", "code-visage", "serene-face"];
const preferenceKey = "bycoda.liveBackground.v1";
const ambientEffects = ["threads", "silk", "dark-veil", "soft-aurora", "floating-lines"];
const sceneChoices = ["none", ...ambientEffects, ...effects];

/** Compare canvas pixels, not CSS opacity or a particular animation formula. */
function pixels(canvas: Locator, baseline = false) {
  return canvas.evaluate((element: HTMLCanvasElement, remember) => {
    const node = element as HTMLCanvasElement & { previousPixels?: Uint8ClampedArray };
    const data = node.getContext("2d")!.getImageData(0, 0, node.width, node.height).data;
    let visible = 0;
    let changed = 0;
    let hash = 2166136261;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset + 3] > 2) visible++;
      if (
        node.previousPixels &&
        data
          .subarray(offset, offset + 4)
          .some((value, channel) => value !== node.previousPixels![offset + channel])
      ) {
        changed++;
      }
      for (let channel = 0; channel < 4; channel++) {
        hash = Math.imul(hash ^ data[offset + channel], 16777619);
      }
    }
    if (remember) node.previousPixels = data;
    return { visible, changed, hash, area: node.width * node.height };
  }, baseline);
}

for (const theme of ["dark", "light"]) {
  for (const effect of effects) {
    test(`${effect} has calm, visible idle and reply artwork in ${theme}`, async ({
      page,
    }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `/tests/browser/settings/live-backgrounds.html?effect=${effect}&theme=${theme}`,
      );
      const canvas = page.locator("[data-scene] canvas");
      await expect(canvas).toBeVisible();
      if (restsEmpty.includes(effect)) {
        await expect.poll(async () => (await pixels(canvas)).visible).toBe(0);
      } else {
        await expect.poll(async () => (await pixels(canvas)).visible).toBeGreaterThan(100);
      }
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      const idle = await pixels(canvas, true);
      await page
        .locator("[data-scene]")
        .screenshot({ path: testInfo.outputPath(`${effect}-${theme}-idle.png`) });
      await page.getByRole("button", { name: "Resume", exact: true }).click();
      await page.getByRole("button", { name: "Start reply", exact: true }).click();
      await expect
        .poll(async () => (await pixels(canvas)).hash, { timeout: 5000 })
        .not.toBe(idle.hash);
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      const reply = await pixels(canvas);
      expect(reply.visible).toBeGreaterThan(100);
      expect(reply.changed).toBeGreaterThan(0);
      // A reply must not flood the previously empty canvas with a flash/field.
      expect(reply.changed).toBeLessThan(reply.area * 0.35);
      await page
        .locator("[data-scene]")
        .screenshot({ path: testInfo.outputPath(`${effect}-${theme}-reply.png`) });
      expect(errors).toEqual([]);
    });

    test(`${effect} protects text and code across pane widths in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/settings/live-backgrounds.html?effect=${effect}&theme=${theme}`,
      );
      const pane = page.locator("[data-preview-pane]");
      const canvas = pane.locator("[data-live-background-rail] canvas");
      for (const width of [390, 768, 1440]) {
        await page.setViewportSize({ width, height: 1100 });
        {
          // Every scene fills the pane, including narrow and full-width chats.
          await expect(canvas).toBeVisible();
          // Code figures keep the quiet chat empty; every other scene paints its resting artwork.
          if (!restsEmpty.includes(effect))
            await expect.poll(async () => (await pixels(canvas)).visible).toBeGreaterThan(100);
          const artwork = await canvas.boundingBox();
          const paneBox = await pane.boundingBox();
          expect(artwork).not.toBeNull();
          expect(paneBox).not.toBeNull();
          expect(artwork!.x).toBeLessThanOrEqual(paneBox!.x + 1);
          expect(artwork!.x + artwork!.width).toBeGreaterThanOrEqual(
            paneBox!.x + paneBox!.width - 1,
          );
          expect(artwork!.y).toBeCloseTo(paneBox!.y, 0);
          expect(artwork!.height).toBeCloseTo(paneBox!.height, 0);
          // Behind the reading column, never over it.
          const rail = pane.locator("[data-live-background-rail]");
          expect(await rail.evaluate((el) => getComputedStyle(el).zIndex)).toBe("-1");
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        ).toBe(true);
        await pane.screenshot({
          path: testInfo.outputPath(`${effect}-${theme}-chat-${width}.png`),
        });
      }
      await page.goto(
        `/tests/browser/settings/live-backgrounds.html?effect=${effect}&theme=${theme}&chatWidth=full`,
      );
      await expect(canvas).toBeVisible();
    });
  }
}

test("every scene stays unchanged while replies stream with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const effect of effects) {
    await page.goto(`/tests/browser/settings/live-backgrounds.html?effect=${effect}&theme=dark`);
    const canvas = page.locator("[data-scene] canvas");
    if (restsEmpty.includes(effect)) {
      await expect.poll(async () => (await pixels(canvas)).visible).toBe(0);
    } else {
      await expect.poll(async () => (await pixels(canvas)).visible).toBeGreaterThan(100);
    }
    const before = await pixels(canvas);
    await page.getByRole("button", { name: "Start reply", exact: true }).click();
    // Observe several stream updates and frame opportunities without permitting motion.
    await page.waitForTimeout(350);
    expect(await pixels(canvas)).toEqual(before);
  }
});

test("none leaves both artwork and chat clear", async ({ page }) => {
  await page.goto("/tests/browser/settings/live-backgrounds.html?effect=none&theme=dark");
  await expect(page.locator("[data-preview-pane]")).toBeVisible();
  await expect(page.locator("[data-scene] canvas")).toHaveCount(0);
  await expect(page.locator("[data-preview-pane] canvas")).toHaveCount(0);
});

test("the scene picker persists canonical scenes and supports keyboard selection", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&lang=en");
  // The scene picker lives in the collapsed "Live" layer of the Background tab; a reload
  // returns to the default tab with every layer closed.
  const openPicker = async () => {
    await page
      .getByRole("tablist", { name: "Appearance", exact: true })
      .getByRole("tab", { name: "Background", exact: true })
      .click();
    await openLiveLayer(page);
  };
  await openPicker();
  const picker = page.getByRole("radiogroup", { name: "Live background scene", exact: true });
  const radios = picker.getByRole("radio");
  await expect(radios).toHaveCount(sceneChoices.length);
  await expect(picker.getByRole("radio", { name: /prism|scanner|hyperspeed|glitch/i })).toHaveCount(
    0,
  );
  for (const [index, effect] of sceneChoices.entries()) {
    await radios.nth(index).click();
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), preferenceKey))
      .toBe(effect);
    await page.reload();
    await openPicker();
    await expect(radios.nth(index)).toBeChecked();
  }
  await radios.last().focus();
  await radios.last().press("ArrowRight");
  await expect(radios.nth(0)).toBeFocused();
  await expect(radios.nth(0)).toBeChecked();
  await radios.nth(0).press("End");
  await expect(radios.last()).toBeFocused();
  await expect(radios.last()).toBeChecked();
  await radios.last().press("Home");
  await expect(radios.nth(0)).toBeFocused();
  await expect(radios.nth(0)).toBeChecked();
});

for (const effect of ambientEffects) {
  test(`${effect} renders native GPU motion and respects reduced motion`, async ({ page }) => {
    await page.goto(`/tests/browser/settings/live-backgrounds.html?effect=${effect}&theme=dark`);
    const canvas = page.locator("[data-preview-pane] canvas");
    await expect(canvas).toHaveAttribute("data-background-renderer", "webgl");
    await page.waitForTimeout(2300);
    const idle = await canvas.screenshot();
    await page.waitForTimeout(350);
    expect((await canvas.screenshot()).equals(idle)).toBe(false);
    await page.getByRole("button", { name: "Start reply", exact: true }).click();
    await page.waitForTimeout(600);
    const reply = await canvas.screenshot();
    await page.waitForTimeout(350);
    expect((await canvas.screenshot()).equals(reply)).toBe(false);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(canvas).toHaveAttribute("data-background-renderer", "webgl");
    const still = await canvas.screenshot();
    await page.getByRole("button", { name: "Start reply", exact: true }).click();
    await page.waitForTimeout(350);
    expect((await canvas.screenshot()).equals(still)).toBe(true);
  });
}

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`scene strip visual ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/browser/settings/settings.html?section=appearance&lang=en");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page
      .getByRole("tablist", { name: "Appearance", exact: true })
      .getByRole("tab", { name: "Background", exact: true })
      .click();
    await openLiveLayer(page);
    const picker = page.getByRole("radiogroup", { name: "Live background scene", exact: true });
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("radio")).toHaveCount(sceneChoices.length);
    await page.screenshot({
      path: `temp/verification/component-families/scene-strip-${theme}-${width}.png`,
    });
  });
