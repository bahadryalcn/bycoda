import { expect, test } from "@playwright/test";

test("narrow Markdown tables scroll within the panel and keep readable top-aligned columns", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/tests/browser/chat/upstream-011.html", { waitUntil: "domcontentloaded" });
  const cells = page.locator('[data-table-panel] [data-streamdown="table-cell"]');
  await expect(cells).toHaveCount(6);
  const layout = await page.evaluate(() => {
    const panel = document.querySelector("[data-table-panel]") as HTMLElement;
    const cell = panel.querySelector('[data-streamdown="table-cell"]') as HTMLElement;
    const nodes = [...panel.querySelectorAll<HTMLElement>("div")];
    const scroller = nodes.find(
      (node) => node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX === "auto",
    );
    return {
      panel: panel.getBoundingClientRect().width,
      cell: cell.getBoundingClientRect().width,
      align: getComputedStyle(cell).verticalAlign,
      scrolls: !!scroller,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(layout.cell).toBeGreaterThanOrEqual(96);
  expect(layout.align).toBe("top");
  expect(layout.scrolls).toBe(true);
  expect(layout.pageOverflow).toBeLessThanOrEqual(1);
});

test("large open fences finish without losing line numbers, collapse controls or literal content", async ({
  page,
}) => {
  await page.goto("/tests/browser/chat/upstream-011.html", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Finish code", exact: true }).click();
  const body = page.locator('[data-code-panel] [data-streamdown="code-block-body"]');
  await expect(body).toContainText('const value349 = { text: "line 349", count: 349 };');
  await expect(body.locator("code > span")).toHaveCount(350);
  await expect(page.locator("[data-code-panel] .markdown-code-toggle")).toBeVisible();
});

test("the actions of a code block without a language never cover its text", async ({
  page,
}, info) => {
  await page.goto("/tests/browser/chat/upstream-011.html", { waitUntil: "domcontentloaded" });
  const shell = page.locator("[data-untagged-panel] .markdown-code-shell");
  await expect(shell.locator("code > span")).toHaveCount(15);
  for (const wrap of [true, false]) {
    await page.evaluate(
      (on) => document.documentElement.classList.toggle("appearance-word-wrap", on),
      wrap,
    );
    const gap = await shell.evaluate((node) => {
      const text = node.querySelector("code > span")!.getBoundingClientRect();
      const actions = [...node.querySelectorAll(".markdown-code-copy")];
      return text.top - Math.max(...actions.map((action) => action.getBoundingClientRect().bottom));
    });
    expect(gap).toBeGreaterThanOrEqual(0);
    await shell.screenshot({ path: info.outputPath(`untagged-wrap-${wrap}.png`) });
  }
});

test("a fence with two views keeps every header control apart and in place", async ({
  page,
}, info) => {
  await page.goto("/tests/browser/chat/upstream-011.html", { waitUntil: "domcontentloaded" });
  const panel = page.locator("[data-json-panel]");
  const strip = panel.getByRole("tablist", { name: "JSON view" });
  const treeBox = (await strip.boundingBox())!;
  await panel.getByRole("tab", { name: "Raw", exact: true }).click();
  const fold = panel.getByRole("button", { name: "Collapse code block", exact: true });
  const foldBox = (await fold.boundingBox())!;
  const rawBox = (await strip.boundingBox())!;
  const copyBox = (await panel.getByRole("button", { name: "Copy code" }).boundingBox())!;
  // The strip is anchored at its end; its start follows the bold label's width, which depends on the font.
  expect(rawBox.x + rawBox.width).toBeCloseTo(treeBox.x + treeBox.width, 0);
  expect(foldBox.x + foldBox.width).toBeLessThanOrEqual(rawBox.x);
  expect(rawBox.x + rawBox.width).toBeLessThanOrEqual(copyBox.x + 1);
  await panel.screenshot({ path: info.outputPath("json-raw.png") });
  await fold.focus();
  await page.keyboard.press("Enter");
  const unfold = panel.locator(".markdown-code-toggle");
  await expect(unfold).toHaveAttribute("aria-expanded", "false");
  await expect(unfold).toBeFocused();
  await expect(strip).toHaveCount(0);
  await panel.screenshot({ path: info.outputPath("json-collapsed.png") });
});

test("a formula wider than the reply scrolls in place", async ({ page }, info) => {
  await page.goto("/tests/browser/chat/upstream-011.html", { waitUntil: "domcontentloaded" });
  const formula = page.locator("[data-formula-panel] .katex-display");
  await expect(formula).toBeVisible();
  const size = await formula.evaluate((node) => {
    node.scrollLeft = 10_000;
    return {
      moved: node.scrollLeft,
      width: node.clientWidth,
      vertical: node.scrollHeight - node.clientHeight,
    };
  });
  expect(size.moved).toBeGreaterThan(0);
  expect(size.width).toBeLessThanOrEqual(600);
  expect(size.vertical).toBeLessThanOrEqual(1);
  await formula.screenshot({ path: info.outputPath("formula.png") });
});

test("image cursor zoom, pan, double-click reset and keys stay inside the image scope", async ({
  page,
}) => {
  await page.goto("/tests/browser/chat/upstream-011.html", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Open image", exact: true }).click();
  await page.evaluate(() => {
    document.documentElement.style.zoom = "0.8";
  });
  const dialog = page.getByRole("dialog");
  const image = dialog.locator("img");
  await expect(image).toBeVisible();
  const before = (await image.boundingBox())!;
  const point = { x: before.x + before.width * 0.7, y: before.y + before.height * 0.4 };
  const pixelRatio = await page.evaluate(() => devicePixelRatio);
  await page.mouse.move(point.x, point.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(before.width);
  const after = (await image.boundingBox())!;
  expect(after.x + after.width * 0.7).toBeCloseTo(point.x, 0);
  expect(after.y + after.height * 0.4).toBeCloseTo(point.y, 0);
  expect(await page.evaluate(() => devicePixelRatio)).toBe(pixelRatio);
  await page.mouse.down();
  await page.mouse.move(point.x - 70, point.y + 35, { steps: 5 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  const panned = (await image.boundingBox())!;
  expect(panned.x).toBeLessThan(after.x - 40);
  await image.dblclick();
  await expect.poll(async () => (await image.boundingBox())!.width).toBeCloseTo(before.width, 0);
  await image.click();
  await page.keyboard.press("+");
  await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(before.width);
  await page.keyboard.press("0");
  await expect.poll(async () => (await image.boundingBox())!.width).toBeCloseTo(before.width, 0);
  await page.getByRole("button", { name: "Close image preview", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});
