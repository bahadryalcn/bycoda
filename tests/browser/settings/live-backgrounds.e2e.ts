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

const edgeGroups = [
  ["trace", "contour", "flux", "orbit", "hive", "helix"],
  ["starmap", "spectrum", "ripples", "bloom", "cubes", "meteor", "tide", "eclipse"],
  ["skyline", "peaks", "pines", "flock", "crosses", "halftone", "facets"],
] as const;
const edgeScenes = edgeGroups.flat();
const otherScenes = [
  "neural-tree",
  "latent-face",
  "code-visage",
  "serene-face",
  "dot-mask",
  "thought-weaver",
  "ascii-mask",
  "dot-grid",
  "code-rain",
] as const;
const effects = [...otherScenes, ...edgeScenes] as const;
/** Figures come and go; with reduced motion they stay away and leave the pane untouched. */
const restsEmpty: readonly string[] = ["latent-face", "code-visage", "serene-face", "dot-mask"];
const preferenceKey = "bycoda.liveBackground.v1";
const ambientEffects = ["threads", "silk", "dark-veil", "soft-aurora", "floating-lines"];
const sceneChoices = [...ambientEffects, ...effects];

/** Compare canvas pixels, not CSS opacity or a particular animation formula. */
function pixels(canvas: Locator, baseline = false) {
  return canvas.evaluate((element: HTMLCanvasElement, remember) => {
    const node = element as HTMLCanvasElement & { previousPixels?: Uint8ClampedArray };
    const data = node.getContext("2d")!.getImageData(0, 0, node.width, node.height).data;
    let visible = 0;
    let changed = 0;
    let flashed = 0;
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
        // What the eye gets: color weighted by its opacity. A slow lift of a faint fill is not a flash.
        const before = node.previousPixels.subarray(offset, offset + 4);
        const step = [0, 1, 2].map(
          (channel) =>
            Math.abs(data[offset + channel] * data[offset + 3] - before[channel] * before[3]) / 255,
        );
        const alphaStep = Math.abs(data[offset + 3] - before[3]);
        if (Math.max(alphaStep, ...step) > 24) flashed++;
      }
      for (let channel = 0; channel < 4; channel++) {
        hash = Math.imul(hash ^ data[offset + channel], 16777619);
      }
    }
    if (remember) node.previousPixels = data;
    return { visible, changed, flashed, hash, area: node.width * node.height };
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
      await expect.poll(async () => (await pixels(canvas)).visible).toBeGreaterThan(100);
      // Every scene is alive before any reply.
      await pixels(canvas, true);
      await expect.poll(async () => (await pixels(canvas)).changed).toBeGreaterThan(20);
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      const idle = await pixels(canvas, true);
      await page
        .locator("[data-scene]")
        .screenshot({ path: testInfo.outputPath(`${effect}-${theme}-idle.png`) });
      await page.getByRole("button", { name: "Resume", exact: true }).click();
      await page.getByRole("button", { name: "Start reply", exact: true }).click();
      // The first changed frame can hold only a few points of artwork that is still fading in.
      await expect
        .poll(
          async () => {
            const now = await pixels(canvas);
            return now.hash !== idle.hash && now.visible > 100;
          },
          { timeout: 5000 },
        )
        .toBe(true);
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      const reply = await pixels(canvas);
      expect(reply.visible).toBeGreaterThan(100);
      expect(reply.changed).toBeGreaterThan(0);
      // A reply must not flood the previously empty canvas with a flash/field.
      expect(reply.flashed).toBeLessThan(reply.area * 0.35);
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
      const edgeScene = edgeScenes.some((name) => name === effect);
      for (const width of edgeScene ? [390, 800, 1280, 1440] : [390, 768, 1440]) {
        await page.setViewportSize({ width, height: 1100 });
        {
          // Every scene fills the pane, including narrow and full-width chats.
          await expect(canvas).toBeVisible();
          // During resizing the last frame stretches until the canvas buffer is refitted.
          await expect
            .poll(() =>
              canvas.evaluate((el: HTMLCanvasElement) =>
                Math.abs(el.width - (el.height * el.clientWidth) / el.clientHeight),
              ),
            )
            .toBeLessThan(2);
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

async function openPicker(page: Page) {
  await page
    .getByRole("tablist", { name: "Appearance", exact: true })
    .getByRole("tab", { name: "Background", exact: true })
    .click();
  await openLiveLayer(page);
  return page.getByRole("radiogroup", { name: "Live background scene", exact: true });
}

for (const group of [ambientEffects, otherScenes, ...edgeGroups]) {
  test(`the scene picker persists ${group.join(", ")} across reloads`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/browser/settings/settings.html?section=appearance&lang=en");
    const radios = (await openPicker(page)).getByRole("radio");
    for (const effect of group) {
      const radio = radios.nth(sceneChoices.indexOf(effect));
      await radio.click();
      await expect
        .poll(() => page.evaluate((key) => localStorage.getItem(key), preferenceKey))
        .toBe(effect);
      await page.reload();
      await openPicker(page);
      await expect(radio).toBeChecked();
    }
  });
}

test("the live switch turns live background off and omits None from the scene picker", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&lang=en");
  const picker = await openPicker(page);
  await expect(picker.getByRole("radio", { name: "None", exact: true })).toHaveCount(0);
  await picker.getByRole("radio").first().click();
  const liveSwitch = page.getByRole("switch", { name: "Live", exact: true });
  await expect(liveSwitch).toBeChecked();
  await liveSwitch.click();
  await expect(liveSwitch).not.toBeChecked();
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), preferenceKey))
    .toBe("none");
});

test("the scene color recolors the picker and persists", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&lang=en");
  const picker = await openPicker(page);
  const thumbnail = picker.locator("img").nth(sceneChoices.indexOf("dot-grid"));
  await expect(thumbnail).toBeVisible();
  const accent = await thumbnail.getAttribute("src");
  const colors = page.getByRole("radiogroup", { name: "Live background color", exact: true });
  await colors.getByRole("radio", { name: "Neutral", exact: true }).click();
  await expect(thumbnail).not.toHaveAttribute("src", accent!);
  await page.reload();
  await openPicker(page);
  await expect(colors.getByRole("radio", { name: "Neutral", exact: true })).toBeChecked();
});

test("the scene picker supports keyboard selection", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&lang=en");
  const picker = await openPicker(page);
  const radios = picker.getByRole("radio");
  await expect(radios).toHaveCount(sceneChoices.length);
  await expect(picker.getByRole("radio", { name: /prism|scanner|hyperspeed|glitch/i })).toHaveCount(
    0,
  );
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
    const picker = await openPicker(page);
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("radio")).toHaveCount(sceneChoices.length);
    await expect(picker.locator("img")).toHaveCount(sceneChoices.length);
    await picker.screenshot({
      path: `temp/verification/component-families/scene-strip-${theme}-${width}.png`,
    });
  });
