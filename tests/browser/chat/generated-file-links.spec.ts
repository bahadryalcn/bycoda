import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`shows five remote conversation images at ${width}px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme as "light" | "dark" });
    await page.goto(`/tests/browser/chat/generated-file-links.html?theme=${theme}&remoteImages`);
    const gallery = page.locator("[data-media-gallery]");
    await expect(gallery).toHaveCount(1);
    const frames = page.locator("[data-local-media]");
    await expect(frames).toHaveCount(5);
    for (const frame of await frames.all()) {
      await frame.scrollIntoViewIfNeeded();
      await expect(frame.locator("img")).toHaveJSProperty("naturalWidth", 480);
    }
    await expect(gallery).toContainText("Mavi kıvrımlar");
    await expect(gallery).toContainText("Açık mavi katmanlar");
    const firstBox = await frames.nth(0).boundingBox();
    const secondBox = await frames.nth(1).boundingBox();
    expect(firstBox && secondBox && Math.abs(firstBox.y - secondBox.y) < 4).toBe(true);
    await frames.first().scrollIntoViewIfNeeded();
    await expect(frames.first().locator("img")).toHaveJSProperty("naturalWidth", 480);
    const directory = resolve("temp/verification/remote-chat-images");
    await mkdir(directory, { recursive: true });
    await page.screenshot({
      path: resolve(directory, `inline-${theme}-${width}.png`),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Mavi kıvrımlar", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("img")).toBeVisible();
    await expect(dialog).toContainText("1 of 5");
    await page.keyboard.press("ArrowRight");
    await expect(dialog).toContainText("2 of 5");
    await expect(dialog.getByRole("img")).toBeVisible();
    await page.screenshot({ path: resolve(directory, `viewer-${theme}-${width}.png`) });
  });

  test(`generated HTML, PDF and Word links retain message folder at ${width}px in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme as "light" | "dark" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/tests/browser/chat/generated-file-links.html?theme=${theme}`);
    for (const filename of ["missing.pdf", "missing.docx", "missing.zip"]) {
      const link = page.getByRole("link", { name: filename, exact: true });
      await expect(link.locator(".file-ref-label")).toHaveCSS(
        "text-decoration-line",
        "line-through",
      );
    }
    const indexed = page.getByRole("link", { name: "indexed.ts", exact: true });
    await expect(indexed.locator(".file-ref-label")).toHaveCSS("text-decoration-line", "none");
    for (const [index, extension] of ["html", "pdf", "docx"].entries()) {
      const filename = `Acme-Observer-Yatirimci-Sunumu.${extension}`;
      const link = page.getByRole("link", { name: filename, exact: true });
      await expect(link).toBeVisible();
      await expect(link.locator(".file-ref-label")).toHaveCSS("text-decoration-line", "none");
      await link.click();
      await expect(page.getByTestId("open-count")).toHaveText(String(index * 2 + 1));
      await expect(page.getByTestId("opened-path")).toHaveText(
        `G:/Projects/Acme/UI DEVELOPMENTS/ui-tests/investor-deck/${filename}`,
      );
      await expect(page.getByTestId("viewer-kind")).toHaveText(`Viewer: ${extension}`);
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("open-count")).toHaveText(String(index * 2 + 2));
      await expect(link).toBeFocused();
    }
    const command = page.getByRole("listitem").filter({ hasText: "pnpm test --" });
    const files = command.getByRole("link");
    await expect(files).toHaveCount(6);
    for (const [index, file] of (await files.all()).entries()) {
      const path = await file.innerText();
      await file.click();
      await expect(page.getByTestId("open-count")).toHaveText(String(index + 7));
      await expect(page.getByTestId("opened-path")).toHaveText(
        `G:/Projects/Acme/UI DEVELOPMENTS/ui-tests/${path}`,
      );
    }
    expect(errors).toEqual([]);
    const directory = resolve("temp/verification/chat-missing-file-types");
    await mkdir(directory, { recursive: true });
    await page.screenshot({
      path: resolve(directory, `generated-file-links-${theme}-${width}.png`),
      fullPage: true,
    });
  });
}
