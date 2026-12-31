import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const SHOTS = "temp/verification/secrets-overlap-fix";
const LONG = [
  { name: "DOKPLOY_API_KEY", text: "Sohbete yazma." },
  { name: "PF_PORTAL_LOGIN_PASSWORD", text: "sonra onu da isteyeceğim" },
  { name: "UNBROKEN_URL_TOKEN", text: "0123456789abcdef" },
];

async function openSecrets(page: Page, theme: "dark" | "light") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    `/tests/browser/settings/settings.html?section=secrets&secrets=1&theme=${theme}&lang=en&terminal=normal`,
  );
  const form = page.locator('[data-settings-section="secrets"]');
  await expect(form).toBeVisible();
  await expect(form.getByText("DOKPLOY_API_KEY")).toBeVisible();
  return form;
}

for (const wake of ["timer", "focus"] as const) {
  test(`secret expiry updates on ${wake} with the inventory open`, async ({ page }) => {
    const start = new Date("2026-01-10T09:00:00Z");
    await page.clock.install({ time: start });
    const form = await openSecrets(page, "light");
    const due = form.locator('[data-settings-part="row"]', {
      hasText: "Staging DB password (fixture)",
    });
    await expect(due).toContainText("Expires");
    if (wake === "timer") await page.clock.fastForward(2 * 86400_000 + 1000);
    else {
      await page.clock.setSystemTime(new Date(start.getTime() + 3 * 86400_000));
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
      });
    }
    await expect(due).toContainText("Expired");
    await expect(
      form.locator('[data-settings-part="row"]', { hasText: "DOKPLOY_API_KEY" }),
    ).not.toContainText("Expired");
  });
}

for (const theme of ["dark", "light"] as const) {
  for (const width of [800, 1280]) {
    test(`long secret descriptions wrap beside the date and remove button ${theme} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      const form = await openSecrets(page, theme);
      for (const { name, text } of LONG) {
        const row = form.locator('[data-settings-part="row"]', { hasText: name });
        const description = row.locator(".settings-row-label").getByText(text, { exact: false });
        const control = row.locator(".settings-row-control");
        const label = row.locator(".settings-row-label");
        const [d, c, l, r] = await Promise.all([
          description.boundingBox(),
          control.boundingBox(),
          label.boundingBox(),
          row.boundingBox(),
        ]);
        expect(d && c && l && r, name).toBeTruthy();
        // Zero overlap: the description ends before the date and remove button begin.
        expect(d!.x + d!.width, `${name} overlaps controls`).toBeLessThanOrEqual(c!.x);
        // Zero clipping: the whole description fits inside its column and the row.
        expect(d!.x + d!.width, `${name} leaves label`).toBeLessThanOrEqual(l!.x + l!.width + 0.5);
        expect(c!.x + c!.width, `${name} leaves row`).toBeLessThanOrEqual(r!.x + r!.width + 0.5);
        const overflow = await description.evaluate((node) => {
          let el: HTMLElement | null = node as HTMLElement;
          let worst = 0;
          while (el && !el.matches(".settings-row")) {
            worst = Math.max(worst, el.scrollWidth - el.clientWidth);
            el = el.parentElement;
          }
          return worst;
        });
        expect(overflow, `${name} clips horizontally`).toBeLessThanOrEqual(1);
        // The full text is visible, not an ellipsis of it.
        const clamped = await description.evaluate(
          (node) => node.scrollHeight > node.clientHeight + 1,
        );
        expect(clamped, `${name} hides lines`).toBe(false);
      }
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        )
        .toBeLessThanOrEqual(0);
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: `${SHOTS}/${theme}-${width}.png` });
    });
  }
}

test("project groups keep vertical breathing room", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const form = await openSecrets(page, "dark");
  const heads = form.locator("details > summary");
  await expect(heads).toHaveCount(2);
  const cards = form.locator("details > :not(summary)");
  const [card, nextHead] = await Promise.all([
    cards.first().boundingBox(),
    heads.nth(1).boundingBox(),
  ]);
  // Both groups open: the second header clears the first card's bottom border by a full gap.
  expect(nextHead!.y - (card!.y + card!.height)).toBeGreaterThanOrEqual(16);
  // And stays clear when the second group is collapsed.
  await heads.nth(1).click();
  await expect
    .poll(async () => (await form.locator("details").nth(1).getAttribute("open")) === null)
    .toBe(true);
  const [card2, nextHead2] = await Promise.all([
    cards.first().boundingBox(),
    heads.nth(1).boundingBox(),
  ]);
  expect(nextHead2!.y - (card2!.y + card2!.height)).toBeGreaterThanOrEqual(16);
});
