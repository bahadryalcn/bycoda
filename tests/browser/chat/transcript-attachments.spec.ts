import { expect, test } from "@playwright/test";
import { scrollToAsReader } from "../support/readerScroll";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`chat images wrap after three in ${theme} at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await page.goto("/tests/browser/chat/transcript.html?image-gallery");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");
    const userGallery = page
      .getByRole("group", { name: "Attachments" })
      .locator('[data-attachment-chip="image"]');
    for (const files of [
      userGallery,
      page.getByRole("button", { name: /Open variation-\d+\.png full screen/ }),
    ]) {
      await expect(files).toHaveCount(4);
      await expect(files.first().locator("img")).toHaveCSS("object-fit", "contain");
      const positions = await Promise.all((await files.all()).map((item) => item.boundingBox()));
      expect(positions[0]!.y).toBeCloseTo(positions[2]!.y, 0);
      expect(positions[3]!.y).toBeGreaterThan(positions[2]!.y);
      expect(positions[0]!.x).toBeLessThan(positions[2]!.x);
      if (files === userGallery) {
        expect(positions[0]!.x).toBeLessThan(positions[1]!.x);
        expect(positions[1]!.x).toBeLessThan(positions[2]!.x);
        expect(positions[3]!.x).toBeCloseTo(positions[2]!.x, 0);
      }
    }
    if (info.project.name === "chromium")
      await page.screenshot({
        path: `temp/verification/chat-image-gallery/${theme}-${width}.png`,
      });
    await page.getByRole("button", { name: "Open variation-4.png full screen" }).click();
    await expect(page.getByRole("dialog").getByRole("img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Open variation-4.png full screen" }),
    ).toBeFocused();
  });
}

for (const { theme, width } of themeByWidth([800, 1000])) {
  test(`attachment copy failure stays compact at ${width}px in ${theme}`, async ({
    page,
  }, info) => {
    const detail =
      "The request is not allowed by the user agent or the platform in the current context.";
    await page.addInitScript((message) => {
      let shouldFail = true;
      navigator.clipboard.write = async () => {
        if (!shouldFail) return;
        shouldFail = false;
        throw new DOMException(message, "NotAllowedError");
      };
    }, detail);
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await page.goto("/tests/browser/chat/transcript.html?artifacts");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");

    const row = page.locator(".user-message-row");
    const actions = page.locator(".user-message-actions");
    const copy = actions.locator('button[aria-label="Copy message"]');
    const originalIcon = await copy.locator("svg").innerHTML();
    await row.hover();
    await copy.click();
    const alert = actions.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert.locator("svg:not(button svg)")).toHaveCount(1);
    await expect(alert).toContainText("Copy failed. Try again.");
    await expect(alert).not.toContainText(detail);
    expect(await copy.locator("svg").innerHTML()).toBe(originalIcon);
    await page.screenshot({ path: info.outputPath(`copy-failure-${theme}-${width}.png`) });
    await alert.getByRole("button", { name: /^Details/ }).click();
    await expect(page.getByRole("dialog")).toContainText(detail);
    await page.keyboard.press("Escape");
    await copy.click();
    await expect(alert).toHaveCount(0);
    await expect(actions.getByRole("button", { name: "Copied" })).toBeVisible();
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`a waiting steer reads as a quiet sent message in ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await page.goto("/tests/browser/chat/transcript.html?working-followup&steer-waiting");
    await page.evaluate((value) => {
      document.documentElement.classList.toggle("theme-light", value === "light");
    }, theme);
    const waiting = page.locator('[data-steer-waiting="true"]');
    await expect(waiting).toContainText("Also check the API behavior.");
    await expect(waiting.locator("em")).toHaveText("Steers when ready");
    // It is no queue row and offers no message actions until the Host writes it.
    await expect(waiting.locator(".user-message-actions")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`steer-waiting-${theme}-1280.png`) });
  });

  test(`working rows survive repeated follow-up messages in ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await page.goto("/tests/browser/chat/transcript.html?working-followup");
    await page.evaluate((value) => {
      document.documentElement.classList.toggle("theme-light", value === "light");
    }, theme);
    const dock = page.getByRole("region", { name: "Turn activity", exact: true });
    const toggle = dock.getByRole("button", {
      name: /Background work, 1 subagent running · 1 command running/,
    });
    await expect(toggle).toBeVisible();
    await toggle.click();
    const research = dock.getByRole("button", { name: /Product research/ });
    const server = dock.getByRole("button", { name: /pnpm dev/ });
    await expect(research).toBeVisible();
    await expect(server).toBeVisible();
    for (let index = 0; index < 2; index++) {
      await page.getByRole("button", { name: "Send follow-up", exact: true }).click();
      await expect(toggle).toHaveAccessibleName(/1 subagent running · 1 command running/);
      await expect(research).toBeVisible();
      await expect(server).toBeVisible();
      await expect(dock.getByRole("button", { name: "Stop all", exact: true })).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath(`working-followup-${theme}-1280.png`) });
    // Stop all asks for a second press before it stops the work.
    const stopAll = dock.locator("[data-dock-stop-all]");
    await stopAll.click();
    await stopAll.click();
    await expect(dock).toHaveCount(0);
  });
}

for (const { theme, width } of themeByWidth([390, 1000])) {
  test(`mixed attachments remain readable and open at ${width}px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme as "light" | "dark" });
    await page.goto("/tests/browser/chat/transcript.html?chat-layout&mixed-attachments");
    await page.evaluate((value) => {
      document.documentElement.classList.toggle("theme-light", value === "light");
    }, theme);
    const strip = page.getByRole("group", { name: "Attachments", exact: true });
    const file = strip.locator('[data-attachment-chip="file"]');
    const image = strip.locator('[data-attachment-chip="image"]').first();
    await expect(file).toContainText("notes.txt");
    await expect(strip.locator('[data-attachment-chip="image"]')).toHaveCount(7);
    const fileBox = await file.boundingBox();
    const imageBox = await image.boundingBox();
    // File cards stay a compact content-width row above the responsive image gallery.
    expect(fileBox!.height).toBe(64);
    expect(imageBox!.width).toBeGreaterThan(88);
    expect(imageBox!.y).toBeGreaterThanOrEqual(fileBox!.y + fileBox!.height - 1);
    expect(await strip.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(
      await file
        .getByText("notes.txt", { exact: true })
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await scrollToAsReader(page, file);
    await file.getByText("notes.txt", { exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("pre")).toHaveText("Attachment file content");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      file.getByRole("button", { name: "Open notes.txt full screen", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog").locator("pre")).toHaveText("Attachment file content");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    // The reference lives in the message and opens the same file viewer.
    const reference = page.getByRole("button", {
      name: "Open [file1] (notes.txt) full screen",
      exact: true,
    });
    await reference.click();
    await expect(dialog.locator("pre")).toHaveText("Attachment file content");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(reference).toBeFocused();
  });
}

for (const { theme, width } of themeByWidth([320, 360, 800, 1280])) {
  test(`sent user image attachments scale cleanly without overflow in ${theme} at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await page.goto("/tests/browser/chat/transcript.html?user-images");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");

    const desktopCard = page.locator('[data-attachment-name="settings-desktop.png"]');
    await expect(desktopCard.locator("img")).toBeVisible();
    await expect(desktopCard.locator("img")).toHaveCSS("object-fit", "contain");
    await expect
      .poll(async () => {
        const box = await desktopCard.boundingBox();
        return box ? box.width / box.height : 0;
      })
      .toBeCloseTo(1280 / 800, 1);
    const desktopBox = (await desktopCard.boundingBox())!;
    expect(desktopBox.width).toBeGreaterThanOrEqual(width >= 800 ? 380 : 200);
    expect(desktopBox.height).toBeLessThanOrEqual(322);

    const portraitCard = page.locator('[data-attachment-name="mobile-portrait.png"]');
    await scrollToAsReader(page, portraitCard);
    await expect(portraitCard.locator("img")).toBeVisible();
    await expect
      .poll(async () => {
        const box = await portraitCard.boundingBox();
        return box ? box.width / box.height : 0;
      })
      .toBeCloseTo(390 / 844, 1);
    const portraitBox = (await portraitCard.boundingBox())!;
    expect(portraitBox.height).toBeLessThanOrEqual(322);

    // Remote image reserves stable dimensions before load, then settles to its 16:9 aspect ratio.
    const remoteCard = page.locator('[data-attachment-name="remote-capture.png"]');
    await scrollToAsReader(page, remoteCard);
    const pendingRemoteBox = (await remoteCard.boundingBox())!;
    expect(pendingRemoteBox.width).toBeGreaterThanOrEqual(180);
    expect(pendingRemoteBox.height).toBeGreaterThanOrEqual(100);
    await page.evaluate(() => {
      (window as Window & { __resolveRemoteImage?: () => void }).__resolveRemoteImage?.();
    });
    await expect(remoteCard.locator("img")).toBeVisible();
    await expect
      .poll(async () => {
        const box = await remoteCard.boundingBox();
        return box ? box.width / box.height : 0;
      })
      .toBeCloseTo(960 / 540, 1);

    // 2-image pair stays side-by-side even at 320px without overflow.
    const pairBefore = page.locator('[data-attachment-name="before.png"]');
    const pairAfter = page.locator('[data-attachment-name="after.png"]');
    await scrollToAsReader(page, pairBefore);
    const [beforeBox, afterBox] = await Promise.all([
      pairBefore.boundingBox(),
      pairAfter.boundingBox(),
    ]);
    expect(beforeBox!.y).toBeCloseTo(afterBox!.y, 0);
    expect(beforeBox!.x).toBeLessThan(afterBox!.x);

    // Mixed file + 4-image gallery keeps file readable and wraps images cleanly without overflow.
    const mixedRow = page.locator('[data-prompt-anchor="mixed-gallery-user"]');
    await scrollToAsReader(page, mixedRow);
    const reportChip = mixedRow.locator('[data-attachment-chip="file"]');
    const mixedImages = mixedRow.locator('[data-attachment-chip="image"]');
    await expect(mixedImages).toHaveCount(4);
    const reportBox = (await reportChip.boundingBox())!;
    const mixedBoxes = await Promise.all(
      (await mixedImages.all()).map((item) => item.boundingBox()),
    );
    expect(reportBox.height).toBe(64);
    expect(mixedBoxes[0]!.y).toBeGreaterThanOrEqual(reportBox.y + reportBox.height - 1);
    if (width >= 800) {
      expect(mixedBoxes[0]!.y).toBeCloseTo(mixedBoxes[2]!.y, 0);
      expect(mixedBoxes[3]!.y).toBeGreaterThan(mixedBoxes[2]!.y);
      expect(mixedBoxes[0]!.x).toBeLessThan(mixedBoxes[1]!.x);
      expect(mixedBoxes[1]!.x).toBeLessThan(mixedBoxes[2]!.x);
      expect(mixedBoxes[3]!.x).toBeCloseTo(mixedBoxes[2]!.x, 0);
    } else {
      expect(mixedBoxes[0]!.y).toBeCloseTo(mixedBoxes[1]!.y, 0);
      expect(mixedBoxes[2]!.y).toBeGreaterThan(mixedBoxes[1]!.y);
    }

    // No horizontal overflow anywhere in the transcript or attachment containers.
    const overflow = await page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".agent-transcript, .user-message-attachments, [data-user-attachment-images]",
        ),
      );
      return nodes
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => ({
          cls: node.className,
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
        }));
    });
    expect(overflow).toEqual([]);

    if (info.project.name === "chromium") {
      await scrollToAsReader(page, desktopCard);
      await page.screenshot({
        path: `temp/verification/user-image-attachments/single-${theme}-${width}.png`,
      });
      await scrollToAsReader(page, mixedRow);
      await page.screenshot({
        path: `temp/verification/user-image-attachments/gallery-${theme}-${width}.png`,
      });
    }

    // Keyboard open, lightbox zoom, and Escape focus return.
    const trigger = mixedRow.getByRole("button", { name: "Open panel-1.png full screen" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Image preview: panel-1.png" });
    await expect(dialog.getByRole("img")).toBeVisible();
    await dialog.getByRole("button", { name: "Zoom in" }).click();
    await expect(dialog.getByText("150%")).toBeVisible();
    await dialog.getByRole("button", { name: "Reset zoom" }).click();
    await expect(dialog.getByText("100%")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}
