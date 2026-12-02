import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const directory = "temp/verification/inline-visuals";
const title = "From selection to reference";
const frame = (page: Page) => page.frameLocator('iframe[title="HTML live preview"]');
const appFrame = (page: Page) => frame(page).frameLocator('iframe[title="MCP app"]');
const appDirectory = "temp/verification/mcp-app-message";
const proposedMessage = "Show me the user card for user_fixture (application app_fixture).";
const sentMessages = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { inlineVisualFixture: { sent: string[] } }).inlineVisualFixture.sent,
  );

for (const theme of ["dark", "light"])
  for (const width of [1280, 800])
    test(`MCP app confirms the exact chat message: ${theme} ${width}`, async ({ page }) => {
      await mkdir(appDirectory, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/chat/inline-visuals.html?mcp-app&theme=${theme}`);
      const user = appFrame(page).getByRole("button", { name: /Example Review/ });
      await expect(user).toBeVisible();
      await page.screenshot({ path: `${appDirectory}/card-${theme}-${width}.png` });

      const dialog = page.getByRole("dialog", { name: "Send message" });
      await user.click();
      await expect(dialog).toContainText("From Clerk");
      await expect(dialog).toContainText(proposedMessage);
      expect(await sentMessages(page)).toEqual([]);
      await page.screenshot({ path: `${appDirectory}/confirm-${theme}-${width}.png` });

      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(appFrame(page).getByRole("status")).toHaveText("Declined");
      expect(await sentMessages(page)).toEqual([]);

      await user.click();
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      expect(await sentMessages(page)).toEqual([]);

      await user.evaluate((row) => {
        (row as HTMLButtonElement).click();
        (row as HTMLButtonElement).click();
      });
      await expect(dialog).toHaveCount(1);
      await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(appFrame(page).getByRole("status")).toHaveText("Accepted");
      expect(await sentMessages(page)).toEqual([proposedMessage]);
      await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Keep my existing draft.",
      );
    });

test("a read-only MCP app card cannot offer a chat message", async ({ page }) => {
  await page.goto("/tests/browser/chat/inline-visuals.html?mcp-app&read-only");
  await appFrame(page)
    .getByRole("button", { name: /Example Review/ })
    .click();
  await expect(appFrame(page).getByRole("status")).toHaveText("Declined");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await sentMessages(page)).toEqual([]);
});

test("switching conversations withdraws an MCP app offer from the previous conversation", async ({
  page,
}) => {
  await page.goto("/tests/browser/chat/inline-visuals.html?mcp-app&switcher");
  const user = appFrame(page).getByRole("button", { name: /Example Review/ });
  const dialog = page.getByRole("dialog", { name: "Send message" });
  const switchSession = () =>
    page
      .locator("[data-fixture-switch]")
      .evaluate((button) => (button as HTMLButtonElement).click());
  await user.click();
  await expect(dialog).toBeVisible();
  await switchSession();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Clerk · list_users" })).toHaveCount(0);
  await switchSession();
  await expect(user).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(await sentMessages(page)).toEqual([]);
});

for (const theme of ["dark", "light"])
  for (const width of [1280, 800]) {
    test(`inline visual states and recovery: ${theme} ${width}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await mkdir(directory, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/inline-visuals.html?theme=${theme}`, {
        waitUntil: "domcontentloaded",
      });
      await expect(
        frame(page).getByRole("heading", { name: "Keep context attached." }),
      ).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        "Keep my existing draft.",
      );
      const card = page.locator(`section[aria-label="${title}"]`);
      const toolbarButtons = card.getByRole("button");
      // Source, Open in panel, Expand and Reload preview.
      await expect(toolbarButtons).toHaveCount(4);
      const restrictions = card.getByRole("img", { name: "Preview restrictions" });
      await restrictions.hover();
      await expect(page.getByRole("tooltip")).toContainText("external data requests");
      await restrictions.click();
      await expect(page.getByRole("dialog", { name: "Preview restrictions" })).toHaveCount(0);
      const positions = await toolbarButtons.evaluateAll((buttons) =>
        buttons.map((button) => button.getBoundingClientRect().top),
      );
      expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(2);
      await page.screenshot({ path: `${directory}/${theme}-${width}-inline.png` });

      await frame(page).getByRole("button", { name: "Add a reference" }).click();
      await expect(frame(page).locator("#count")).toHaveText("1 reference");
      const before = await page.evaluate(
        () =>
          (window as unknown as { inlineVisualFixture: { calls: string[] } }).inlineVisualFixture
            .calls.length,
      );
      await page.getByRole("button", { name: "Source", exact: true }).click();
      await expect(card.locator("pre")).toContainText("Keep context attached.");
      await expect(card.locator("iframe")).toBeHidden();
      await page.screenshot({ path: `${directory}/${theme}-${width}-source.png` });
      await page.getByRole("button", { name: "Source", exact: true }).click();
      await expect(frame(page).locator("#count")).toHaveText("1 reference");
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { inlineVisualFixture: { calls: string[] } }).inlineVisualFixture
              .calls.length,
        ),
      ).toBe(before);

      await page.getByRole("button", { name: "Open in panel", exact: true }).click();
      const panel = page.getByRole("dialog", { name: title, exact: true });
      await expect(panel).toBeVisible();
      await expect(panel.locator("iframe")).toBeVisible();
      await expect(
        frame(page).getByRole("heading", { name: "Keep context attached." }),
      ).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeEditable();
      const resize = panel.getByRole("separator", { name: "Resize panel" });
      const defaultWidth = Math.min(640, Math.max(320, width / 2));
      await resize.focus();
      await resize.press("ArrowLeft");
      await expect(resize).toHaveAttribute("aria-valuenow", String(defaultWidth + 16));
      await resize.press("Enter");
      await expect(resize).toHaveAttribute("aria-valuenow", String(defaultWidth));
      await page.screenshot({ path: `${directory}/${theme}-${width}-panel.png` });
      await panel.getByRole("button", { name: "Expand", exact: true }).click();
      const expanded = page.getByRole("dialog", { name: title, exact: true });
      await expect(expanded).toBeVisible();
      await expect(
        frame(page).getByRole("heading", { name: "Keep context attached." }),
      ).toBeVisible();
      await page.screenshot({ path: `${directory}/${theme}-${width}-expanded.png` });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Expand", exact: true })).toBeFocused();
      await page.getByRole("button", { name: "Open in panel", exact: true }).click();
      await page
        .getByRole("dialog", { name: title, exact: true })
        .getByRole("button", { name: "Close", exact: true })
        .click();
      await expect(page.getByRole("button", { name: "Open in panel", exact: true })).toBeFocused();
      await page.getByRole("button", { name: "Open in panel", exact: true }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Open in panel", exact: true })).toBeFocused();

      await page.evaluate(() => {
        (window as unknown as { inlineVisualFixture: { fail: boolean } }).inlineVisualFixture.fail =
          true;
      });
      await page.getByRole("button", { name: "Reload preview", exact: true }).click();
      await expect(page.getByRole("alert")).toContainText("Couldn’t preview this file");
      await page.screenshot({ path: `${directory}/${theme}-${width}-error.png` });
      await page.evaluate(() => {
        (window as unknown as { inlineVisualFixture: { fail: boolean } }).inlineVisualFixture.fail =
          false;
      });
      await page.getByRole("button", { name: "Reload preview", exact: true }).click();
      await expect(
        frame(page).getByRole("heading", { name: "Keep context attached." }),
      ).toBeVisible();
      await expect(frame(page).locator("#count")).toHaveText("0 references");
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        "Keep my existing draft.",
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      expect(errors).toEqual([]);
    });
  }

for (const theme of ["dark", "light"])
  for (const width of [1280, 800])
    test(`stored visual reference uses the app theme: ${theme} ${width}`, async ({ page }) => {
      await mkdir(directory, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/inline-visuals.html?theme=${theme}&stored`, {
        waitUntil: "domcontentloaded",
      });
      await expect(frame(page).getByText("Main agent")).toBeVisible();
      const colors = await frame(page)
        .locator("body")
        .evaluate((body) => ({
          background: getComputedStyle(body).backgroundColor,
          card: getComputedStyle(body.querySelector(".card")!).backgroundColor,
        }));
      expect(colors.card).not.toBe(colors.background);
      await expect(page.locator('section[aria-label="Agent crew"]')).toBeVisible();
      await page.screenshot({ path: `${directory}/${theme}-${width}-stored.png` });
    });
