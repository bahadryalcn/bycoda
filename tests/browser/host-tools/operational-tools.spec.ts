import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { themeByWidth } from "../support/uiLayoutAssertions";

type Fixture = {
  calls: string[];
  hold: (name: string) => void;
  finish: (name: string, message?: string) => void;
};
const fixture = async (page: Page, method: "hold" | "finish", name: string, error?: string) =>
  page.evaluate(
    ({ method, name, error }) =>
      (window as unknown as { operationalFixture: Fixture }).operationalFixture[method](
        name,
        error,
      ),
    { method, name, error },
  );
const evidence = "temp/verification/2026-10-25-apple-ui/operational-tools";

for (const theme of ["light", "dark"]) {
  test(`device popover titles stay proportional to actions in ${theme} mode`, async ({ page }) => {
    await page.goto(`/tests/browser/host-tools/operational-tools.html?theme=${theme}`);
    await page.getByRole("button", { name: "Device options", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "Device options" });
    const action = menu.getByRole("button", { name: "Press by coordinates" });
    await expect(action).toBeVisible();
    const rowSize = await action.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    for (const name of ["Device options", "Press by coordinates"]) {
      const dialog = page.getByRole("dialog", { name, exact: true });
      const title = dialog.getByRole("heading", { name, level: 2 });
      await expect(title).toBeVisible();
      await dialog.screenshot({
        path: `temp/verification/device-type/${theme}-${name}.png`,
      });
      const size = await title.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
      expect(size).toBeGreaterThanOrEqual(rowSize);
      expect(size).toBeLessThanOrEqual(rowSize * 1.2);
      if (name === "Device options") await action.click();
    }
  });
}

test("device controls show pending only at the initiating action and recover from capture errors", async ({
  page,
}) => {
  await page.goto("/tests/browser/host-tools/operational-tools.html");
  await expect(page.getByRole("img", { name: "Current device screen" })).toBeVisible();
  await page.getByRole("button", { name: "Live view", exact: true }).click();
  await fixture(page, "hold", "add");
  // Adding the device is a secondary action in the device options menu.
  await page.getByRole("button", { name: "Device options", exact: true }).click();
  const add = page.getByRole("button", { name: "Add device to conversation", exact: true });
  // Keyboard activation: WebKit does not focus buttons on pointer clicks.
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(add).toHaveAttribute("aria-busy", "true");
  await expect(add).toBeFocused();
  await expect(page.locator("button[aria-busy=true]")).toHaveCount(1);
  await expect(page.getByText("Working on the host…", { exact: true })).toHaveCount(0);
  await fixture(page, "finish", "add");
  await expect(add).not.toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("status")).toContainText("Device added to draft.");
  await page.keyboard.press("Escape");
  await expect(add).toHaveCount(0);
  await fixture(page, "hold", "capture");
  const capture = page.getByRole("button", { name: "Capture", exact: true });
  await capture.click();
  await expect(capture).toHaveAttribute("aria-busy", "true");
  await fixture(page, "finish", "capture", "Device screenshot exceeds 4 MiB");
  await expect(page.getByRole("alert")).toContainText("Device screen unavailable");
  await expect(page.getByRole("alert")).toContainText("Device screenshot exceeds 4 MiB");
  await expect(page.getByText("Could not load devices", { exact: true })).toHaveCount(0);
  await expect(capture).toBeEnabled();
  await capture.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("server details, logs and startup retain local pending feedback and clear failed startup state", async ({
  page,
}) => {
  await page.goto("/tests/browser/host-tools/operational-tools.html?tool=servers");
  // Process details is an item of the selected server's Actions menu; that trigger shows the pending state.
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await expect(actions).toBeVisible();
  await fixture(page, "hold", "devServers.details");
  await actions.click();
  await page.getByRole("menuitem", { name: "Process details", exact: true }).click();
  await expect(actions).toHaveAttribute("aria-busy", "true");
  await expect(actions).toBeFocused();
  await expect(page.getByRole("button", { name: "Open in preview", exact: true })).toBeEnabled();
  await fixture(page, "finish", "devServers.details");
  await expect(actions).not.toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("region", { name: "Selected process details" })).toBeVisible();
  await fixture(page, "hold", "devServers.logs");
  const logs = page.getByRole("button", { name: "Show logs", exact: true });
  await logs.click();
  await expect(logs).toHaveAttribute("aria-busy", "true");
  await fixture(page, "finish", "devServers.logs");
  await expect(page.getByLabel("Server logs")).toContainText("Ready on port 3000");
  await page.getByRole("button", { name: "Start server", exact: true }).click();
  await page.getByLabel("Server name", { exact: true }).fill("Second server");
  await page.getByLabel("Server command", { exact: true }).fill("pnpm dev");
  await fixture(page, "hold", "devServers.start");
  const start = page.getByRole("button", { name: "Start command", exact: true });
  await start.click();
  await expect(start).toHaveAttribute("aria-busy", "true");
  await expect(page.getByText("Starting", { exact: true })).toHaveCount(0);
  await fixture(page, "finish", "devServers.start", "Fixture host is unavailable");
  await expect(start).not.toHaveAttribute("aria-busy", "true");
  await expect(start).toBeEnabled();
  await expect(page.getByRole("alert")).toContainText("The server action failed.");
  await expect(page.getByRole("alert")).toContainText("Fixture host is unavailable");
  await expect(page.getByLabel("Server name", { exact: true })).toHaveValue("Second server");
});

test("device setup guidance stays visible and preserves input drafts", async ({ page }) => {
  await page.goto("/tests/browser/host-tools/operational-tools.html");
  // The app field lives in its own popover; its draft survives closing and reopening it.
  const chooseApp = page.getByRole("button", { name: "Choose app to open", exact: true });
  await chooseApp.click();
  await page.getByLabel("App name or bundle ID", { exact: true }).fill("com.example.app");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("App name or bundle ID", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Device options", exact: true }).click();
  const setup = page.getByRole("button", { name: "Setup and access", exact: true });
  await setup.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Setup and access", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Viewing never enables control/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await chooseApp.click();
  await expect(page.getByLabel("App name or bundle ID", { exact: true })).toHaveValue(
    "com.example.app",
  );
  await page.keyboard.press("Escape");
  await fixture(page, "hold", "press");
  const screen = page.getByRole("img", { name: "Current device screen" });
  await screen.click();
  // Screen gestures are sent like a remote screen: the panel never turns busy while one is held.
  await expect(page.getByRole("progressbar", { name: "Working on the host…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Device options", exact: true })).toBeEnabled();
  await fixture(page, "finish", "press");
  await expect(page.getByRole("progressbar", { name: "Working on the host…" })).toHaveCount(0);
});

test("long translated controls fit a narrow panel at increased text scale", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.goto("/tests/browser/host-tools/operational-tools.html?lang=de&theme=light");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "125%";
  });
  await page.getByRole("button", { name: "Geräteoptionen", exact: true }).click();
  // The longest translated control left in the options menu (the accessibility snapshot button
  // moved out of it when DeviceRail was reworked).
  await expect(
    page.getByRole("button", { name: "Gerät zur Unterhaltung hinzufügen", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/devices-de-390-large-text.png`, fullPage: true });
});

for (const { theme, width } of themeByWidth([390, 768, 1280])) {
  test(`operational tools fit ${theme} ${width}px with all actions reachable`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mkdir(evidence, { recursive: true });
    for (const tool of ["devices", "servers"]) {
      await page.goto(
        `/tests/browser/host-tools/operational-tools.html?tool=${tool}&theme=${theme}`,
      );
      if (tool === "devices") {
        await expect(page.getByRole("img", { name: "Current device screen" })).toBeVisible();
        await page.getByRole("button", { name: "Choose app to open", exact: true }).click();
        await expect(page.getByRole("button", { name: "Open app", exact: true })).toBeVisible();
      } else {
        await expect(page.getByRole("button", { name: "Actions", exact: true })).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `${evidence}/${tool}-${theme}-${width}.png`,
        fullPage: true,
      });
    }
    expect(errors).toEqual([]);
  });
}
