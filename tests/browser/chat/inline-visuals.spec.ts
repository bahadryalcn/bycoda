import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { themeByWidth } from "../support/uiLayoutAssertions";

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

// Neither the theme nor the width changes what this asserts, so one combination runs.
for (const { theme, width } of themeByWidth([1280]))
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

type FixtureRequest = { method: string; params: Record<string, unknown> };
const hostRequests = (page: Page, method: string) =>
  page.evaluate(
    (name) =>
      (
        window as unknown as { inlineVisualFixture: { requests: FixtureRequest[] } }
      ).inlineVisualFixture.requests
        .filter((request) => request.method === name)
        .map((request) => request.params),
    method,
  );
const appsDirectory = "temp/verification/mcp-apps";
const appView = { sessionId: "fixture-session", visualId: "a".repeat(64) };

test("MCP app runs a tool only after the owner allows it outside the frame", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/chat/inline-visuals.html?mcp-app");
  const suspend = appFrame(page).getByRole("button", { name: "Suspend" });
  const status = appFrame(page).getByRole("status");
  const dialog = page.getByRole("dialog", { name: "MCP tool approval" });
  await expect(suspend).toBeEnabled();

  await suspend.click();
  await expect(dialog).toContainText("From Clerk");
  await expect(dialog).toContainText("This app wants to run the suspend_user tool.");
  await expect(dialog.locator("pre")).toHaveText('{\n  "id": "user_fixture"\n}');
  await mkdir(appsDirectory, { recursive: true });
  await page.screenshot({ path: `${appsDirectory}/approval-dark-1280.png` });
  await dialog.getByRole("button", { name: "Deny", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(status).toHaveText("Declined");

  await suspend.click();
  await dialog.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(status).toHaveText("Suspended");
  await expect(dialog).toHaveCount(0);
  // The Host remembers the approval, so the next call runs without asking.
  await suspend.click();
  await expect
    .poll(async () => (await hostRequests(page, "sessions.mcpApp.callTool")).length)
    .toBe(4);
  await expect(dialog).toHaveCount(0);
  const calls = await hostRequests(page, "sessions.mcpApp.callTool");
  // The server is never sent: the Host takes it from the stored app record.
  for (const call of calls)
    expect(call).toMatchObject({
      ...appView,
      name: "suspend_user",
      arguments: { id: "user_fixture" },
    });
  expect(calls.map((call) => call.confirmed)).toEqual([undefined, undefined, true, undefined]);

  await appFrame(page).getByRole("button", { name: "Share selection" }).click();
  await expect(status).toHaveText("Shared");
  expect(await hostRequests(page, "sessions.mcpApp.modelContext")).toEqual([
    { ...appView, text: "Selected user_fixture" },
  ]);
});

test("an MCP app tool in Full access runs without a dialog", async ({ page }) => {
  await page.goto("/tests/browser/chat/inline-visuals.html?mcp-app&full-access");
  await appFrame(page).getByRole("button", { name: "Suspend" }).click();
  await expect(appFrame(page).getByRole("status")).toHaveText("Suspended");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const)
  for (const width of [1280, 800])
    test(`MCP app inline and full screen: ${theme} ${width}`, async ({ page }) => {
      await mkdir(appsDirectory, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/inline-visuals.html?mcp-app&theme=${theme}`);
      const mode = appFrame(page).locator("#mode");
      await expect(appFrame(page).getByRole("button", { name: /Example Review/ })).toBeVisible();
      await expect(mode).toHaveText("inline");
      // The app sits on the chat pane's ground without a frame, and all of it fits below the title.
      const ground = await appFrame(page)
        .locator("body")
        .evaluate((body) => getComputedStyle(body).backgroundColor);
      await expect(page.locator(".chat-pane-background")).toHaveCSS("background-color", ground);
      await expect(page.locator('section[aria-label="Clerk · list_users"]')).toHaveCSS(
        "border-top-width",
        "0px",
      );
      const spare = () =>
        appFrame(page)
          .locator("body")
          .evaluate(
            () => innerHeight - Math.ceil(document.documentElement.getBoundingClientRect().height),
          );
      await expect.poll(spare).toBe(0);
      await page.screenshot({ path: `${appsDirectory}/inline-${theme}-${width}.png` });

      // The app asks for full screen; the shared full-size dialog hosts the same frame.
      const full = page.getByRole("dialog", { name: "Clerk · list_users" });
      await appFrame(page).getByRole("button", { name: "View larger" }).click();
      await expect(full).toBeVisible();
      await expect(full.locator("iframe")).toBeVisible();
      await expect(mode).toHaveText("fullscreen");
      await page.screenshot({ path: `${appsDirectory}/fullscreen-${theme}-${width}.png` });
      await full.getByRole("button", { name: "Close", exact: true }).click();
      await expect(full).toHaveCount(0);
      await expect(mode).toHaveText("inline");

      // The owner's own Expand tells the app as well.
      await page.getByRole("button", { name: "Expand", exact: true }).click();
      await expect(full).toBeVisible();
      await expect(mode).toHaveText("fullscreen");
      await full.getByRole("button", { name: "Close", exact: true }).click();
      await expect(mode).toHaveText("inline");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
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

for (const { theme, width } of themeByWidth([1280, 800], "dark")) {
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
    // Source, Open in panel, Expand and Reload preview (inline visuals omit sandbox openActions).
    await expect(toolbarButtons).toHaveCount(4);
    await expect(card.getByRole("img", { name: "Preview restrictions" })).toHaveCount(0);
    await card.hover();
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

for (const { theme, width } of themeByWidth([1280, 800], "dark"))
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
    // The page sits on the chat pane's own ground, so no edge shows around it.
    await expect(page.locator(".chat-pane-background")).toHaveCSS(
      "background-color",
      colors.background,
    );
    // Change the viewer's accent without switching schemes or replacing the saved HTML.
    const accent = theme === "dark" ? "rgb(195, 154, 255)" : "rgb(0, 117, 115)";
    await page.evaluate((color) => {
      document.documentElement.style.setProperty("--user-accent-solid", color);
    }, accent);
    await expect(frame(page).locator(".bar i").first()).toHaveCSS("background-color", accent);
    const card = page.locator('section[aria-label="Agent crew"]');
    await expect(card).toBeVisible();
    // The fixture declares 260px; the card takes the height the page really needs, both ways.
    const needed = () =>
      frame(page)
        .locator("body")
        .evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height));
    const cardHeight = async () => (await card.boundingBox())!.height;
    await expect.poll(async () => (await cardHeight()) - (await needed())).toBe(0);
    const before = await cardHeight();
    expect(before).not.toBe(260);
    await page.screenshot({ path: `${directory}/${theme}-${width}-stored.png` });
    await frame(page)
      .locator("body")
      .evaluate((body) => {
        const more = document.createElement("div");
        more.id = "more";
        more.style.height = "120px";
        body.append(more);
      });
    await expect.poll(cardHeight).toBe(before + 120);
    await frame(page)
      .locator("#more")
      .evaluate((more) => more.remove());
    await expect.poll(cardHeight).toBe(before);
  });
