import type { Locator, Page } from "@playwright/test";

/**
 * Bring a transcript element into view the way a reader does. The transcript follows its tail and
 * treats a script-driven scroll as not the reader's, so on WebKit it snaps back before the click
 * lands; a real wheel gesture leaves the tail and stays.
 */
export async function scrollToAsReader(page: Page, target: Locator, center = false) {
  const viewport = page.viewportSize()!;
  const wheelPoint = await target
    .evaluate((node, preferLeftGutter) => {
      let current: Element | null = node.parentElement;
      while (current) {
        const style = getComputedStyle(current);
        const scrollable =
          (style.overflowY === "auto" || style.overflowY === "scroll") &&
          current.scrollHeight > current.clientHeight + 1;
        if (scrollable) {
          const rect = current.getBoundingClientRect();
          const inset = Math.min(24, Math.max(4, rect.width / 4));
          return {
            x: preferLeftGutter ? rect.left + inset : rect.right - inset,
            top: rect.top + current.clientTop,
            bottom: rect.top + current.clientTop + current.clientHeight,
          };
        }
        current = current.parentElement;
      }
      return null;
    }, center)
    .catch(() => null);
  const top = Math.max(0, wheelPoint?.top ?? 0);
  const bottom = Math.min(viewport.height, wheelPoint?.bottom ?? viewport.height);
  const middle = (top + bottom) / 2;
  const height = bottom - top;
  await page.mouse.move(wheelPoint ? wheelPoint.x : center ? 24 : viewport.width - 24, middle);
  let stalled = 0;
  let lastY: number | null = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const box = await target.boundingBox();
    if (box) {
      const midpoint = box.y + box.height / 2;
      const inViewport = box.y >= top && box.y + box.height <= bottom;
      if (center ? midpoint >= top + height / 4 && midpoint <= top + height * 0.65 : inViewport)
        return;
      if (lastY !== null && Math.abs(box.y - lastY) < 1) {
        stalled += 1;
        // At the top or bottom scroll boundary, a row already inside the viewport cannot center further.
        if (stalled >= 2 && inViewport) return;
      } else {
        stalled = 0;
      }
      lastY = box.y;
    }
    const delta = box ? box.y + box.height / 2 - middle : -height;
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(150);
  }
}
